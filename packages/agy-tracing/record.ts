// SPDX-License-Identifier: Apache-2.0
// Per-session state, capture-scoped append-only hook journal, ownership-aware
// locking, resumable finalization, companion system trace, Google Drive
// auto-upload, and detached exit watcher for Antigravity.
import {spawn} from 'node:child_process';
import {
  appendFile,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {captureClockReadings} from '../pi-tracing/extensions/pi-tracing/tracer.ts';
import {currentMachineIdentity} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {toolOutputLimit} from '../pi-tracing/extensions/pi-tracing/annotations.ts';
import {captureContentsEnabled} from '../agent-tracing/content.ts';
import {parseObservationJournal} from '../agent-tracing/journal.ts';
import {processStartMarker, sameProcess} from '../agent-tracing/process-identity.ts';
import {
  autoUploadTrace,
  dismissDriveSetup,
  driveConfigPath,
  driveSetupHint,
  formatDriveStatus,
  readDriveConfig,
} from '../agent-tracing/drive.ts';
import {
  companionSystemTracePath,
  startDetachedSystemTraceSync,
  stopDetachedSystemTrace,
} from '../agent-tracing/system-trace.ts';
import {
  buildUserMarkdownHookResponse,
  inferProvider,
  integer,
  object,
  parseControlPrompt,
  parseSessionLabels,
  resolveHostPid,
  string,
  validConversationId,
} from './control.ts';
import {convert, type Capture, type ClockSnapshotRecord, type HookEvent} from './convert.ts';
import {extractSubagentLink, readTranscriptFile, type TranscriptSession} from './transcript.ts';

export const nowNs = () => (BigInt(Date.now()) * 1_000_000n).toString();

export function clockSnapshot(): ClockSnapshotRecord {
  const c = captureClockReadings();
  return {realtimeNs: c.realtimeNs.toString(), boottimeNs: c.boottimeNs.toString()};
}

function usablePathEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.includes('${')) return undefined;
  return trimmed;
}

export function dataDirectory(explicit?: string): string {
  return usablePathEnv(explicit)
    ?? usablePathEnv(process.env.AGENTPROF_AGY_DATA_DIR)
    ?? usablePathEnv(process.env.PLUGIN_DATA)
    ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local/state'), 'agentprof-agy');
}

export interface RecordingState {
  session: string;
  pid: number;
  processStartMarker?: string;
  cwd: string;
  transcriptPath?: string;
  brainRoot?: string;
  harnessVersion?: string;
  model?: string;
  lastSeen: string;
  lastControl?: {initialNumSteps: number; command: string};
  children?: Record<string, {transcriptPath: string}>;
  capture?: Capture;
  stopping?: boolean;
  watcher?: number;
  watcherStartMarker?: string;
  output?: string;
  saved?: string;
  summary?: Record<string, unknown>;
}

export async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  try {
    await writeFile(temporary, JSON.stringify(value), {mode: 0o600, flag: 'wx'});
    await rename(temporary, path);
  } finally {
    await rm(temporary, {force: true});
  }
}

export async function readJson<T = any>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (e: any) {
    if (e?.code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Shared content-capture privacy policy for both live recording and offline conversion. */
export async function resolveCaptureContents(
  data: string,
  cliNoContent = false,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (cliNoContent) return false;
  const config = await readJson(join(data, 'config.json'));
  if (config?.capture_contents === false) return false;
  return captureContentsEnabled(env.AGENTPROF_CAPTURE_CONTENTS);
}

/** Atomic, no-overwrite, no-symlink-follow publication with private 0600 permissions. */
export async function publishTraceFileAtomic(outputPath: string, bytes: Uint8Array): Promise<void> {
  if (!outputPath.endsWith('.pftrace')) throw new Error('Output path must end in .pftrace');
  await mkdir(dirname(outputPath), {recursive: true, mode: 0o700});
  try {
    await lstat(outputPath);
    throw new Error(`Output already exists: ${outputPath}`);
  } catch (e: any) {
    if (e?.code !== 'ENOENT') throw e;
  }
  const temporary = join(dirname(outputPath), `.agentprof-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, {flag: 'wx', mode: 0o600});
    await link(temporary, outputPath);
  } finally {
    await rm(temporary, {force: true});
  }
}

export function statePath(data: string, id: string): string {
  if (!validConversationId(id)) throw new Error('Antigravity did not supply a valid conversation ID');
  return join(data, 'sessions', `${id}.json`);
}

export function journalPath(data: string, id: string, captureId: string): string {
  if (!validConversationId(id) || !validConversationId(captureId)) {
    throw new Error('Antigravity did not supply a valid conversation or capture ID');
  }
  return join(data, 'sessions', `${id}.${captureId}.journal.jsonl`);
}

export function clockStampPath(data: string, id: string, captureId: string): string {
  if (!validConversationId(id) || !validConversationId(captureId)) {
    throw new Error('Antigravity did not supply a valid conversation or capture ID');
  }
  return join(data, 'sessions', `${id}.${captureId}.clock`);
}

interface LockOwner {
  pid: number;
  startMarker?: string;
  token: string;
}

/** Ownership-aware lock directory: never steals a lock held by a live process,
 * and releases conditionally only when the lock token still matches ours. */
async function locked<T>(data: string, id: string, fn: (path: string) => Promise<T>): Promise<T> {
  const path = statePath(data, id);
  const lock = `${path}.lock`;
  const ownerFile = join(lock, 'owner.json');
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const token = randomUUID();
  const owner: LockOwner = {pid: process.pid, startMarker: processStartMarker(process.pid), token};
  const deadline = Date.now() + 60_000;

  while (true) {
    try {
      await mkdir(lock, {mode: 0o700});
      await writeFile(ownerFile, JSON.stringify(owner), {mode: 0o600});
      break;
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
      try {
        const existingOwner = await readJson<LockOwner>(ownerFile);
        if (existingOwner) {
          if (!sameProcess(existingOwner.pid, existingOwner.startMarker)) {
            await rm(lock, {recursive: true, force: true});
            continue;
          }
        } else {
          // Owner file missing: process crashed between mkdir and writeFile.
          const info = await stat(lock);
          if (Date.now() - info.mtimeMs > 10_000) {
            await rm(lock, {recursive: true, force: true});
            continue;
          }
        }
      } catch (err: any) {
        if (err?.code === 'ENOENT') continue;
      }
      if (Date.now() >= deadline) throw new Error('Recording is busy. Retry shortly.');
      await delay(25);
    }
  }
  try {
    return await fn(path);
  } finally {
    try {
      const current = await readJson<LockOwner>(ownerFile);
      if (current?.token === token) {
        await rm(lock, {recursive: true, force: true});
      }
    } catch {
      // Best-effort conditional release.
    }
  }
}

/** Derive the Antigravity `brain/` root directory from a transcript path
 * (`.../brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`). */
export function deriveBrainRoot(transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath) return undefined;
  const resolved = resolve(transcriptPath);
  const match = /^(.+?[/\\]brain)[/\\][^/\\]+[/\\]\.system_generated[/\\]logs[/\\]transcript(?:_full)?\.jsonl$/i.exec(resolved);
  return match ? match[1] : undefined;
}

/** Strictly resolve a child conversation's canonical transcript path under
 * `<realBrain>/<childId>/.system_generated/logs/transcript_full.jsonl`,
 * rejecting symlinks to sibling conversations or outside `childId`'s subtree. */
export async function resolveSafeChildTranscript(
  brainRoot: string | undefined,
  childId: string,
): Promise<string | undefined> {
  if (!brainRoot || !validConversationId(childId)) return undefined;
  let realBrain: string;
  try {
    realBrain = await realpath(brainRoot);
  } catch {
    return undefined;
  }
  const childRoot = join(realBrain, childId);
  const expected = join(childRoot, '.system_generated', 'logs', 'transcript_full.jsonl');
  try {
    const resolved = await realpath(expected);
    if (resolved !== expected || !resolved.startsWith(childRoot + sep)) return undefined;
    return resolved;
  } catch {
    return undefined;
  }
}

async function loadJournal(
  data: string,
  id: string,
  captureId: string,
): Promise<{hooks: HookEvent[]; clocks: ClockSnapshotRecord[]; corrupt: number; latestTimestampNs?: bigint}> {
  let raw = '';
  try {
    raw = await readFile(journalPath(data, id, captureId), 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return {hooks: [], clocks: [], corrupt: 0};
    throw e;
  }
  const parsed = parseObservationJournal(raw);
  const hooks: HookEvent[] = [];
  const clocks: ClockSnapshotRecord[] = [];
  let latestTimestampNs: bigint | undefined;
  const trackTime = (t: bigint) => {
    if (latestTimestampNs === undefined || t > latestTimestampNs) latestTimestampNs = t;
  };
  for (const row of parsed.rows) {
    if (row.data.captureId && row.data.captureId !== captureId) continue;
    trackTime(BigInt(row.timestamp));
    if (row.source === 'agy-clock') {
      const rt = string(row.data.realtimeNs);
      const bt = string(row.data.boottimeNs);
      if (rt && bt) {
        clocks.push({realtimeNs: rt, boottimeNs: bt});
        trackTime(BigInt(rt));
      }
    } else if (row.source === 'agy-hook') {
      const ev = row.data as unknown as HookEvent;
      hooks.push(ev);
      if (ev.at && /^\d+$/.test(ev.at)) trackTime(BigInt(ev.at));
    }
  }
  return {hooks, clocks, corrupt: parsed.corruptRecords, latestTimestampNs};
}

async function appendJournalRow(
  data: string,
  id: string,
  captureId: string,
  source: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const file = journalPath(data, id, captureId);
  const line = JSON.stringify({source, timestamp: nowNs(), data: {...payload, captureId}}) + '\n';
  await appendFile(file, line, {mode: 0o600});
}

async function maybeSampleClock(data: string, id: string, captureId: string, intervalMs = 60_000): Promise<void> {
  const stampFile = clockStampPath(data, id, captureId);
  let lastMs = 0;
  try {
    lastMs = (await stat(stampFile)).mtimeMs;
  } catch {
    return;
  }
  const nowMs = Date.now();
  if (nowMs - lastMs < intervalMs) return;
  try {
    const nowDate = new Date(nowMs);
    await utimes(stampFile, nowDate, nowDate);
  } catch {
    return;
  }
  await appendJournalRow(data, id, captureId, 'agy-clock', clockSnapshot() as unknown as Record<string, unknown>);
}

function classifyTranscriptError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('exceeds')) return 'root transcript exceeds 256 MiB size limit';
  if (code === 'ENOENT') return 'root transcript file missing';
  if (code === 'EACCES' || code === 'EPERM') return 'root transcript file unreadable (permission denied)';
  return 'root transcript could not be read';
}

async function loadTranscriptTree(
  record: RecordingState,
  hooks: HookEvent[],
  captureContents: boolean,
): Promise<{sessions: TranscriptSession[]; rootWarning?: string}> {
  const result: TranscriptSession[] = [];
  const seen = new Set<string>();
  const brainRoot = record.brainRoot ?? deriveBrainRoot(record.transcriptPath);
  let rootWarning: string | undefined;

  const visit = async (convId: string, parent?: TranscriptSession): Promise<void> => {
    if (seen.has(convId)) return;
    if (seen.size >= 128) {
      if (parent) parent.missingChildren.push(convId);
      return;
    }
    seen.add(convId);

    const filePath = parent
      ? await resolveSafeChildTranscript(brainRoot, convId)
      : record.transcriptPath;

    let session: TranscriptSession;
    if (filePath) {
      try {
        session = await readTranscriptFile(filePath, convId, captureContents);
      } catch (err) {
        if (!parent) {
          rootWarning = classifyTranscriptError(err);
          session = {id: convId, steps: [], unparseableLines: 0, missingChildren: []};
        } else {
          parent.missingChildren.push(convId);
          return;
        }
      }
    } else {
      if (!parent) {
        session = {id: convId, steps: [], unparseableLines: 0, missingChildren: []};
      } else {
        parent.missingChildren.push(convId);
        return;
      }
    }

    if (parent) session.parent = parent.id;
    result.push(session);

    // Discover explicitly linked children ONLY from correlated invoke_subagent
    // results or authenticated child hooks (rootConversationId === rootId).
    const childIds = new Set<string>();
    for (const step of session.steps) {
      if (step.subagentLink && validConversationId(step.subagentLink.conversationId)) {
        childIds.add(step.subagentLink.conversationId);
      }
    }
    for (const h of hooks) {
      if (h.conversationId === convId && h.toolCall?.name === 'invoke_subagent' && h.subagentLink && validConversationId(h.subagentLink.conversationId)) {
        childIds.add(h.subagentLink.conversationId);
      }
    }
    if (!parent && record.children) {
      for (const childId of Object.keys(record.children)) {
        if (validConversationId(childId)) childIds.add(childId);
      }
    }
    for (const childId of childIds) {
      await visit(childId, session);
    }
  };

  await visit(record.session);
  return {sessions: result, ...(rootWarning ? {rootWarning} : {})};
}

function buildHookEvent(
  payload: Record<string, any>,
  at: string,
  captureContents: boolean,
): HookEvent {
  const event = string(payload.hookEventName) as HookEvent['event'];
  const conversationId = string(payload.conversationId);
  const rootConversationId = string(payload.rootConversationId) || conversationId;
  const out: HookEvent = {
    at,
    event,
    conversationId,
    rootConversationId,
  };
  const modelName = string(payload.modelName).trim();
  if (modelName) out.modelName = modelName;
  const invNum = integer(payload.invocationNum);
  if (invNum !== undefined) out.invocationNum = invNum;
  const initSteps = integer(payload.initialNumSteps);
  if (initSteps !== undefined) out.initialNumSteps = initSteps;
  const stepIdx = integer(payload.stepIdx);
  if (stepIdx !== undefined) out.stepIdx = stepIdx;

  let toolName = '';
  if (payload.toolCall && typeof payload.toolCall === 'object') {
    const tc = object(payload.toolCall);
    toolName = string(tc.name) || 'tool';
    const callId = string(tc.id).trim() || undefined;
    let argsChars = 0;
    try {
      argsChars = tc.args !== undefined ? JSON.stringify(tc.args).length : 0;
    } catch {
      argsChars = 0;
    }
    out.toolCall = {
      ...(callId ? {id: callId} : {}),
      name: toolName,
      argsChars,
      ...(captureContents && tc.args !== undefined ? {args: tc.args} : {}),
    };
  }

  if (event === 'PostToolUse') {
    const error = string(payload.error);
    if (error) {
      out.hasError = true;
      if (captureContents) out.error = error.slice(0, 1024);
    }
    const result = string(payload.result);
    if (result) {
      out.resultChars = result.length;
      // Only parse subagent links from genuine invoke_subagent tool calls.
      if (toolName === 'invoke_subagent') {
        const subLink = extractSubagentLink(result);
        if (subLink) out.subagentLink = subLink;
      }
      const limit = toolOutputLimit();
      if (captureContents && limit > 0) {
        out.resultOutput = result.slice(0, limit + 1);
      }
    }
  }

  if (event === 'Stop') {
    const reason = string(payload.terminationReason).trim();
    if (reason) out.terminationReason = reason;
    if (typeof payload.fullyIdle === 'boolean') out.fullyIdle = payload.fullyIdle;
  }

  return out;
}

export async function control(
  data: string,
  id: string,
  action: string,
  output?: string,
) {
  return locked(data, id, async path => {
    const record: RecordingState | undefined = await readJson(path);
    if (!record) {
      throw new Error('No session hook received. Enable the Agent Profiler plugin and start an Antigravity session.');
    }

    if (action === 'start' && !record.capture) {
      const config = await readJson(join(data, 'config.json'));
      const ts = new Date().toISOString();
      const baseDir = output
        ? record.cwd
        : (process.env.AGENTPROF_TRACING_DIR?.trim() || undefined)
          ?? config?.output_directory
          ?? join(record.cwd, 'agentprof-traces');
      const target = output
        ? resolve(record.cwd, output)
        : resolve(
          baseDir,
          `agy-${id.replace(/[^A-Za-z0-9_-]+/g, '_')}-${ts.slice(0, 10).replace(/-/g, '')}-${ts.slice(11, 19).replace(/:/g, '')}-${randomUUID().slice(0, 6)}.pftrace`,
        );
      if (!target.endsWith('.pftrace')) throw new Error('Output path must end in .pftrace');
      await mkdir(dirname(target), {recursive: true, mode: 0o700});
      try {
        await lstat(target);
        throw new Error(`Output already exists: ${target}`);
      } catch (e: any) {
        if (e?.code !== 'ENOENT') throw e;
      }

      const startAt = nowNs();
      const initialClock = clockSnapshot();
      const labels = parseSessionLabels(process.env.AGENTPROF_TRACING_LABELS);
      const model = record.model || undefined;
      const provider = model ? inferProvider(model) || undefined : undefined;
      const captureId = randomUUID();

      record.capture = {
        id: captureId,
        session: id,
        pid: record.pid,
        machineId: currentMachineIdentity().id,
        start: startAt,
        end: startAt,
        clocks: [initialClock],
        ...(record.harnessVersion ? {harnessVersion: record.harnessVersion} : {}),
        ...(model ? {model} : {}),
        ...(provider ? {provider} : {}),
        ...(labels.length ? {sessionLabels: labels} : {}),
        capture_contents: await resolveCaptureContents(data),
        processStartMarker: record.processStartMarker ?? processStartMarker(record.pid),
      };
      record.output = target;
      record.saved = undefined;
      record.summary = undefined;
      record.stopping = false;
      record.watcher = undefined;
      record.watcherStartMarker = undefined;

      await writeFile(clockStampPath(data, id, captureId), '', {mode: 0o600});
      await atomicJson(path, record);

      startDetachedSystemTraceSync(join(data, 'systrace', id), {
        machineId: record.capture.machineId,
        targetPid: record.pid,
        cwd: record.cwd,
      });
    } else if (['stop', 'recover', 'finish'].includes(action) && record.capture) {
      const cap = record.capture;
      const ownerDead = !sameProcess(record.pid, cap.processStartMarker);
      if (action === 'finish' && ownerDead && !record.stopping) {
        await delay(50);
      }

      const journal = await loadJournal(data, id, cap.id);
      if (!record.stopping) {
        if (action === 'recover' || (action === 'finish' && ownerDead)) {
          // Bound recovery strictly to the last observed capture event, never extending
          // into later turns if the conversation was resumed before recovery.
          const startBig = BigInt(cap.start);
          const watermark = journal.latestTimestampNs !== undefined && journal.latestTimestampNs >= startBig
            ? journal.latestTimestampNs
            : startBig;
          cap.end = watermark.toString();
          if (action === 'recover') cap.incomplete = true;
        } else {
          cap.end = nowNs();
          cap.clocks.push(clockSnapshot());
        }
        record.stopping = true;
        await atomicJson(path, record);
      } else if (action === 'recover') {
        cap.incomplete = true;
      }

      if (!cap.published) {
        if (journal.corrupt > 0) cap.incomplete = true;
        for (const c of journal.clocks) cap.clocks.push(c);

        const captureContents = cap.capture_contents !== false;
        const {sessions: transcripts, rootWarning} = await loadTranscriptTree(record, journal.hooks, captureContents);
        if (rootWarning) cap.incomplete = true;
        const converted = convert(cap, transcripts, journal.hooks);

        await publishTraceFileAtomic(record.output!, converted.trace);
        cap.published = true;
        cap.publishedSummary = {
          ...converted.summary,
          ...(rootWarning ? {transcriptWarning: rootWarning} : {}),
        };
        // Checkpoint publication immediately so retries after any later error
        // (system trace shutdown or Drive upload) resume cleanly without EEXIST.
        await atomicJson(path, record);
      }

      if (!cap.systemTraceStopped) {
        const sysResult = await stopDetachedSystemTrace(
          join(data, 'systrace', id),
          companionSystemTracePath(record.output!),
        );
        cap.systemTraceStopped = true;
        if (sysResult) {
          cap.systemTraceResult = {
            ...(sysResult.saved && sysResult.path ? {systemTracePath: sysResult.path} : {}),
            ...(sysResult.warning ? {systemTraceWarning: sysResult.warning} : {}),
          };
        }
        await atomicJson(path, record);
      }

      if (!cap.driveUploaded) {
        const upload = await autoUploadTrace(record.output!);
        cap.driveUploaded = true;
        cap.driveResult = {
          ...(upload.uploaded && upload.link ? {driveLink: upload.link, driveFileId: upload.fileId} : {}),
          ...(upload.warning ? {driveWarning: upload.warning} : {}),
        };
        await atomicJson(path, record);
      }

      record.saved = record.output;
      record.summary = {
        ...(cap.publishedSummary ?? {}),
        ...(cap.systemTraceResult ?? {}),
        ...(cap.driveResult ?? {}),
      };
      await rm(journalPath(data, id, cap.id), {force: true});
      await rm(clockStampPath(data, id, cap.id), {force: true});
      record.capture = undefined;
      record.stopping = false;
      await atomicJson(path, record);
    } else if (!['start', 'stop', 'recover', 'status', 'finish'].includes(action)) {
      throw new Error(`Unknown recording action: ${action}`);
    }

    return {
      state: record.capture ? (record.stopping ? 'pending' : 'recording') : record.saved ? 'saved' : 'idle',
      session_id: id,
      output_path: record.output ?? record.saved,
      ...(record.summary ? {summary: record.summary} : {}),
    };
  });
}

function formatDriveNote(summary: Record<string, unknown> | undefined): string {
  const driveLink = typeof summary?.driveLink === 'string' ? summary.driveLink : undefined;
  const driveWarning = typeof summary?.driveWarning === 'string' ? summary.driveWarning : undefined;
  return driveLink ? `\nOpen in UI: ${driveLink}` : driveWarning ? `\n${driveWarning}` : '';
}

function shouldAutoStart(config: Record<string, any> | undefined): boolean {
  const autoSetting = (process.env.AGENTPROF_AUTO_TRACE ?? '').trim().toLowerCase();
  if (autoSetting === '1' || autoSetting === 'true') return true;
  if (autoSetting === '0' || autoSetting === 'false') return false;
  const agyAuto = (process.env.AGENTPROF_AGY_AUTO_START ?? '').trim().toLowerCase();
  if (agyAuto === '1' || agyAuto === 'true') return true;
  return config?.auto_start === true;
}

export async function hook(
  data: string,
  payload: Record<string, any>,
  rawPpid = process.ppid,
  onWatcherNeeded?: (rootId: string) => Promise<void>,
): Promise<Record<string, unknown>> {
  const event = string(payload.hookEventName);
  const conversationId = string(payload.conversationId);
  const rootId = string(payload.rootConversationId) || conversationId;
  if (!validConversationId(conversationId) || !validConversationId(rootId)) return {};

  const isRoot = conversationId === rootId;
  const at = nowNs();

  // Fast path for steady-state hooks when idle (no lock, no write).
  if (event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostInvocation' || event === 'Stop') {
    const existing = await readJson<RecordingState>(statePath(data, rootId));
    if (!existing?.capture || existing.stopping) return {};

    const captureId = existing.capture.id;
    const captureContents = existing.capture.capture_contents !== false;
    await appendJournalRow(data, rootId, captureId, 'agy-hook', buildHookEvent(payload, at, captureContents) as unknown as Record<string, unknown>);

    if (!isRoot) {
      const childPath = string(payload.transcriptPath).trim();
      if (childPath && !existing.children?.[conversationId]) {
        await locked(data, rootId, async path => {
          const rec = await readJson<RecordingState>(path);
          if (!rec) return;
          rec.children ??= {};
          rec.children[conversationId] = {transcriptPath: childPath};
          await atomicJson(path, rec);
        });
      }
    }

    await maybeSampleClock(data, rootId, captureId);

    const finalizeOnStop = ['1', 'true'].includes((process.env.AGENTPROF_AGY_FINALIZE_ON_STOP ?? '').trim().toLowerCase());
    if (finalizeOnStop && event === 'Stop' && isRoot && payload.fullyIdle === true) {
      await control(data, rootId, 'finish');
    }
    return {};
  }

  if (event === 'SessionStart') {
    const hostPid = resolveHostPid(rawPpid);
    const marker = processStartMarker(hostPid);
    const transcriptPath = string(payload.transcriptPath).trim() || undefined;
    const cwd = string(payload.cwd).trim() || process.cwd();
    const modelName = string(payload.modelName).trim() || undefined;
    const lsVersion = string(process.env.ANTIGRAVITY_LS_VERSION).trim() || undefined;

    if (!isRoot) {
      const parentExisting = await readJson<RecordingState>(statePath(data, rootId));
      if (parentExisting) {
        if (transcriptPath && !parentExisting.children?.[conversationId]) {
          await locked(data, rootId, async path => {
            const rec = await readJson<RecordingState>(path);
            if (!rec) return;
            rec.children ??= {};
            rec.children[conversationId] = {transcriptPath};
            await atomicJson(path, rec);
          });
        }
        if (parentExisting.capture && !parentExisting.stopping) {
          await appendJournalRow(
            data,
            rootId,
            parentExisting.capture.id,
            'agy-hook',
            buildHookEvent(payload, at, parentExisting.capture.capture_contents !== false) as unknown as Record<string, unknown>,
          );
        }
      }
      return {};
    }

    await locked(data, rootId, async path => {
      const existing = await readJson<RecordingState>(path);
      const record: RecordingState = existing ?? {
        session: rootId,
        pid: hostPid,
        processStartMarker: marker,
        cwd,
        lastSeen: at,
      };
      if (!record.capture) {
        record.pid = hostPid;
        record.processStartMarker = marker;
        record.cwd = cwd;
      }
      if (transcriptPath) {
        record.transcriptPath = transcriptPath;
        record.brainRoot = deriveBrainRoot(transcriptPath) ?? record.brainRoot;
      }
      if (modelName) record.model = modelName;
      if (lsVersion) record.harnessVersion = lsVersion;
      record.lastSeen = at;
      await atomicJson(path, record);
    });

    const config = await readJson(join(data, 'config.json'));
    const driveHint = driveSetupHint(process.env, 'tracing drive dismiss');
    if (shouldAutoStart(config)) {
      const result = await control(data, rootId, 'start');
      if (result.state === 'recording') await onWatcherNeeded?.(rootId);
      const msg = `Agent Profiler recording: \`${result.output_path}\``;
      return buildUserMarkdownHookResponse(driveHint ? `${driveHint}\n\n${msg}` : msg, false);
    }
    if (driveHint) return buildUserMarkdownHookResponse(driveHint, false);
    return {};
  }

  if (event === 'PreInvocation') {
    const invNum = integer(payload.invocationNum) ?? 0;
    const initSteps = integer(payload.initialNumSteps);
    const lastUserInput = string(payload.lastUserInput);
    const trimmedInput = lastUserInput.trim();
    const parsedControl = isRoot && invNum === 0 ? parseControlPrompt(trimmedInput) : undefined;

    let existing = await readJson<RecordingState>(statePath(data, rootId));
    if (!existing && isRoot) {
      const hostPid = resolveHostPid(rawPpid);
      const transcriptPath = string(payload.transcriptPath).trim() || undefined;
      await locked(data, rootId, async path => {
        const rec: RecordingState = (await readJson<RecordingState>(path)) ?? {
          session: rootId,
          pid: hostPid,
          processStartMarker: processStartMarker(hostPid),
          cwd: string(payload.cwd).trim() || process.cwd(),
          ...(transcriptPath ? {transcriptPath, brainRoot: deriveBrainRoot(transcriptPath)} : {}),
          ...(string(payload.modelName).trim() ? {model: string(payload.modelName).trim()} : {}),
          ...(string(process.env.ANTIGRAVITY_LS_VERSION).trim()
            ? {harnessVersion: string(process.env.ANTIGRAVITY_LS_VERSION).trim()}
            : {}),
          lastSeen: at,
        };
        await atomicJson(path, rec);
        existing = rec;
      });
    }

    if (parsedControl) {
      // Only deduplicate an identical command repeating on a reactive wakeup
      // at the exact same non-missing initialNumSteps. Never let a failed
      // command or a new command at the same step count fall through to the model.
      const isDuplicateWakeup =
        initSteps !== undefined &&
        existing?.lastControl?.initialNumSteps === initSteps &&
        existing?.lastControl?.command === trimmedInput;
      if (isDuplicateWakeup) return {};

      let response: Record<string, unknown>;
      if (parsedControl.kind === 'drive') {
        const message = parsedControl.subcommand === 'dismiss'
          ? `Agent Profiler: Google Drive startup hint hidden (\`${dismissDriveSetup()}\`).`
          : `Agent Profiler: ${formatDriveStatus(readDriveConfig(), driveConfigPath())}`;
        response = buildUserMarkdownHookResponse(message, true);
      } else {
        const result = await control(data, rootId, parsedControl.action, parsedControl.outputPath);
        if (result.state === 'recording') await onWatcherNeeded?.(rootId);
        const message = `Agent Profiler: ${result.state}${result.output_path ? ` — \`${result.output_path}\`` : ''}${formatDriveNote(result.summary)}`;
        response = buildUserMarkdownHookResponse(message, true);
      }

      if (initSteps !== undefined) {
        await locked(data, rootId, async path => {
          const rec = await readJson<RecordingState>(path);
          if (rec) {
            rec.lastControl = {initialNumSteps: initSteps, command: trimmedInput};
            await atomicJson(path, rec);
          }
        });
      }
      return response;
    }

    if (!existing?.capture || existing.stopping) return {};

    const captureId = existing.capture.id;
    const captureContents = existing.capture.capture_contents !== false;
    await appendJournalRow(data, rootId, captureId, 'agy-hook', buildHookEvent(payload, at, captureContents) as unknown as Record<string, unknown>);

    if (!isRoot) {
      const childPath = string(payload.transcriptPath).trim();
      if (childPath && !existing.children?.[conversationId]) {
        await locked(data, rootId, async path => {
          const rec = await readJson<RecordingState>(path);
          if (!rec) return;
          rec.children ??= {};
          rec.children[conversationId] = {transcriptPath: childPath};
          await atomicJson(path, rec);
        });
      }
    }

    const missingWatcher = !existing.watcher || !sameProcess(existing.watcher, existing.watcherStartMarker);
    if (missingWatcher) await onWatcherNeeded?.(rootId);
    return {};
  }

  return {};
}

export async function ensureWatcher(data: string, id: string, script: string): Promise<void> {
  await locked(data, id, async path => {
    const record: RecordingState | undefined = await readJson(path);
    if (!record?.capture || (record.watcher && sameProcess(record.watcher, record.watcherStartMarker))) return;
    const log = await open(join(data, 'watcher.log'), 'a', 0o600);
    try {
      const child = spawn(process.execPath, [script, 'watch', '--session', id, '--plugin-data', data], {
        env: {...process.env, AGENTPROF_AGY_DATA_DIR: data},
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log.fd, log.fd],
      });
      await new Promise<void>((res, rej) => {
        child.once('spawn', res);
        child.once('error', rej);
      });
      child.unref();
      record.watcher = child.pid;
      record.watcherStartMarker = child.pid === undefined ? undefined : processStartMarker(child.pid);
      await atomicJson(path, record);
    } finally {
      await log.close();
    }
  });
}

export async function watch(data: string, id: string): Promise<void> {
  const initial: RecordingState | undefined = await readJson(statePath(data, id));
  if (!initial?.capture) return;
  const captureId = initial.capture.id;
  const owner = {pid: initial.pid, marker: initial.capture.processStartMarker ?? initial.processStartMarker};
  while (true) {
    const record: RecordingState | undefined = await readJson(statePath(data, id));
    if (record?.capture?.id !== captureId) return;
    if (!sameProcess(owner.pid, owner.marker)) {
      const result = await control(data, id, 'finish');
      console.log(`Agent Profiler trace saved: ${result.output_path}${formatDriveNote(result.summary)}`);
      return;
    }
    await delay(500);
  }
}

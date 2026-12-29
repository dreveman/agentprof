// SPDX-License-Identifier: Apache-2.0
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {writeFileSync, readFileSync, existsSync, mkdirSync, unlinkSync, chmodSync, rmdirSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {readConnection, type Connection} from './plugin-config.ts';
import {Journal, publish, now} from './plugin-journal.ts';
import {readKnownSession} from './metadata.ts';
import {tagControlScripts} from './plugin-observations.ts';
import {readOtel, object, string, array, attributes, isoTime, ns, type Span} from './otel.ts';
import {omitContent} from '../agent-tracing/content.ts';
import {
  autoUploadTrace,
  dismissDriveSetup,
  driveConfigPath,
  driveSetupHint,
  formatDriveStatus,
  isAutoUploadEnabled,
  readDriveConfig,
} from '../agent-tracing/drive.ts';
import type {Observation} from './convert.ts';
import {processStartMarker, sameProcess} from '../agent-tracing/process-identity.ts';

const validId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);
interface LiveSession {id: string; pid: number; processStartMarker?: string; cwd: string; transcript: string; model: string; parent?: string; prompt?: Observation; ended?: boolean; captureContents?: boolean; skippedEvents?: number; autoTrace?: boolean; tracingDir?: string}
interface Capture {journal: Journal; sessions: Set<string>; end?: string; saving?: Promise<Record<string, unknown>>; telemetry: boolean}

export class Collector {
  readonly sessions = new Map<string, LiveSession>();
  private pendingGenerations = new Map<string, LiveSession & {autoStart?: boolean}>();
  readonly captures = new Map<string, Capture>();
  private terminalResults = new Map<string, Record<string, unknown>>();
  private routes = new Map<string, Set<string>>();
  private pending = new Map<string, {span: Span; wire: unknown; bytes: number}>();
  private pendingBytes = 0;
  private spans = new Map<string, Span>();
  private lastClock = Date.now();
  constructor(readonly state: string, readonly drainMs = 7000, readonly captureContents = true,
              private readonly identity: {start: (pid: number) => string | undefined; same: (pid: number, marker?: string) => boolean} =
                {start: processStartMarker, same: sameProcess}) {mkdirSync(state, {recursive: true, mode: 0o700});}
  private recordState(id: string, value: Record<string, unknown>) {
    writeFileSync(join(this.state, `${id}.json`), JSON.stringify(value), {mode: 0o600});
  }
  private rememberTerminal(id: string, result: Record<string, unknown>) {
    this.terminalResults.set(id, result);
    if (this.terminalResults.size > 256) this.terminalResults.delete(this.terminalResults.keys().next().value!);
  }
  status(id: string): Record<string, unknown> {
    if (!validId(id)) throw new Error('Missing current Codex session identity.');
    const capture = this.captureFor(id);
    if (capture) return {state: capture.end ? 'saving' : 'recording', output: capture.journal.output,
      session_id: capture.journal.sessionId, native_telemetry_received: capture.telemetry};
    const terminal = this.terminalResults.get(id);
    if (terminal) return terminal;
    const path = join(this.state, `${id}.json`);
    if (existsSync(path)) {
      const status = JSON.parse(readFileSync(path, 'utf8'));
      if (['recording', 'saving'].includes(status.state) && typeof status.output === 'string') {
        // A receiver may die after publication but before persisting its
        // terminal status. Reconcile only this capture's private sidecars.
        const directory = `${status.output}.capture`, summary = join(directory, 'summary.json');
        try {
          if (existsSync(status.output) && existsSync(summary))
            return {state: 'saved', ...JSON.parse(readFileSync(summary, 'utf8'))};
        } catch {}
        const error = join(directory, 'error.txt');
        try {if (existsSync(error)) return {state: 'error', output: status.output, journal: directory,
          error: readFileSync(error, 'utf8').trim()};} catch {}
      }
      if (['recording', 'saving'].includes(status.state)) return {...status, state: 'interrupted',
        message: 'Recorder restarted. Recover the retained capture journal.'};
      return status;
    }
    return {state: 'idle', session_id: id};
  }
  private captureFor(id: string): Capture | undefined {
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const capture = this.captures.get(id);
      if (capture) return capture;
      id = this.sessions.get(id)?.parent ?? '';
    }
  }
  private add(capture: Capture, row: Observation) {
    if (capture.end && BigInt(row.timestamp) > BigInt(capture.end)) return;
    capture.journal.add(row);
  }
  start(id: string, output?: string, requestedContents = this.captureContents,
        options?: {traceDir?: string; auto?: boolean}): Record<string, unknown> {
    const session = this.sessions.get(id);
    if (!session || session.ended) throw new Error('No live Codex session. Enable and trust the Agent Profiler hooks.');
    if (session.parent) throw new Error('Start recording in the primary session; its subagents share the trace.');
    const existing = this.captureFor(id);
    if (existing) {
      if (existing.end) throw new Error('The previous recording is still being saved.');
      if (output) throw new Error(`Already recording to ${existing.journal.output}`);
      return this.status(id);
    }
    const policy = this.captureContents && session.captureContents !== false && requestedContents;
    const journal = new Journal(id, session.pid, session.cwd, output, policy,
      options?.traceDir ?? session.tracingDir, options?.auto === true);
    journal.dropped += session.skippedEvents ?? 0;
    session.skippedEvents = 0;
    const capture: Capture = {journal, sessions: new Set([id]), telemetry: false};
    this.terminalResults.delete(id);
    this.captures.set(id, capture);
    for (const item of this.sessions.values()) {
      if (this.captureFor(item.id) !== capture || item.ended) continue;
      capture.sessions.add(item.id);
      journal.add({source: 'codex.hook', timestamp: journal.start, data: {hook_event_name: 'SessionStart',
        session_id: item.id, model: item.model, parent_session: item.parent, source: 'recording'}});
      if (item.prompt) journal.add({...item.prompt, timestamp: journal.start,
        data: {...item.prompt.data, started_before_capture: true}});
    }
    journal.flush();
    const status = this.status(id);
    this.recordState(id, status);
    return status;
  }
  stop(id: string, incomplete = false): Record<string, unknown> {
    const capture = this.captureFor(id);
    if (!capture) return this.status(id);
    if (capture.journal.sessionId !== id) throw new Error('Stop the recording from its primary session.');
    if (capture.saving) return this.status(id);
    capture.end = now();
    const saving = this.status(id);
    // A state-file failure must not strand an ended capture before its save
    // task starts. The journal and its sidecars remain the recovery source.
    try {this.recordState(id, saving);} catch {}
    capture.saving = (async () => {
      try {
        // Codex batches native telemetry independently of hooks. Continue to
        // receive late exports, but the recording's end time stays fixed.
        await delay(this.drainMs);
        this.flushPending();
        for (const sessionId of capture.sessions) {
          const path = this.sessions.get(sessionId)?.transcript;
          if (!path) continue;
          try {await readKnownSession(path, sessionId, data => capture.journal.add({source: 'session_metadata', timestamp: now(), data}));}
          catch {capture.journal.dropped++;}
        }
        capture.journal.close(capture.end!, incomplete);
        const summary = publish(capture.journal.directory);
        const upload = await autoUploadTrace(summary.output);
        const result = {
          state: 'saved',
          ...summary,
          ...(upload.uploaded && upload.link ? {driveLink: upload.link, driveFileId: upload.fileId} : {}),
          ...(upload.warning ? {driveWarning: upload.warning} : {}),
        };
        // The output and summary are already published; failing to update the
        // receiver's status file must not turn successful work into an error.
        try {this.recordState(id, result); this.terminalResults.delete(id);}
        catch {this.rememberTerminal(id, result);}
        return result;
      } catch (error) {
        const result = {state: 'error', output: capture.journal.output,
          journal: capture.journal.directory, error: String(error)};
        // A detached save must never reject unobserved, even if the disk also
        // fails while persisting its error. The journal remains recoverable.
        try {this.recordState(id, result); this.terminalResults.delete(id);}
        catch {this.rememberTerminal(id, result);}
        try {writeFileSync(join(capture.journal.directory, 'error.txt'), String(error), {mode: 0o600});} catch {}
        return result;
      } finally {
        const waiting = [...this.pendingGenerations].filter(([pendingId]) => this.captureFor(pendingId) === capture);
        this.captures.delete(id);
        for (const [pendingId, pending] of waiting) {
          this.pendingGenerations.delete(pendingId);
          this.sessions.set(pendingId, pending);
          if (pending.autoStart && !pending.parent && !pending.ended) try {this.start(pendingId, undefined, this.captureContents, {auto: pending.autoTrace === true});} catch {}
        }
      }
    })();
    return saving;
  }
  async hook(data: Record<string, unknown>, pid: number, timestamp: string, autoStart = false,
             requestedContents = this.captureContents, reportedMarker?: string,
             autoTrace?: boolean, tracingDir?: string) {
    const event = string(data.hook_event_name);
    if (data.agent_id && !['SubagentStart', 'SubagentStop'].includes(event))
      data = {...data, parent_session: data.session_id, session_id: data.agent_id};
    const id = string(data.session_id);
    if (!validId(id) || !Number.isInteger(pid) || pid <= 0) throw new Error('Invalid hook identity.');
    let session = this.sessions.get(id);
    const marker = reportedMarker && /^\d+$/.test(reportedMarker) ? reportedMarker : this.identity.start(pid);
    const pending = this.pendingGenerations.get(id);
    if (pending) {
      if (pending.pid !== pid || pending.processStartMarker && marker && pending.processStartMarker !== marker)
        throw new Error('Another Codex process generation is waiting for its prior recording to save.');
      if (data.transcript_path) pending.transcript = string(data.transcript_path);
      if (data.model) pending.model = string(data.model);
      if (event === 'SessionEnd') pending.ended = true;
      if (event === 'UserPromptSubmit') {
        const command = string(data.prompt).trim();
        if (/^tracing status$/.test(command))
          return {decision: 'block', reason: 'Agent Profiler: previous recording is saving; use tracing_status to check publication.'};
        if (/^tracing (?:start|stop)(?:\s|$)/.test(command))
          return {decision: 'block', reason: 'Agent Profiler: previous recording is saving. Retry this control after publication.'};
        if (pending.prompt) pending.skippedEvents = (pending.skippedEvents ?? 0) + 1;
        pending.prompt = {source: 'codex.hook', timestamp, data: pending.captureContents ? data :
          {...data, prompt: undefined, prompt_length: string(data.prompt).length}};
      } else if (event !== 'SessionStart') pending.skippedEvents = (pending.skippedEvents ?? 0) + 1;
      return {};
    }
    const changed = !!session && (session.pid !== pid ||
      !!session.processStartMarker && !!marker && session.processStartMarker !== marker);
    if (changed) {
      if (event !== 'SessionStart') throw new Error('Codex process generation changed; start a new session before recording more work.');
      const previous = this.captureFor(id);
      if (previous && !previous.end) this.stop(previous.journal.sessionId, true);
      if (previous) {
        this.pendingGenerations.set(id, {id, pid, processStartMarker: marker,
          cwd: string(data.cwd), transcript: string(data.transcript_path), model: string(data.model), parent: session?.parent,
          captureContents: requestedContents && this.captureContents,
          autoTrace, tracingDir,
          autoStart: (autoTrace === true || (autoTrace !== false && autoStart)) && ['startup', 'resume'].includes(string(data.source))});
        return {systemMessage: 'Previous Agent Profiler recording is saving; this Codex process can record after publication.'};
      }
      session = undefined;
    }
    const firstStart = !session || session.ended;
    if (!session) {
      session = {id, pid, processStartMarker: marker, cwd: string(data.cwd), transcript: string(data.transcript_path), model: string(data.model)};
      this.sessions.set(id, session);
    }
    // The hook process, not the shared receiver, owns this session's policy.
    // A disabled setting wins even when another Codex process started the server.
    session.captureContents = session.captureContents !== false && requestedContents && this.captureContents;
    if (autoTrace !== undefined) session.autoTrace = autoTrace;
    if (tracingDir !== undefined) session.tracingDir = tracingDir === '' ? undefined : tracingDir;
    const liveCapture = this.captureFor(id);
    if (session.captureContents === false && liveCapture) liveCapture.journal.captureContents = false;
    session.pid = pid;
    session.processStartMarker = marker ?? session.processStartMarker;
    if (data.cwd) session.cwd = string(data.cwd);
    if (data.transcript_path && event !== 'SubagentStart') session.transcript = string(data.transcript_path);
    if (data.model && event !== 'SubagentStart') session.model = string(data.model);
    if (data.parent_session) session.parent = string(data.parent_session);
    if (event === 'SessionStart') session.ended = false;
    const driveHint = event === 'SessionStart' && firstStart && !session.parent && string(data.source) === 'startup'
      ? driveSetupHint(process.env, 'tracing drive dismiss')
      : undefined;
    if (event === 'SessionStart' && firstStart && (session.autoTrace === true || (session.autoTrace !== false && autoStart)) && ['startup', 'resume'].includes(string(data.source))) {
      const result = this.start(id, undefined, this.captureContents, {auto: session.autoTrace === true});
      const msg = `Agent Profiler: recording to ${result.output}`;
      return {systemMessage: driveHint ? `${driveHint}\n${msg}` : msg};
    }
    if (driveHint) return {systemMessage: driveHint};
    if (event === 'UserPromptSubmit') {
      const driveControl = string(data.prompt).trim().match(/^tracing drive(?:\s+(status|dismiss))?$/);
      if (driveControl) {
        const sub = driveControl[1] ?? 'status';
        const msg = sub === 'dismiss'
          ? `Google Drive startup hint hidden (${dismissDriveSetup()}).`
          : formatDriveStatus(readDriveConfig(), driveConfigPath());
        return {decision: 'block', reason: `Agent Profiler: ${msg}`};
      }
      const control = string(data.prompt).trim().match(/^tracing (start|stop|status)(?:\s+(.+))?$/);
      if (control) {
        const capture = this.captureFor(id);
        const observation = {source: 'codex.control', timestamp, data: {session_id: id, turn_id: data.turn_id,
          action: control[1], prompt_length: Buffer.byteLength(string(data.prompt))}};
        if (capture && !capture.end) capture.journal.add(observation);
        let result;
        try {result = control[1] === 'start' ? this.start(id, control[2]) : control[1] === 'stop' ? this.stop(id) : this.status(id);}
        catch (error) {result = {state: 'error', error: String(error)};}
        if (!capture && control[1] === 'start') this.captureFor(id)?.journal.add(observation);
        const status = object(result);
        const driveSuffix = status.driveLink ? `\nOpen in UI: ${status.driveLink}` : status.driveWarning ? `\n${status.driveWarning}` : '';
        const savingDriveNote = status.state === 'saving' && isAutoUploadEnabled(readDriveConfig())
          ? ' (uploading to Google Drive; run tracing status for the UI link)'
          : '';
        const message = status.state === 'recording' ? `Recording to ${status.output}` :
          status.state === 'saved' ? `Saved ${status.output}${driveSuffix}` : status.state === 'saving' ? `Saving ${status.output}${savingDriveNote}` :
          status.state === 'idle' ? 'Not recording.' : string(status.error) || string(status.message);
        return {decision: 'block', reason: `Agent Profiler: ${message}`};
      }
      session.prompt = {source: 'codex.hook', timestamp, data: session.captureContents ? data :
        {...data, prompt: undefined, prompt_length: string(data.prompt).length}};
    }
    if (event === 'SubagentStart' || event === 'SubagentStop') {
      const childId = string(data.agent_id);
      if (validId(childId)) {
        let child = this.sessions.get(childId);
        if (!child) {child = {...session, id: childId, prompt: undefined, transcript: ''}; this.sessions.set(childId, child);}
        child.parent = id;
        child.ended = event === 'SubagentStop';
        if (event === 'SubagentStart' && data.transcript_path) child.transcript = string(data.transcript_path);
        if (data.model) child.model = string(data.model);
        if (data.agent_transcript_path) child.transcript = string(data.agent_transcript_path);
      }
    }
    const capture = this.captureFor(id);
    if (capture && !capture.end) {
      capture.sessions.add(id);
      if (data.agent_id) capture.sessions.add(string(data.agent_id));
      const response = object(data.tool_response);
      this.add(capture, {source: 'codex.hook', timestamp, data: session.captureContents && capture.journal.captureContents ? data :
        {...data, prompt: undefined, prompt_length: typeof data.prompt === 'string' ? data.prompt.length : data.prompt_length,
          ...(typeof response.exit_code === 'number' ? {exit_code: response.exit_code} : {}),
          ...(typeof response.isError === 'boolean' ? {is_error: response.isError} : {})}});
    }
    if (event === 'Stop' || event === 'Interrupt') session.prompt = undefined;
    if (event === 'SessionEnd') {
      session.ended = true;
      if (capture && !capture.end && capture.journal.sessionId === id) this.stop(id);
    }
    this.flushPending();
    return {};
  }
  ingest(data: Record<string, unknown>) {
    // Routing only needs identity, timing and bounded native metadata. Never
    // fingerprint full arguments/output before the per-capture journal strips
    // them; a shared receiver can serve content-on and content-off sessions.
    if ([...this.captures.values()].some(c => !c.journal.captureContents)) tagControlScripts(data);
    const parsed = readOtel([{source: 'otel', timestamp: now(), data: omitContent(data) as Record<string, unknown>}]);
    const remember = (trace: string, id: string) => {
      if (!trace || !id) return;
      const ids = this.routes.get(trace) ?? new Set<string>(); ids.add(id); this.routes.set(trace, ids);
    };
    // Routing metadata is kept in memory. Unrecorded sessions never enter a journal.
    for (const log of parsed.logs) remember(log.trace, string(log.attrs['conversation.id']));
    for (const span of parsed.spans.values()) {
      remember(span.trace, string(span.attrs['conversation.id']) || string(span.attrs['thread.id']));
      this.spans.set(span.key, {...span, attrs: {
        'conversation.id': string(span.attrs['conversation.id']), 'thread.id': string(span.attrs['thread.id']),
      }});
    }
    for (const resource of array(data.resourceLogs)) for (const scope of array(object(resource).scopeLogs)) for (const log of array(object(scope).logRecords)) {
      const attrs = attributes(object(log).attributes), id = string(attrs['conversation.id']);
      const capture = this.captureFor(id);
      if (!capture) continue;
      const row = {source: '/v1/logs', timestamp: now(), data: {resourceLogs: [{scopeLogs: [{logRecords: [log]}]}]}};
      const at = ns(object(log).timeUnixNano) || isoTime(attrs['event.timestamp']);
      if (at === undefined || at < BigInt(capture.journal.start) || (capture.end && at > BigInt(capture.end))) continue;
      capture.sessions.add(id); capture.telemetry = true;
      capture.journal.add(row);
    }
    for (const resource of array(data.resourceSpans)) for (const scope of array(object(resource).scopeSpans)) for (const wire of array(object(scope).spans)) {
      const value = object(wire), key = `${value.traceId}:${value.spanId}`, span = parsed.spans.get(key);
      if (span) {
        // Estimate an upper bound without JSON-serializing uncaptured text.
        // Escaped JSON can use up to six bytes per UTF-16 code unit.
        const bytes = Buffer.byteLength(JSON.stringify(omitContent(wire))) +
          array(value.attributes).reduce<number>((total, raw) => {
            const text = object(object(raw).value).stringValue;
            return total + (typeof text === 'string' ? text.length * 6 : 0);
          }, 0);
        this.pendingBytes += bytes - (this.pending.get(key)?.bytes ?? 0);
        this.pending.set(key, {span, wire, bytes});
      }
    }
    this.flushPending();
    if (this.pending.size > 8192 || this.pendingBytes > 16 * 1024 * 1024 || this.spans.size > 32768 || this.routes.size > 32768) {
      for (const capture of this.captures.values()) capture.journal.dropped++;
      this.pending.clear(); this.pendingBytes = 0; this.spans.clear(); this.routes.clear();
    }
    if (!this.captures.size) {this.pending.clear(); this.pendingBytes = 0; this.spans.clear(); this.routes.clear();}
  }
  private flushPending() {
    for (const [key, {span, wire, bytes}] of this.pending) {
      let parent: Span | undefined = span, id = '';
      const seen = new Set<string>();
      while (parent && !seen.has(parent.key)) {
        seen.add(parent.key); id = string(parent.attrs['conversation.id']) || string(parent.attrs['thread.id']);
        if (id) break;
        parent = this.spans.get(parent.parent);
      }
      const route = this.routes.get(span.trace);
      if (!id && route?.size === 1) id = [...route][0]!;
      if (!id) continue;
      const capture = this.captureFor(id);
      if (capture && span.end >= BigInt(capture.journal.start) && (!capture.end || span.start <= BigInt(capture.end))) {
        capture.sessions.add(id); capture.telemetry = true;
        const value = object(wire);
        const attrs = [...array(value.attributes), {key: 'conversation.id', value: {stringValue: id}}];
        capture.journal.add({source: '/v1/traces', timestamp: now(), data: {resourceSpans: [{scopeSpans: [{spans: [{...value, attributes: attrs}]}]}]}});
      }
      this.pending.delete(key); this.pendingBytes -= bytes;
    }
  }
  tick(): void {
    for (const capture of this.captures.values()) if (!capture.end) {
      capture.journal.flush();
      if (Date.now() - this.lastClock >= 60000) capture.journal.clock();
      const root = this.sessions.get(capture.journal.sessionId);
      if (root && !this.identity.same(root.pid, root.processStartMarker)) {root.ended = true; this.stop(root.id, true);}
    }
    if (Date.now() - this.lastClock >= 60000) this.lastClock = Date.now();
    // The receiver now reserves its port between sessions. Reclaim old session
    // identities instead of scanning an ever-growing map once a second.
    for (const [id, session] of this.sessions) if (!this.captureFor(id) &&
      (session.ended || !this.identity.same(session.pid, session.processStartMarker))) this.sessions.delete(id);
  }
}

export async function serve(state: string, runConnection?: Connection,
                            persist: (path: string, text: string, options: {flag?: string; mode?: number}) => void = writeFileSync) {
  const connection = runConnection ?? readConnection(state), collector = new Collector(state, runConnection?.socket ? 500 : 7000);
  const build = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  let timer: ReturnType<typeof setInterval> | undefined, lastActivity = Date.now();
  const server = createServer(async (request, response) => {
    const reply = (status: number, data: unknown) => {response.writeHead(status, {'content-type': 'application/json',
      ...(connection.generation ? {'x-agentprof-generation': connection.generation} : {}),
      'x-agentprof-build': build}); response.end(JSON.stringify(data));};
    if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${connection.token}`) return reply(403, {error: 'Forbidden'});
    lastActivity = Date.now();
    try {
      let bytes = 0; const chunks: Buffer[] = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) {reply(413, {error: 'Request too large'}); return;}
        chunks.push(chunk);
      }
      let body = Buffer.concat(chunks);
      if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body, {maxOutputLength: 8 * 1024 * 1024});
      const data = object(JSON.parse(body.toString('utf8')));
      if (request.url === '/health') return reply(200, {ready: true, generation: connection.generation,
        build, active_captures: collector.captures.size});
      if (request.url === '/shutdown') {
        if (runConnection) return reply(409, {error: 'The plugin receiver exits when its Codex sessions end.'});
        if (collector.captures.size) return reply(409, {error: 'Recording is still active.'});
        reply(200, {stopping: true});
        setTimeout(() => {if (timer) clearInterval(timer); server.close();}, 0);
        return;
      }
      if ((request.url === '/v1/logs' || request.url === '/v1/traces') && !runConnection?.socket) {collector.ingest(data); return reply(200, {});}
      if (request.url === '/hook') return reply(200, await collector.hook(object(data.hook), Number(data.pid), string(data.timestamp), data.auto_start === true,
        data.capture_contents !== false, string(data.process_start_marker) || undefined,
        data.auto_trace === true ? true : data.auto_trace === false ? false : undefined,
        typeof data.tracing_dir === 'string' ? data.tracing_dir : undefined));
      const id = string(data.session_id);
      if (request.url === '/start') return reply(200, collector.start(id, typeof data.output_path === 'string' ? data.output_path : undefined, data.capture_contents !== false));
      if (request.url === '/stop') return reply(200, collector.stop(id));
      if (request.url === '/status') return reply(200, collector.status(id));
      reply(404, {error: 'Unknown operation'});
    } catch (error) {reply(400, {error: String(error)});}
  });
  server.requestTimeout = 12000;
  await new Promise<void>((done, reject) => {server.once('error', reject);
    if (connection.socket) server.listen(connection.socket, done);
    else server.listen(connection.port!, '127.0.0.1', done);
  });
  let published = false;
  try {
    if (runConnection) {
      if (connection.socket) chmodSync(connection.socket, 0o600);
      persist(join(state, 'connection.json'), JSON.stringify({...connection, run: true}), {flag: 'wx', mode: 0o600});
      published = true;
    }
    persist(join(state, 'receiver-owner.json'), JSON.stringify({pid: process.pid,
      marker: processStartMarker(process.pid), generation: connection.generation}), {mode: 0o600});
    timer = setInterval(() => {
      collector.tick();
      if (runConnection?.socket && !collector.captures.size && !collector.sessions.size &&
          Date.now() - lastActivity > 2500) void shutdown();
    }, 1000);
  } catch (error) {
    await new Promise<void>(done => server.close(() => done()));
    if (published) try {unlinkSync(join(state, 'connection.json'));} catch {}
    throw error;
  }
  async function shutdown() {
    if (timer) clearInterval(timer);
    if (server.listening) await new Promise<void>((done, reject) => {server.close(error =>
      error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : done());});
    if (connection.socket) {
      try {unlinkSync(connection.socket);} catch {}
      try {rmdirSync(dirname(connection.socket));} catch {}
    }
    try {
      const current = readConnection(state);
      if (current.generation === connection.generation) {
        unlinkSync(join(state, 'connection.json'));
        unlinkSync(join(state, 'receiver-owner.json'));
      }
    } catch {}
  }
  return {server, collector, close: shutdown};
}

// SPDX-License-Identifier: Apache-2.0
// Joins Antigravity lifecycle hook events with transcript_full.jsonl steps
// into a standard schema_version = 1 Agent Profiler Perfetto trace.
import {findLast} from '../agent-tracing/find-last.ts';
import {attachContext} from '../agent-tracing/context.ts';
import {
  writeTrace,
  compareTime,
  type Attrs,
  type Counter,
  type Session,
  type Slice,
} from '../agent-tracing/trace.ts';
import {ContextTracker, estimateContextTokens, type ContextItem} from '../pi-tracing/extensions/pi-tracing/context.ts';
import {fnv1a64} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {
  promptAnnotations,
  responseTextAnnotations,
  toolArgumentAnnotations,
  toolOutputAnnotations,
} from '../pi-tracing/extensions/pi-tracing/annotations.ts';
import {controlTool, inferProvider, integer, nonNegativeNumber, object, string} from './control.ts';
import {extractSubagentLink, type TranscriptSession, type TranscriptStep} from './transcript.ts';

export interface ClockSnapshotRecord {
  realtimeNs: string;
  boottimeNs: string;
}

export interface HookEvent {
  at: string; // CLOCK_REALTIME ns as decimal string
  event: 'SessionStart' | 'PreInvocation' | 'PostInvocation' | 'PreToolUse' | 'PostToolUse' | 'Stop';
  conversationId: string;
  rootConversationId: string;
  modelName?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  stepIdx?: number;
  toolCall?: {
    id?: string;
    name: string;
    args?: unknown;
    argsChars?: number;
  };
  error?: string;
  hasError?: boolean;
  resultChars?: number;
  resultOutput?: string;
  subagentLink?: {conversationId: string; logUri?: string};
  terminationReason?: string;
  fullyIdle?: boolean;
}

export interface Capture {
  id: string;
  session: string;
  pid: number;
  machineId: number;
  start: string;
  end: string;
  clocks: ClockSnapshotRecord[];
  harnessVersion?: string;
  model?: string;
  provider?: string;
  sessionLabels?: string[];
  incomplete?: boolean;
  capture_contents?: boolean;
  processStartMarker?: string; // local owner generation; never copied to trace
  published?: boolean;
  publishedSummary?: Record<string, unknown>;
  systemTraceStopped?: boolean;
  systemTraceResult?: Record<string, unknown>;
  driveUploaded?: boolean;
  driveResult?: Record<string, unknown>;
}

const minNs = (a: bigint, b: bigint) => a < b ? a : b;
const maxNs = (a: bigint, b: bigint) => a > b ? a : b;

interface InvocationWindow {
  startNs: bigint;
  endNs: bigint;
  incomplete: boolean;
  initialNumSteps: number;
  invocationNum: number;
  modelName?: string;
  toolPre: HookEvent[];
  toolPost: HookEvent[];
}

function buildWindows(sessionHooks: HookEvent[], captureEnd: bigint): InvocationWindow[] {
  const windows: InvocationWindow[] = [];
  let active: InvocationWindow | undefined;
  for (const h of sessionHooks) {
    const at = BigInt(h.at);
    if (h.event === 'PreInvocation') {
      if (active) {
        active.endNs = maxNs(active.startNs, at);
        active.incomplete = true;
      }
      active = {
        startNs: at,
        endNs: captureEnd,
        incomplete: true,
        initialNumSteps: h.initialNumSteps ?? 0,
        invocationNum: h.invocationNum ?? 0,
        modelName: h.modelName,
        toolPre: [],
        toolPost: [],
      };
      windows.push(active);
    } else if (h.event === 'PreToolUse') {
      active?.toolPre.push(h);
    } else if (h.event === 'PostToolUse') {
      active?.toolPost.push(h);
    } else if (h.event === 'PostInvocation' || h.event === 'Stop') {
      if (active) {
        active.endNs = maxNs(active.startNs, at);
        active.incomplete = false;
        active = undefined;
      }
    }
  }
  return windows;
}

/** Linear O(W + S) mapping from step_index to its enclosing hook invocation window. */
function mapStepsToWindows(
  steps: TranscriptStep[],
  windows: InvocationWindow[],
): Map<number, InvocationWindow> {
  const map = new Map<number, InvocationWindow>();
  if (!windows.length || !steps.length) return map;

  // Compute the next strictly larger initialNumSteps for each window in one reverse pass.
  const nextBound: number[] = new Array(windows.length).fill(Number.POSITIVE_INFINITY);
  let nextHigher = Number.POSITIVE_INFINITY;
  for (let i = windows.length - 1; i >= 0; i--) {
    const cur = windows[i]!.initialNumSteps;
    if (i + 1 < windows.length) {
      const succ = windows[i + 1]!.initialNumSteps;
      if (succ > cur) nextHigher = succ;
    }
    nextBound[i] = nextHigher > cur ? nextHigher : Number.POSITIVE_INFINITY;
  }

  // Two-pointer sweep over sorted steps and windows.
  let stepPtr = 0;
  for (let wi = 0; wi < windows.length; wi++) {
    const w = windows[wi]!;
    const lo = w.initialNumSteps;
    const hi = nextBound[wi]!;
    while (stepPtr < steps.length && steps[stepPtr]!.stepIndex < lo) stepPtr++;
    let scan = stepPtr;
    while (scan < steps.length && steps[scan]!.stepIndex < hi) {
      map.set(steps[scan]!.stepIndex, w);
      scan++;
    }
    stepPtr = scan;
  }
  return map;
}

export function convert(
  capture: Capture,
  transcripts: TranscriptSession[],
  hooks: HookEvent[] = [],
) {
  const first = BigInt(capture.start);
  const last = BigInt(capture.end);
  const captureContents = capture.capture_contents !== false;
  if (last < first) throw new Error('Recording end precedes start');

  const sessions: Session[] = [];
  const slices: Slice[] = [];
  const counters: Counter[] = [];
  const inputs = new Map<string, Slice>();
  const sessionBounds = new Map<string, {start: bigint; end: bigint}>();
  const delegates: {slice: Slice; child: string}[] = [];

  const add = (
    sessionId: string,
    id: string,
    track: string,
    name: string,
    start: bigint,
    end: bigint | undefined,
    attrs: Attrs,
  ): Slice | undefined => {
    if (start > last || (end ?? start) < first) return undefined;
    const partial = start < first || (end !== undefined && end > last);
    const s: Slice = {
      session: sessionId,
      id: `${sessionId}:${id}`,
      track,
      name,
      start: maxNs(first, start),
      ...(end !== undefined ? {end: minNs(last, maxNs(start, end))} : {}),
      attrs: {...attrs, ...(partial ? {incomplete: true} : {})},
      flows: [],
    };
    slices.push(s);
    return s;
  };

  const edge = (a: Slice | undefined, b: Slice | undefined) => {
    if (!a || !b || b.start < a.start) return;
    const flow = fnv1a64(`${capture.id}:${a.id}:${b.id}`) || 1n;
    a.flows.push(flow);
    b.flows.push(flow);
  };

  const hooksBySession = new Map<string, HookEvent[]>();
  for (const h of hooks) {
    const list = hooksBySession.get(h.conversationId) ?? [];
    list.push(h);
    hooksBySession.set(h.conversationId, list);
  }
  for (const list of hooksBySession.values()) {
    list.sort((a, b) => compareTime(BigInt(a.at), BigInt(b.at)));
  }

  // Build lookup of known child roles from parent invoke_subagent tool args.
  const childMeta = new Map<string, {parent: string; role: string}>();
  for (const source of transcripts) {
    const sessionHooks = hooksBySession.get(source.id) ?? [];
    const roleByStep = new Map<number, string>();
    const roleByCallId = new Map<string, string>();
    for (const h of sessionHooks) {
      if (h.toolCall?.name === 'invoke_subagent') {
        const a = object(h.toolCall.args);
        const role = string(a.Role).trim() || string(a.TypeName).trim() || 'subagent';
        if (h.stepIdx !== undefined) roleByStep.set(h.stepIdx, role);
        if (h.toolCall.id) roleByCallId.set(h.toolCall.id, role);
        if (h.event === 'PostToolUse' && h.subagentLink) {
          childMeta.set(h.subagentLink.conversationId, {parent: source.id, role});
        }
      }
    }
    let lastInvokeRole: string | undefined;
    for (const step of source.steps) {
      if (step.type === 'PLANNER_RESPONSE' && step.toolCalls) {
        const inv = step.toolCalls.find(tc => tc.name === 'invoke_subagent');
        if (inv) {
          const a = object(inv.args);
          lastInvokeRole = string(a.Role).trim() || string(a.TypeName).trim() || 'subagent';
        }
      } else if (step.type === 'GENERIC' && step.subagentLink) {
        if (!childMeta.has(step.subagentLink.conversationId)) {
          childMeta.set(step.subagentLink.conversationId, {
            parent: source.id,
            role: lastInvokeRole ?? 'subagent',
          });
        }
      }
    }
  }

  // Ensure any child sessions seen only in hooks also get a TranscriptSession stub.
  const allSources: TranscriptSession[] = [...transcripts];
  const seenSourceIds = new Set(allSources.map(s => s.id));
  for (const [convId, list] of hooksBySession) {
    if (!seenSourceIds.has(convId)) {
      seenSourceIds.add(convId);
      allSources.push({
        id: convId,
        parent: convId === capture.session ? undefined : (childMeta.get(convId)?.parent ?? capture.session),
        role: childMeta.get(convId)?.role,
        steps: [],
        unparseableLines: 0,
        missingChildren: [],
      });
    }
    for (const h of list) {
      if (h.event === 'PostToolUse' && h.toolCall?.name === 'invoke_subagent' && h.subagentLink && !childMeta.has(h.subagentLink.conversationId)) {
        const a = object(h.toolCall.args);
        const role = string(a.Role).trim() || string(a.TypeName).trim() || 'subagent';
        childMeta.set(h.subagentLink.conversationId, {parent: convId, role});
      }
    }
  }

  // Process root session first, then child sessions in chronological order.
  allSources.sort((a, b) => {
    if (a.id === capture.session) return -1;
    if (b.id === capture.session) return 1;
    const aStart = hooksBySession.get(a.id)?.[0]?.at ?? a.steps[0]?.createdAtNs?.toString() ?? capture.start;
    const bStart = hooksBySession.get(b.id)?.[0]?.at ?? b.steps[0]?.createdAtNs?.toString() ?? capture.start;
    return compareTime(BigInt(aStart), BigInt(bStart));
  });

  // Pre-compute child session bounds for parent Delegate spans.
  for (const source of allSources) {
    const sh = hooksBySession.get(source.id) ?? [];
    const hookFirst = sh.length ? BigInt(sh[0]!.at) : undefined;
    const hookLast = sh.length ? BigInt(sh.at(-1)!.at) : undefined;
    const stepFirst = source.steps.find(s => s.createdAtNs !== undefined)?.createdAtNs;
    const stepLast = findLast(source.steps, s => s.completedAtNs !== undefined || s.createdAtNs !== undefined);
    const stepLastNs = stepLast?.completedAtNs ?? stepLast?.createdAtNs;
    const start = source.id === capture.session
      ? first
      : maxNs(first, hookFirst ?? stepFirst ?? first);
    const end = source.id === capture.session
      ? last
      : minNs(last, maxNs(start, hookLast ?? stepLastNs ?? last));
    sessionBounds.set(source.id, {start, end});
  }

  for (const source of allSources) {
    const id = source.id;
    const isRoot = id === capture.session;
    const sh = hooksBySession.get(id) ?? [];
    const bounds = sessionBounds.get(id)!;
    const hasActivity = sh.some(h => BigInt(h.at) >= first && BigInt(h.at) <= last)
      || source.steps.some(s => s.createdAtNs !== undefined && s.createdAtNs >= first && s.createdAtNs <= last);
    if (!isRoot && !hasActivity) continue;

    const meta = childMeta.get(id);
    const parentId = isRoot ? undefined : (source.parent ?? meta?.parent ?? capture.session);
    const childRole = isRoot ? undefined : (source.role ?? meta?.role ?? 'subagent');

    const windows = buildWindows(sh, bounds.end);
    const stepByIndex = new Map<number, TranscriptStep>();
    for (const s of source.steps) stepByIndex.set(s.stepIndex, s);
    const windowByStep = mapStepsToWindows(source.steps, windows);

    // Derive initial session model/provider strictly from in-capture observations
    // (never from stale pre-capture historical responses).
    const firstInCaptureHook = sh.find(h => {
      const t = BigInt(h.at);
      return h.modelName && t >= first && t <= last;
    });
    const firstInCaptureStep = source.steps.find(s => {
      if (s.type !== 'PLANNER_RESPONSE' || !s.model) return false;
      const w = windowByStep.get(s.stepIndex);
      if (w) return w.endNs >= first && w.startNs <= last;
      return s.createdAtNs !== undefined && s.createdAtNs >= first && s.createdAtNs <= last;
    });
    const initialModel = firstInCaptureStep?.model || firstInCaptureHook?.modelName || capture.model || '';
    const initialProvider = firstInCaptureStep?.provider || inferProvider(initialModel) || capture.provider || '';
    const hasHooks = sh.some(h => h.event === 'PreInvocation' || h.event === 'PreToolUse');

    const session: Session = {
      id,
      start: bounds.start,
      end: bounds.end,
      attrs: {
        harness: 'antigravity',
        recorder_version: 'agy-plugin-1',
        timing: hasHooks ? 'hook+transcript' : 'transcript',
        ...(initialModel ? {model: initialModel} : {}),
        ...(initialProvider ? {provider: initialProvider} : {}),
        ...(capture.harnessVersion ? {harness_version: capture.harnessVersion} : {}),
        ...(isRoot && capture.sessionLabels?.length ? {session_labels: capture.sessionLabels} : {}),
        ...(parentId ? {parent_session: parentId, child_role: childRole!} : {}),
        ...(capture.incomplete || source.unparseableLines > 0 ? {incomplete: true} : {}),
        ...(source.unparseableLines > 0 ? {unparseable_lines: source.unparseableLines} : {}),
        unavailable_child_sessions: source.missingChildren.length,
      },
    };
    sessions.push(session);

    // Group steps into turns in O(S) time.
    interface TurnBucket {
      id: string;
      startStepIndex: number;
      endStepIndex: number; // exclusive
      userStep?: TranscriptStep;
      systemStep?: TranscriptStep;
      sourceKind: 'user' | 'agent';
      windows: InvocationWindow[];
      steps: TranscriptStep[];
    }
    const turnBuckets: TurnBucket[] = [];
    if (isRoot) {
      const userSteps = source.steps.filter(s => s.type === 'USER_INPUT' && s.controlPrompt !== true);
      if (userSteps.length > 0) {
        for (let i = 0; i < userSteps.length; i++) {
          const u = userSteps[i]!;
          const endIdx = i + 1 < userSteps.length ? userSteps[i + 1]!.stepIndex : Number.POSITIVE_INFINITY;
          turnBuckets.push({
            id: `turn:${u.stepIndex}`,
            startStepIndex: u.stepIndex,
            endStepIndex: endIdx,
            userStep: u,
            sourceKind: 'user',
            windows: [],
            steps: [],
          });
        }
      } else if (windows.length > 0 || source.steps.length > 0) {
        turnBuckets.push({
          id: 'turn:0',
          startStepIndex: 0,
          endStepIndex: Number.POSITIVE_INFINITY,
          sourceKind: 'user',
          windows: [],
          steps: [],
        });
      }
    } else if (windows.length > 0 || source.steps.length > 0) {
      const sys = source.steps.find(s => s.type === 'SYSTEM_MESSAGE');
      turnBuckets.push({
        id: 'turn:0',
        startStepIndex: 0,
        endStepIndex: Number.POSITIVE_INFINITY,
        systemStep: sys,
        sourceKind: 'agent',
        windows: [],
        steps: [],
      });
    }

    // Partition windows and steps into turn buckets in single O(W + S + T) passes.
    const bucketByStepIndex = new Map<number, TurnBucket>();
    if (turnBuckets.length > 0) {
      let bi = 0;
      for (const w of windows) {
        while (bi + 1 < turnBuckets.length && w.initialNumSteps >= turnBuckets[bi + 1]!.startStepIndex) bi++;
        const bucket = turnBuckets[bi]!;
        if (w.initialNumSteps >= bucket.startStepIndex && w.initialNumSteps < bucket.endStepIndex) {
          bucket.windows.push(w);
        }
      }
      bi = 0;
      for (const s of source.steps) {
        while (bi + 1 < turnBuckets.length && s.stepIndex >= turnBuckets[bi + 1]!.startStepIndex) bi++;
        const bucket = turnBuckets[bi]!;
        if (s.stepIndex >= bucket.startStepIndex && s.stepIndex < bucket.endStepIndex) {
          bucket.steps.push(s);
          bucketByStepIndex.set(s.stepIndex, bucket);
        }
      }
    }

    const contextTracker = new ContextTracker();
    let contextItems: ContextItem[] = [];
    const responses: Slice[] = [];
    const responseByStepIndex = new Map<number, Slice>();
    const responseByWindow = new Map<InvocationWindow, Slice>();
    const emittedToolSteps = new Set<number>();
    const emittedToolCallIds = new Set<string>();
    const turnSlices = new Map<TurnBucket, Slice>();

    // Determine timestamps for each turn in O(T + Stops) using a single cursor over stopEvents.
    const stopEvents = sh.filter(h => h.event === 'Stop');
    let stopPtr = 0;
    for (let bi = 0; bi < turnBuckets.length; bi++) {
      const bucket = turnBuckets[bi]!;
      const firstWin = bucket.windows[0];
      const lastWin = bucket.windows.at(-1);
      const firstStepTs = bucket.steps.find(s => s.createdAtNs !== undefined)?.createdAtNs;
      const lastStep = findLast(bucket.steps, s => s.completedAtNs !== undefined || s.createdAtNs !== undefined);
      const lastStepTs = lastStep?.completedAtNs ?? lastStep?.createdAtNs;

      let turnStart = firstWin?.startNs ?? bucket.userStep?.createdAtNs ?? bucket.systemStep?.createdAtNs ?? firstStepTs ?? bounds.start;
      const nextBucket = bi + 1 < turnBuckets.length ? turnBuckets[bi + 1] : undefined;
      const nextWin = nextBucket?.windows[0];
      const nextTurnBoundary = nextWin?.startNs ?? nextBucket?.userStep?.createdAtNs ?? (bounds.end + 1n);

      while (stopPtr < stopEvents.length && BigInt(stopEvents[stopPtr]!.at) < turnStart) stopPtr++;
      let lastStop: HookEvent | undefined;
      while (stopPtr < stopEvents.length && BigInt(stopEvents[stopPtr]!.at) < nextTurnBoundary) {
        lastStop = stopEvents[stopPtr]!;
        stopPtr++;
      }

      const turnEnd = lastStop
        ? BigInt(lastStop.at)
        : lastWin
          ? lastWin.endNs
          : lastStepTs !== undefined
            ? maxNs(turnStart, lastStepTs)
            : bounds.end;
      if (turnStart > turnEnd) turnStart = turnEnd;

      // Skip turns whose activity happened entirely before recording started.
      if (turnEnd < first || turnStart > last) continue;

      // Avoid leaking pre-recording prompt text if recording started mid-turn.
      const promptInCapture = turnStart >= first;
      const incomplete = lastStop ? false : (lastWin ? lastWin.incomplete : false);
      const promptText = promptInCapture ? (bucket.userStep?.prompt ?? bucket.systemStep?.messageText) : undefined;
      const promptLen = bucket.userStep?.promptLength ?? bucket.systemStep?.messageText?.length;
      const attrs: Attrs = {
        kind: 'prompt',
        turn_id: bucket.id,
        ...promptAnnotations(promptText, captureContents),
        ...(promptText === undefined && promptLen !== undefined ? {length: promptLen} : {}),
        ...(incomplete ? {incomplete: true} : {}),
        ...(lastStop?.terminationReason && lastStop.terminationReason !== 'NO_TOOL_CALL'
          ? {outcome: lastStop.terminationReason}
          : {}),
      };
      const promptSlice = add(id, bucket.id, 'Turns', 'prompt', turnStart, turnEnd, attrs);
      if (promptSlice) {
        turnSlices.set(bucket, promptSlice);
        const inputSlice = add(id, `${bucket.id}:input`, 'Inputs', 'prompt-input', maxNs(first, turnStart), undefined, {
          source: bucket.sourceKind,
        });
        edge(inputSlice, promptSlice);
        if (inputSlice && !inputs.has(id)) inputs.set(id, inputSlice);
      }
    }

    const turnForStep = (stepIndex: number): Slice | undefined => {
      const bucket = bucketByStepIndex.get(stepIndex);
      return bucket ? turnSlices.get(bucket) : undefined;
    };

    // Walk transcript steps in order. Historical pre-capture steps update
    // contextItems for accurate context-size reconstruction, but NEVER emit
    // slices or leak pre-recording content into the trace.
    for (const step of source.steps) {
      if (step.type === 'USER_INPUT' && step.controlPrompt !== true) {
        const chars = step.contentChars || step.promptLength || 0;
        contextItems.push({
          id: `user:${step.stepIndex}`,
          category: 'prompts',
          chars,
          tokens: estimateContextTokens(chars),
          source_kind: 'prompt',
          label: 'User prompt',
        });
      } else if (step.type === 'SYSTEM_MESSAGE') {
        const chars = step.contentChars;
        if (chars > 0) {
          contextItems.push({
            id: `sys:${step.stepIndex}`,
            category: 'messages',
            chars,
            tokens: estimateContextTokens(chars),
            source_kind: 'message',
            label: 'System message',
          });
        }
      } else if (step.type === 'CHECKPOINT') {
        const w = windowByStep.get(step.stepIndex);
        const start = step.createdAtNs ?? w?.startNs;
        if (start !== undefined && start >= first && start <= last) {
          const end = step.completedAtNs ?? (start + 1_000_000n);
          add(id, `compact:${step.stepIndex}`, 'Compaction', 'compaction', start, maxNs(start, end), {
            kind: 'compaction',
            trigger: step.trigger ?? 'auto',
            skipped: step.skipped === true,
            success: step.success !== false,
            ...(step.beforeTokens !== undefined ? {tokens_before: step.beforeTokens} : {}),
            ...(step.afterTokens !== undefined ? {tokens_after: step.afterTokens} : {}),
          });
        }
        if (step.success !== false && step.skipped !== true) {
          contextItems = [];
          contextTracker.reset();
        }
      } else if (step.type === 'ERROR_MESSAGE') {
        const w = windowByStep.get(step.stepIndex);
        const at = step.createdAtNs ?? w?.startNs;
        if (at !== undefined && at >= first && at <= last) {
          add(id, `error:${step.stepIndex}`, 'Requests', 'request-error', at, undefined, {
            kind: 'provider-request',
            is_error: true,
            ...(step.errorCode !== undefined ? {status_code: step.errorCode} : {}),
            ...(captureContents && step.error ? {error: step.error} : {}),
          });
        }
      } else if (step.type === 'PLANNER_RESPONSE') {
        const w = windowByStep.get(step.stepIndex);
        let emitResponse = false;
        let respStart = first;
        let respEnd = first;
        let timing = 'transcript';
        let incomplete = false;

        if (w) {
          const firstToolPre = w.toolPre.length ? BigInt(w.toolPre[0]!.at) : undefined;
          respStart = w.startNs;
          respEnd = firstToolPre !== undefined ? maxNs(respStart, firstToolPre) : w.endNs;
          timing = 'hook';
          incomplete = w.incomplete && firstToolPre === undefined;
          emitResponse = respEnd >= first && respStart <= last;
        } else if (step.createdAtNs !== undefined && step.createdAtNs >= first && step.createdAtNs <= last) {
          // Transcript-only fallback: strictly require createdAtNs within [first, last],
          // and NEVER extend across an idle gap onto a later USER_INPUT step.
          respStart = step.createdAtNs;
          const nextGeneric = step.toolCalls?.length
            ? stepByIndex.get(step.stepIndex + 1)
            : undefined;
          const toolStartTs = nextGeneric?.type === 'GENERIC' ? nextGeneric.createdAtNs : undefined;
          respEnd = toolStartTs !== undefined && toolStartTs >= respStart && toolStartTs <= last
            ? toolStartTs
            : respStart;
          timing = 'transcript';
          emitResponse = true;
        }

        if (emitResponse) {
          const model = step.model || w?.modelName || initialModel;
          const provider = step.provider || inferProvider(model) || initialProvider;
          const stopReason = step.toolCalls && step.toolCalls.length > 0 ? 'tool_use' : 'end_turn';

          const attrs: Attrs = {
            kind: 'assistant-message',
            timing,
            ...(model ? {model} : {}),
            ...(provider ? {provider} : {}),
            stop_reason: stopReason,
            ...(step.responseId ? {response_id: step.responseId} : {}),
            ...(step.requestId ? {request_id: step.requestId} : {}),
            ...(step.traceId ? {trace_id: step.traceId} : {}),
            ...(incomplete ? {incomplete: true} : {}),
            ...responseTextAnnotations(step.replyText, captureContents),
          };

          if (respStart >= first && respEnd <= last) {
            if (step.inputTokens !== undefined) attrs.input_tokens = step.inputTokens;
            if (step.outputTokens !== undefined) attrs.output_tokens = step.outputTokens;
            if (step.cacheReadTokens !== undefined) attrs.cache_read_tokens = step.cacheReadTokens;
            if (step.cacheWriteTokens !== undefined) attrs.cache_write_tokens = step.cacheWriteTokens;
            if (step.reasoningTokens !== undefined) attrs.reasoning_tokens = step.reasoningTokens;
            if (step.totalTokens !== undefined) attrs.total_tokens = step.totalTokens;
            if (step.inputTokens !== undefined) {
              const promptTokens = step.inputTokens
                + (step.cacheReadTokens ?? 0)
                + (step.cacheWriteTokens ?? 0);
              attrs.prompt_tokens = promptTokens;
              attrs.context_tokens = promptTokens;
              attrs.context_source = 'reported-input';
            }
            if (step.costUsd !== undefined) attrs.cost_usd = step.costUsd;
            if (step.costInputUsd !== undefined) attrs.cost_input_usd = step.costInputUsd;
            if (step.costOutputUsd !== undefined) attrs.cost_output_usd = step.costOutputUsd;
            if (step.costCacheReadUsd !== undefined) attrs.cost_cache_read_usd = step.costCacheReadUsd;
            if (step.costCacheWriteUsd !== undefined) attrs.cost_cache_write_usd = step.costCacheWriteUsd;
          }

          const responseSlice = add(id, `resp:${step.stepIndex}`, 'Responses', 'response', respStart, respEnd, attrs);
          if (responseSlice) {
            responses.push(responseSlice);
            responseByStepIndex.set(step.stepIndex, responseSlice);
            if (w && !responseByWindow.has(w)) responseByWindow.set(w, responseSlice);
            edge(turnForStep(step.stepIndex), responseSlice);
            add(id, `step:${step.stepIndex}`, 'Steps', 'step', respStart, respEnd, {kind: 'turn'});

            const reportedTokens = integer(attrs.context_tokens);
            if (contextItems.length > 0 || reportedTokens !== undefined) {
              const snapshot = contextTracker.snapshot([...contextItems], {
                stage: 'transcript-observed',
                basis: 'chars/4',
                coverage: 'partial',
                model,
                ...(reportedTokens !== undefined ? {reported_tokens: reportedTokens} : {}),
              });
              attachContext(responseSlice, snapshot, counters, responseSlice.start);
            }
          }
        }

        // Update context items with this assistant response and its tool calls for the NEXT request.
        if (step.contentChars > 0) {
          contextItems.push({
            id: `assistant:${step.stepIndex}`,
            category: 'assistant',
            chars: step.contentChars,
            tokens: estimateContextTokens(step.contentChars),
            source_kind: 'response',
            label: 'Assistant history',
          });
        }
        if (step.toolCalls) {
          for (let ti = 0; ti < step.toolCalls.length; ti++) {
            const tc = step.toolCalls[ti]!;
            if (tc.argsChars > 0) {
              contextItems.push({
                id: `call:${step.stepIndex}:${ti}`,
                category: 'assistant',
                chars: tc.argsChars,
                tokens: estimateContextTokens(tc.argsChars),
                source_kind: 'tool',
                ...(tc.id ? {source_id: tc.id} : {}),
                label: 'Tool arguments',
              });
            }
          }
        }
      } else if (step.type === 'GENERIC') {
        if (step.contentChars > 0) {
          contextItems.push({
            id: `result:${step.stepIndex}`,
            category: 'results',
            chars: step.contentChars,
            tokens: estimateContextTokens(step.contentChars),
            source_kind: 'tool',
            label: 'Tool result',
          });
        }
      }
    }

    // Index PostToolUse hooks by callId and stepIdx for O(1) amortized pairing.
    const preHooks = sh.filter(h => h.event === 'PreToolUse');
    const postByCallId = new Map<string, HookEvent[]>();
    const postByStepIdx = new Map<number, HookEvent[]>();
    for (const h of sh) {
      if (h.event !== 'PostToolUse') continue;
      if (h.toolCall?.id) {
        const q = postByCallId.get(h.toolCall.id) ?? [];
        q.push(h);
        postByCallId.set(h.toolCall.id, q);
      }
      if (h.stepIdx !== undefined) {
        const q = postByStepIdx.get(h.stepIdx) ?? [];
        q.push(h);
        postByStepIdx.set(h.stepIdx, q);
      }
    }
    const usedPost = new Set<HookEvent>();
    const popMatch = (queue: HookEvent[] | undefined, preAt: bigint): HookEvent | undefined => {
      if (!queue) return undefined;
      for (let i = 0; i < queue.length; i++) {
        const cand = queue[i]!;
        if (usedPost.has(cand)) continue;
        if (BigInt(cand.at) >= preAt) {
          usedPost.add(cand);
          return cand;
        }
      }
      return undefined;
    };

    for (let i = 0; i < preHooks.length; i++) {
      const pre = preHooks[i]!;
      const toolName = pre.toolCall?.name || 'tool';
      const args = captureContents ? pre.toolCall?.args : undefined;
      if (controlTool(toolName, pre.toolCall?.args)) {
        if (pre.stepIdx !== undefined) emittedToolSteps.add(pre.stepIdx);
        if (pre.toolCall?.id) emittedToolCallIds.add(pre.toolCall.id);
        continue;
      }

      const preAt = BigInt(pre.at);
      const post = (pre.toolCall?.id ? popMatch(postByCallId.get(pre.toolCall.id), preAt) : undefined)
        ?? (pre.stepIdx !== undefined ? popMatch(postByStepIdx.get(pre.stepIdx), preAt) : undefined);

      const genericStep = pre.stepIdx !== undefined ? stepByIndex.get(pre.stepIdx) : undefined;
      if (pre.stepIdx !== undefined) emittedToolSteps.add(pre.stepIdx);
      if (pre.toolCall?.id) emittedToolCallIds.add(pre.toolCall.id);

      const toolEnd = post ? BigInt(post.at) : bounds.end;
      const incomplete = !post;
      const exitCode = genericStep?.exitCode;
      const isError = Boolean(post?.hasError || (post?.error && post.error.length > 0) || (exitCode !== undefined && exitCode !== 0));
      const rawOutput = post?.resultOutput ?? genericStep?.output;
      const toolAttrs: Attrs = {
        kind: 'tool-execution',
        name: toolName,
        timing: 'hook',
        ...(pre.toolCall?.id ? {call_id: pre.toolCall.id} : {}),
        ...(pre.stepIdx !== undefined ? {step_index: pre.stepIdx} : {}),
        ...(captureContents ? toolArgumentAnnotations(args, true) : {}),
        ...(exitCode !== undefined ? {exit_code: exitCode} : {}),
        ...(incomplete ? {incomplete: true} : {is_error: isError}),
        ...(captureContents && post?.error ? {error: post.error.slice(0, 1024)} : {}),
        ...toolOutputAnnotations(rawOutput, captureContents),
      };
      const toolSlice = add(id, `tool:${pre.toolCall?.id || pre.stepIdx || i}`, 'Tools', toolName, preAt, toolEnd, toolAttrs);
      if (toolSlice) {
        const w = pre.stepIdx !== undefined ? windowByStep.get(pre.stepIdx) : undefined;
        const parentResp = (w ? responseByWindow.get(w) : undefined)
          ?? findLast(responses, r => (r.end ?? r.start) <= toolSlice.start);
        edge(parentResp, toolSlice);

        // Only emit subagent delegation span for genuine invoke_subagent tool calls.
        if (toolName === 'invoke_subagent') {
          const subLink = post?.subagentLink ?? genericStep?.subagentLink
            ?? (post?.resultOutput ? extractSubagentLink(post.resultOutput) : undefined);
          if (subLink) {
            const childBounds = sessionBounds.get(subLink.conversationId);
            const a = object(pre.toolCall?.args);
            const role = string(a.Role).trim() || string(a.TypeName).trim() || 'subagent';
            const delEnd = childBounds ? maxNs(toolEnd, childBounds.end) : toolEnd;
            const delSlice = add(id, `delegate:${subLink.conversationId}`, 'Delegates', 'delegate', preAt, delEnd, {
              kind: 'child-operation',
              child_session: subLink.conversationId,
              role,
              ...(!childBounds ? {incomplete: true} : {}),
            });
            if (delSlice) {
              delegates.push({slice: delSlice, child: subLink.conversationId});
              edge(pre.stepIdx !== undefined ? turnForStep(pre.stepIdx) : turnSlices.values().next().value, delSlice);
            }
          }
        }
      }
    }

    // Transcript-only fallback for tool executions not covered by hooks (strictly within capture window).
    for (const step of source.steps) {
      if (step.type !== 'PLANNER_RESPONSE' || !step.toolCalls?.length) continue;
      const respSlice = responseByStepIndex.get(step.stepIndex);
      if (!respSlice) continue;
      for (let ti = 0; ti < step.toolCalls.length; ti++) {
        const tc = step.toolCalls[ti]!;
        const targetStepIndex = step.stepIndex + 1 + ti;
        if (emittedToolSteps.has(targetStepIndex) || (tc.id && emittedToolCallIds.has(tc.id))) continue;
        if (controlTool(tc.name, tc.args)) continue;
        const generic = stepByIndex.get(targetStepIndex);
        if (!generic || generic.type !== 'GENERIC') continue;
        const tStart = generic.createdAtNs ?? respSlice.end ?? bounds.start;
        const tEnd = generic.completedAtNs ?? maxNs(tStart, generic.createdAtNs ?? tStart);
        if (tEnd < first || tStart > last) continue;
        emittedToolSteps.add(targetStepIndex);
        const isError = Boolean((generic.error && generic.error.length > 0) || (generic.exitCode !== undefined && generic.exitCode !== 0));
        const toolSlice = add(id, `tool:step:${targetStepIndex}`, 'Tools', tc.name, tStart, tEnd, {
          kind: 'tool-execution',
          name: tc.name,
          timing: 'transcript',
          step_index: targetStepIndex,
          ...(tc.id ? {call_id: tc.id} : {}),
          ...(captureContents && tc.args !== undefined ? toolArgumentAnnotations(tc.args, true) : {}),
          ...(generic.exitCode !== undefined ? {exit_code: generic.exitCode} : {}),
          is_error: isError,
          ...toolOutputAnnotations(generic.output, captureContents),
        });
        if (toolSlice) {
          edge(respSlice, toolSlice);
          if (tc.name === 'invoke_subagent' && generic.subagentLink) {
            const childBounds = sessionBounds.get(generic.subagentLink.conversationId);
            const a = object(tc.args);
            const role = string(a.Role).trim() || string(a.TypeName).trim() || 'subagent';
            const delEnd = childBounds ? maxNs(tEnd, childBounds.end) : tEnd;
            const delSlice = add(id, `delegate:${generic.subagentLink.conversationId}`, 'Delegates', 'delegate', tStart, delEnd, {
              kind: 'child-operation',
              child_session: generic.subagentLink.conversationId,
              role,
              ...(!childBounds ? {incomplete: true} : {}),
            });
            if (delSlice) {
              delegates.push({slice: delSlice, child: generic.subagentLink.conversationId});
              edge(turnForStep(step.stepIndex), delSlice);
            }
          }
        }
      }
    }

    // Counters (tokens, context, and optional cost only when priced).
    responses.sort((a, b) => compareTime(a.end ?? a.start, b.end ?? b.start));
    for (const [name, key, cumulative] of [
      ['Input tokens', 'input_tokens', true],
      ['Output tokens', 'output_tokens', true],
      ['Context size', 'context_tokens', false],
    ] as const) {
      let total = 0;
      const samples = responses.flatMap(s => {
        const value = integer(s.attrs[key]);
        if (value === undefined) return [];
        total = cumulative ? total + value : value;
        return [{at: s.end ?? s.start, value: total}];
      });
      if (samples.length > 0) {
        counters.push({
          session: id,
          name,
          unit: 'tokens',
          ...(!cumulative ? {axis: 'llm.context.tokens'} : {}),
          samples,
        });
      }
    }

    let costTotal = 0;
    const costSamples = responses.flatMap(s => {
      const c = nonNegativeNumber(s.attrs.cost_usd);
      if (c === undefined) return [];
      costTotal += c;
      return [{at: s.end ?? s.start, value: costTotal}];
    });
    if (costSamples.length > 0) {
      counters.push({
        session: id,
        name: 'Cost (USD)',
        unit: 'USD',
        double: true,
        samples: costSamples,
      });
    }

    if (responses.some(r => r.attrs.context_tokens !== undefined)) {
      session.attrs.peak_context_tokens = Math.max(0, ...responses.map(r => Number(r.attrs.context_tokens ?? 0)));
    }

    // Emit mid-session run-configuration spans if model/provider changed during the capture.
    const configs: {id: string; start: bigint; end: bigint; attrs: Attrs}[] = [];
    let prevConfigKey = '';
    for (const r of responses) {
      const model = string(r.attrs.model);
      const provider = string(r.attrs.provider);
      if (!model && !provider) continue;
      const cfgAttrs: Attrs = {
        kind: 'configuration',
        harness: 'antigravity',
        ...(model ? {model} : {}),
        ...(provider ? {provider} : {}),
        ...(isRoot && capture.sessionLabels?.length ? {session_labels: capture.sessionLabels} : {}),
      };
      const key = JSON.stringify(cfgAttrs);
      if (key === prevConfigKey) continue;
      prevConfigKey = key;
      if (configs.length > 0) configs.at(-1)!.end = r.start;
      configs.push({id: `${r.id}:configuration`, start: r.start, end: session.end, attrs: cfgAttrs});
    }
    if (configs.length === 1) {
      for (const k of ['model', 'provider'] as const) {
        if (configs[0]!.attrs[k] !== undefined) {
          session.attrs[k] = configs[0]!.attrs[k]!;
        }
      }
    } else if (configs.length > 1) {
      for (const cfg of configs) add(id, cfg.id, 'Session', 'run-configuration', cfg.start, cfg.end, cfg.attrs);
    }
  }

  for (const {slice, child} of delegates) edge(slice, inputs.get(child));

  const trace = writeTrace({
    capture: capture.id,
    pid: capture.pid,
    machineId: capture.machineId,
    processName: 'agy',
    processLabel: 'Antigravity',
    category: 'agentprof',
    mainThread: capture.pid > 0 ? {tid: capture.pid, name: 'agy'} : undefined,
    sessions,
    slices,
    counters,
    clocks: capture.clocks.map(c => ({
      realtimeNs: BigInt(c.realtimeNs),
      boottimeNs: BigInt(c.boottimeNs),
    })),
  });

  const messages = slices.filter(s => s.attrs.kind === 'assistant-message');
  return {
    trace,
    summary: {
      sessions: sessions.length,
      responses: messages.length,
      tools: slices.filter(s => s.attrs.kind === 'tool-execution').length,
      inputTokens: messages.reduce((n, s) => n + Number(s.attrs.input_tokens ?? 0), 0),
      promptTokens: messages.reduce((n, s) => n + Number(s.attrs.prompt_tokens ?? 0), 0),
      outputTokens: messages.reduce((n, s) => n + Number(s.attrs.output_tokens ?? 0), 0),
      unavailableChildren: allSources.reduce((n, s) => n + s.missingChildren.length, 0),
    },
  };
}

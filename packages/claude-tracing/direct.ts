// SPDX-License-Identifier: Apache-2.0
import {findLast} from '../agent-tracing/find-last.ts';
import {attachContext} from '../agent-tracing/context.ts';
import {ContextTracker, instructionCategory, type ContextItem} from '../pi-tracing/extensions/pi-tracing/context.ts';
import {writeTrace, compareTime, type Observation, type Session, type Slice, type Counter, type Attrs} from '../agent-tracing/trace.ts';
import {fnv1a64} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {promptAnnotations, toolArgumentAnnotations} from '../pi-tracing/extensions/pi-tracing/annotations.ts';

type Data = Record<string, unknown>;
const object = (v: unknown): Data => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Data : {};
const text = (v: unknown) => typeof v === 'string' ? v : '';
const value = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
const tokens = (v: unknown) => Number.isSafeInteger(value(v)) ? value(v) : undefined;
const ms = (v: number) => BigInt(Math.round(v * 1e6));
const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;

export function convertDirectObservations(rows: Observation[]): {trace: Uint8Array; summary: Data} {
  // A resumed conversation may visit the same native id again in one recording.
  // Keep each capture window distinct so open operations cannot cross /resume.
  const firstSegment = new Map<string, number>();
  for (const r of rows) if (r.source === 'claude.mod' && !firstSegment.has(text(r.data.session_id)))
    firstSegment.set(text(r.data.session_id), Number(r.data.segment ?? 0));
  rows = rows.map(r => {
    if (r.source !== 'claude.mod' || Number(r.data.segment ?? 0) === firstSegment.get(text(r.data.session_id))) return r;
    const id = `${r.data.session_id}:${r.data.segment}`;
    return {...r, data: {...r.data, native_session_id: r.data.session_id, session_id: id,
      ...(r.data.event === 'session' ? {id} : {})}};
  });
  const identity = rows.find(r => r.source === 'process_start');
  if (!identity || !tokens(identity.data.pid) || !text(identity.data.captureId)) throw new Error('Missing Claude process identity');
  const capture = text(identity.data.captureId);
  const events = rows.filter(r => r.source === 'claude.mod').sort((a, b) => compareTime(BigInt(a.timestamp), BigInt(b.timestamp)));
  const captureContents = !events.some(r => r.data.event === 'session' && r.data.capture_contents === false);
  if (!events.length) throw new Error('No direct Claude events captured');
  const last = BigInt(events.at(-1)!.timestamp);
  const agents = new Map<string, Data>();
  for (const r of events.filter(r => r.data.event === 'agent')) agents.set(`${r.data.session_id}/${r.data.agent_id}`, r.data);
  const scope = (d: Data) => `${text(d.session_id)}${d.agent_id ? '/' + text(d.agent_id) : ''}`;
  const key = (d: Data) => `${scope(d)}:${d.event}:${d.id}`;
  const ends = new Map(events.filter(r => r.data.phase === 'end').map(r => [key(r.data), r]));
  const sessions = new Map<string, Session>();
  const getSession = (r: Observation) => {
    const id = scope(r.data), at = BigInt(r.timestamp);
    let session = sessions.get(id);
    if (!session) {
      const native = agents.get(id);
      session = {id, start: at, end: at, attrs: {harness: 'claude-code',
        ...(r.data.native_session_id ? {native_session_id: text(r.data.native_session_id)} : {}),
        provider: sessions.get(text(r.data.session_id))?.attrs.provider ?? 'anthropic', timing: 'mod-hooks',
        ...(r.data.agent_id ? {parent_session: `${r.data.session_id}${native?.parent_agent_id ? '/' + native.parent_agent_id : ''}`,
          agent_id: text(r.data.agent_id), child_role: text(native?.role) || 'internal', ...(native?.model ? {model: text(native.model)} : {})} : {})}};
      sessions.set(id, session);
    }
    session.start = min(session.start, at); session.end = max(session.end, at);
    return session;
  };
  for (const r of events) {
    if (!text(r.data.session_id)) continue;
    const session = getSession(r);
    if (r.data.event === 'session' && r.data.phase === 'begin') {
      if (r.data.model) session.attrs.model = text(r.data.model);
      if (r.data.version) session.attrs.harness_version = text(r.data.version);
      if (r.data.provider) session.attrs.provider = text(r.data.provider);
    }
  }
  const captureEnd = (d: Data) => {
    const closed = ends.get(`${text(d.session_id)}:session:${text(d.session_id)}`);
    return closed ? BigInt(closed.timestamp) : last;
  };
  // A manual stop can cut through child work. Extend its capture to that
  // boundary so unfinished spans and counter resets stay inside the capture.
  for (const r of events.filter(r => r.data.phase === 'begin')) {
    const d = r.data;
    const open = ['prompt', 'response', 'tool', 'compaction'].includes(text(d.event)) && !ends.has(key(d));
    const childOpen = d.event === 'agent' && !events.some(v => scope(v.data) === scope(d) && v.data.event === 'prompt' && v.data.phase === 'end');
    if (open || childOpen) getSession(r).end = max(getSession(r).end, captureEnd(d));
  }
  for (const session of sessions.values()) {
    if (!session.attrs.parent_session) {
      const closed = findLast(events, r => scope(r.data) === session.id && r.data.event === 'session' && r.data.phase === 'end');
      if (!closed || closed.data.dropped || rows.some(r => r.source === 'recovery')) session.attrs.incomplete = true;
      if (closed) session.attrs.stop_reason = text(closed.data.reason);
      if (closed?.data.dropped) session.attrs.dropped_events = tokens(closed.data.dropped)!;
    } else if (!events.some(r => scope(r.data) === session.id && r.data.event === 'prompt' && r.data.phase === 'end')) {
      session.attrs.incomplete = true;
    }
  }
  const slices: Slice[] = [], counters: Counter[] = [];
  const add = (r: Observation, track: string, name: string, start: bigint, end: bigint | undefined, attrs: Attrs, suffix = '') => {
    const slice: Slice = {id: key(r.data) + suffix, session: scope(r.data), track, name, start, end, attrs, flows: []};
    slices.push(slice); return slice;
  };
  const edge = (from?: Slice, to?: Slice) => {
    if (!from || !to || to.start < from.start) return;
    const id = fnv1a64(`${capture}:${from.id}:${to.id}`) || 1n; from.flows.push(id); to.flows.push(id);
  };
  const contextTrackers = new Map<string, ContextTracker>();
  const contextSamples: {slice: Slice; input: Data; stage: string; model: string; at: bigint; reported?: number}[] = [];
  const prompts = new Map<string, Slice>(), inputs = new Map<string, Slice>(), responses: Slice[] = [];
  const tools = new Map<string, Slice>(), dispatches = new Map<string, Slice>();
  const executions = new Map(events.filter(r => r.data.event === 'execution').map(r => [`${scope(r.data)}:${r.data.id}`, r]));
  const contextRows = events.filter(r => r.data.event === 'context' || (r.data.event === 'session' && r.data.phase === 'begin'));
  const usageAttrs = (raw: unknown): Attrs => {
    const u = object(raw), attrs: Attrs = {};
    for (const [source, target] of [['input_tokens', 'input_tokens'], ['output_tokens', 'output_tokens'],
      ['cache_read_input_tokens', 'cache_read_tokens'], ['cache_creation_input_tokens', 'cache_write_tokens']] as const) {
      const n = tokens(u[source]); if (n !== undefined) attrs[target] = n;
    }
    if (typeof attrs.input_tokens === 'number') {
      attrs.prompt_tokens = attrs.input_tokens
        + (typeof attrs.cache_read_tokens === 'number' ? attrs.cache_read_tokens : 0)
        + (typeof attrs.cache_write_tokens === 'number' ? attrs.cache_write_tokens : 0);
    }
    return attrs;
  };
  for (const r of events.filter(r => r.data.phase === 'begin' && ['prompt', 'agent'].includes(text(r.data.event)))) {
    const d = r.data, session = getSession(r), close = ends.get(key(d));
    const promptEnd = close ? BigInt(close.timestamp) : d.event === 'agent' ? session.end : captureEnd(d);
    const input = add(r, 'Inputs', 'prompt-input', BigInt(r.timestamp), undefined, {source: d.agent_id ? 'agent' : 'user'}, ':input');
    const prompt = add(r, 'Turns', 'prompt', BigInt(r.timestamp), promptEnd,
      {kind: 'prompt', ...promptAnnotations(d.prompt, captureContents), ...(tokens(d.prompt_length) !== undefined ? {length: tokens(d.prompt_length)!} : {}),
        ...(d.content_omitted ? {content_omitted: true} : {}),
        ...(d.started_before_capture ? {started_before_capture: true, incomplete: true} : {}),
        ...(!close && (d.event !== 'agent' || session.attrs.incomplete) ? {incomplete: true} : {}), ...(close?.data.aborted ? {aborted: true} : {})});
    prompts.set(`${session.id}:${d.id}`, prompt); inputs.set(session.id, input); edge(input, prompt);
  }
  for (const r of events.filter(r => r.data.event === 'response' && r.data.phase === 'begin')) {
    const d = r.data, close = ends.get(key(d)), result = close?.data ?? {}, u = object(result.usage);
    const start = BigInt(r.timestamp), end = close ? BigInt(close.timestamp) : captureEnd(d);
    const model = text(u.model) || text(d.model), session = getSession(r);
    const attrs: Attrs = {kind: 'assistant-message', model, provider: session.attrs.provider!, timing: 'mod-request-including-retries',
      ...usageAttrs(u), ...(d.effort !== undefined ? {effort: d.effort as string | number} : {}),
      ...(!close || result.incomplete || result.stop_reason === null ? {incomplete: true} : {})};
    for (const field of ['response_id', 'request_id', 'trace_id'] as const) {
      const id = text(result[field]).trim() || text(d[field]).trim();
      if (id && id.length <= 200) attrs[field] = id;
    }
    for (const [source, target] of [['first_content_ms', 'first_content_ns'], ['first_text_ms', 'first_text_ns']] as const) {
      const n = value(result[source]); if (n !== undefined) attrs[target] = Math.round(n * 1e6);
    }
    const context = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].map(tokens);
    if (context.every(v => v !== undefined)) attrs.context_tokens = context.reduce<number>((n, v) => n + v!, 0);
    // Context APIs describe only the main conversation, not an arbitrary child.
    if (!d.agent_id) {
      const reading = contextRows.find(v => scope(v.data) === session.id && v.data.id === d.id && BigInt(v.timestamp) >= end) ??
        findLast(contextRows, v => scope(v.data) === session.id && BigInt(v.timestamp) <= start);
      const window = tokens(object(d.context).window) ?? (reading?.data.model === model ? tokens(object(reading.data.context).window) : undefined);
      if (window) attrs.context_window_tokens = window;
    }
    const response = add(r, 'Responses', 'response', start, end, attrs); responses.push(response);
    if (d.context && !d.agent_id) contextSamples.push({slice: response, input: object(d.context), model,
      stage: 'request-input', at: start, reported: tokens(attrs.context_tokens)});
    add(r, 'Steps', 'step', start, end, {kind: 'turn', ...(attrs.incomplete ? {incomplete: true} : {})}, ':turn');
    edge(prompts.get(`${session.id}:${d.turn_id}`) ?? slices.find(s => s.session === session.id && s.attrs.kind === 'prompt' && s.start <= start && s.end! >= start), response);
  }
  for (const r of events.filter(r => r.data.event === 'tool' && r.data.phase === 'begin')) {
    const d = r.data, close = ends.get(key(d));
    const execution = executions.get(`${scope(d)}:${d.id}`);
    // Prefer the host-reported duration from the PostToolUse execution
    // event. The classic PostToolUse hook is not delivered when another
    // plugin runs first and the host skips this plugin's classic
    // handlers, so fall back to the duration the tool.call wrapper
    // measured itself and recorded on the tool end record. Both are
    // placed ending at the observed completion, with a distinct timing
    // label so the two measurements are never confused.
    const reportedDuration = value(execution?.data.duration_ms);
    const wrapperDuration = value(close?.data.duration_ms);
    const duration = reportedDuration ?? wrapperDuration, dispatchStart = BigInt(r.timestamp);
    const dispatchEnd = close ? BigInt(close.timestamp) : captureEnd(d);
    // Host duration has millisecond precision; allow rounding, not arbitrary
    // intervals outside the observed dispatch. Placement ends at PostToolUse,
    // or at the tool end record when the wrapper measured it.
    const measured = duration !== undefined && ms(duration) <= dispatchEnd - dispatchStart + ms(1);
    const end = measured ? BigInt((reportedDuration !== undefined ? execution : close)!.timestamp) : dispatchEnd;
    const start = measured ? end - ms(duration) : dispatchStart;
    const attrs: Attrs = {kind: 'tool-execution', call_id: text(d.id), ...toolArgumentAnnotations(d.arguments, captureContents),
      timing: measured ? (reportedDuration !== undefined ? 'reported-execution-duration' : 'mod-measured-duration') : 'dispatch-only',
      ...(d.content_omitted ? {content_omitted: true} : {}),
      ...(!measured || !close || close.data.incomplete ? {incomplete: true} : {}),
      ...(close ? {is_error: Boolean(close.data.is_error)} : execution ? {is_error: Boolean(execution.data.is_error)} : {}),
      ...(captureContents && typeof close?.data.output === 'string' ? {output: close.data.output} : {}),
      ...(captureContents && close?.data.output_truncated === true ? {output_truncated: true} : {})};
    const intent = captureContents ? object(d.arguments).description : undefined;
    if (captureContents && typeof intent === 'string') attrs.intent = intent;
    const tool = add(r, 'Tools', text(d.tool) || 'tool', start, end, attrs); tools.set(`${scope(d)}:${d.id}`, tool);
    const dispatch = add(r, 'Tool dispatch', text(d.tool) || 'tool', dispatchStart, dispatchEnd,
      {kind: 'tool-dispatch', call_id: text(d.id), timing: 'including-permissions-and-hooks',
        ...(!close || close.data.incomplete ? {incomplete: true} : {})}, ':dispatch');
    dispatches.set(`${scope(d)}:${d.id}`, dispatch);
    edge(dispatch, tool);
    edge(responses.filter(s => s.session === tool.session && s.start <= dispatchStart).at(-1), tool);
  }
  for (const r of events.filter(r => r.data.event === 'agent')) {
    const parent = `${r.data.session_id}${r.data.parent_agent_id ? '/' + r.data.parent_agent_id : ''}`;
    const key = `${parent}:${r.data.call_id}`, tool = tools.get(key), input = inputs.get(scope(r.data));
    if (tool) {
      tool.attrs.delegation = true; tool.attrs.child_session = scope(r.data);
      // Reported execution duration does not provide an exact start timestamp.
      // Fall back to the observed dispatch when its estimated start is too late.
      edge(input && tool.start <= input.start ? tool : dispatches.get(key), input);
    }
  }
  for (const r of events.filter(r => r.data.event === 'compaction' && r.data.phase === 'begin')) {
    const close = ends.get(key(r.data)), result = close?.data ?? {};
    const attrs: Attrs = {kind: 'compaction', trigger: text(r.data.trigger), timing: 'mod-compaction',
      ...usageAttrs(result.usage), ...(!close || result.incomplete ? {incomplete: true} : {success: result.success === true}),
      ...(result.skipped ? {skipped: true} : {})};
    for (const k of ['pre_tokens', 'post_tokens']) {const n = tokens(result[k]); if (n !== undefined) attrs[k] = n;}
    const compact = add(r, 'Compaction', r.data.trigger === 'precompute' ? 'precompute' : 'compact', BigInt(r.timestamp), close ? BigInt(close.timestamp) : captureEnd(r.data), attrs);
    if (result.context && !r.data.agent_id) contextSamples.push({slice: compact, input: object(result.context),
      stage: 'post-compaction', at: compact.end!, model: text(result.model)});
  }
  const turnContexts = new Map<string, {delta?: Observation; summary?: Observation}>();
  for (const r of events.filter(r => r.data.event === 'context')) {
    const id = `${scope(r.data)}:${text(r.data.id)}`, pair = turnContexts.get(id) ?? {};
    if (r.data.phase === 'summary') pair.summary = r;
    else pair.delta = r;
    turnContexts.set(id, pair);
  }
  for (const [id, {delta, summary}] of turnContexts) {
    const prompt = prompts.get(id), input = {...object(summary?.data.context), ...object(delta?.data.context)};
    if (!prompt || (!input.breakdown && !(Array.isArray(input.item_changes) && input.item_changes.length))) continue;
    contextSamples.push({slice: prompt, input, stage: 'transcript-observed',
      at: BigInt(delta?.timestamp ?? summary!.timestamp),
      model: text(summary?.data.model) || text(sessions.get(prompt.session)?.attrs.model)});
  }
  for (const r of events.filter(r => r.data.event === 'session' && r.data.phase === 'begin' && object(r.data.context).breakdown)) {
    const session = sessions.get(scope(r.data))!;
    const profile: Slice = {id: `profile:${session.id}`, session: session.id, track: 'Session', name: 'profile (1)',
      start: session.start, end: session.end, attrs: session.attrs, flows: []};
    contextSamples.push({slice: profile, input: object(r.data.context), model: text(r.data.model), stage: 'capture-start', at: profile.start});
  }
  const retainedItems = new Map<string, Map<string, ContextItem>>();
  for (const sample of contextSamples.sort((a, b) => compareTime(a.at, b.at))) {
    const {slice, input, model, stage, at, reported} = sample, breakdown = object(input.breakdown);
    const tracker = contextTrackers.get(slice.session) ?? new ContextTracker(); contextTrackers.set(slice.session, tracker);
    const categories: Record<string, number> = {};
    for (const raw of Array.isArray(breakdown.categories) ? breakdown.categories : []) {
      const c = object(raw), n = tokens(c.tokens); if (c.kind !== 'used' || n === undefined) continue;
      const name = text(c.name);
      const key = /message|conversation/i.test(name) ? 'messages' : /system|tool|memory|rule|skill|agent|command|environment|reminder/i.test(name)
        ? instructionCategory(name) : 'unattributed';
      categories[key] = (categories[key] ?? 0) + n;
    }
    let items = (Array.isArray(input.items) ? input.items : []) as ContextItem[];
    if (Array.isArray(input.item_changes)) {
      const retained = input.items_reset ? new Map<string, ContextItem>() : retainedItems.get(slice.session) ?? new Map<string, ContextItem>();
      for (const item of input.item_changes as ContextItem[]) retained.set(item.id, item);
      for (const id of Array.isArray(input.removed_items) ? input.removed_items : []) retained.delete(String(id));
      retainedItems.set(slice.session, retained); items = [...retained.values()];
      if (input.items_reset) tracker.reset();
    }
    attachContext(slice, tracker.snapshot(items, {stage, basis: Object.keys(categories).length ? 'native-summary' : 'chars/4', coverage: 'partial', model,
      ...(Object.keys(categories).length ? {categories} : {}), window_tokens: tokens(input.window), reported_tokens: reported,
      effective_window_tokens: tokens(breakdown.raw_max_tokens), compact_threshold_tokens: tokens(breakdown.auto_compact_threshold)}), counters, at);
  }
  for (const session of sessions.values()) {
    const work = responses.filter(s => s.session === session.id);
    const firstModel = text(work[0]?.attrs.model), requested = text(session.attrs.model);
    if (requested && firstModel && requested !== firstModel && requested.replace(/-\d{8}$/, '') === firstModel.replace(/-\d{8}$/, '')) {
      session.attrs.requested_model = requested; session.attrs.model = firstModel;
    }
    const usageWork = slices.filter(s => s.session === session.id && ['assistant-message', 'compaction'].includes(text(s.attrs.kind)))
      .sort((a, b) => compareTime(a.end!, b.end!));
    const configs: Slice[] = [];
    let previous = '';
    for (const response of work) {
      const attrs: Attrs = {harness: 'claude-code'};
      for (const k of ['model', 'provider', 'effort', 'context_window_tokens']) if (response.attrs[k] !== undefined) attrs[k] = response.attrs[k]!;
      const current = JSON.stringify(attrs); if (current === previous) continue;
      if (configs.length > 0) configs.at(-1)!.end = response.start;
      configs.push({...response, id: `config:${response.id}`, track: 'Session', name: 'run-configuration', end: session.end, attrs, flows: []});
      previous = current;
    }
    if (configs.length === 1) {
      for (const k of ['model', 'provider', 'effort', 'context_window_tokens']) {
        if (session.attrs[k] === undefined && configs[0]!.attrs[k] !== undefined) session.attrs[k] = configs[0]!.attrs[k]!;
      }
    } else if (configs.length > 1) {
      slices.push(...configs);
    }
    for (const [name, field] of [['Input tokens', 'input_tokens'], ['Output tokens', 'output_tokens'], ['Context size', 'context_tokens'], ['Context window', 'context_window_tokens']] as const) {
      const cumulative = field === 'input_tokens' || field === 'output_tokens';
      const samples: Counter['samples'] = []; let total = 0;
      for (const response of cumulative ? usageWork : work) {
        const n = tokens(response.attrs[field]); if (n === undefined) continue;
        total += n; samples.push({at: cumulative ? response.end! : response.start, value: cumulative ? total : n});
      }
      if (field === 'context_tokens' || field === 'context_window_tokens') {
        for (const r of contextRows.filter(v => scope(v.data) === session.id)) {
          const n = tokens(object(r.data.context)[field === 'context_tokens' ? 'tokens' : 'window']);
          if (n !== undefined) samples.push({at: BigInt(r.timestamp), value: n});
        }
        if (field === 'context_tokens') for (const compact of slices.filter(s => s.session === session.id && s.attrs.kind === 'compaction' && s.name !== 'precompute')) {
          const before = tokens(compact.attrs.pre_tokens), after = tokens(compact.attrs.post_tokens);
          if (before !== undefined) samples.push({at: compact.start, value: before});
          if (after !== undefined) samples.push({at: compact.end!, value: after});
        }
      }
      counters.push({session: session.id, name, unit: 'tokens', ...(!cumulative ? {axis: 'llm.context.tokens'} : {}), samples});
    }
    if (!session.attrs.parent_session) {
      const rootPrefix = `${session.id}/`;
      const costReadings = events
        .filter(r => text(r.data.session_id) === session.id && !r.data.agent_id)
        .map(r => ({
          at: BigInt(r.timestamp),
          event: text(r.data.event),
          phase: text(r.data.phase),
          total: value(r.data.session_cost_usd) ?? value(object(r.data.context).session_cost_usd),
        }))
        .filter((r): r is {at: bigint; event: string; phase: string; total: number} => r.total !== undefined);
      if (costReadings.length > 0) {
        const familyWork = slices
          .filter(s => (s.session === session.id || s.session.startsWith(rootPrefix)) &&
            ['assistant-message', 'compaction'].includes(text(s.attrs.kind)) &&
            s.end !== undefined && s.attrs.incomplete !== true)
          .sort((a, b) => compareTime(a.end!, b.end!));
        const firstSessionReading = costReadings.find(r => r.event === 'session' && r.phase === 'begin');
        let prevTotal = firstSessionReading ? firstSessionReading.total : 0;
        const startTotal = prevTotal;
        const costSamples: Counter['samples'] = [];
        for (const reading of costReadings) {
          if (reading === firstSessionReading) continue;
          if (reading.total < prevTotal) continue;
          const delta = Number((reading.total - prevTotal).toFixed(9));
          prevTotal = reading.total;
          const cumulative = Number((reading.total - startTotal).toFixed(9));
          if (delta > 0) {
            const target = findLast(familyWork, s => s.end! <= reading.at && s.attrs.cost_usd === undefined);
            if (target) target.attrs.cost_usd = delta;
          }
          if (costSamples.length === 0 || costSamples.at(-1)!.value !== cumulative) {
            costSamples.push({at: reading.at, value: cumulative});
          }
        }
        if (costSamples.length > 0) {
          counters.push({session: session.id, name: 'Cost (USD)', unit: 'USD', double: true, samples: costSamples});
        }
      }
    }
  }
  for (const r of events.filter(r => r.data.event === 'thread_work')) {
    const duration = typeof r.data.duration_ms === 'number' && Number.isFinite(r.data.duration_ms) ? r.data.duration_ms : undefined;
    if (duration === undefined || duration < 0) continue;
    const start = BigInt(r.timestamp);
    const attrs: Attrs = {kind: 'thread-work'};
    if (typeof r.data.tool === 'string') attrs.tool = r.data.tool;
    if (typeof r.data.call_id === 'string') attrs.call_id = r.data.call_id;
    slices.push({
      id: `thread:${scope(r.data)}:${r.data.id}`,
      session: scope(r.data),
      track: 'Main thread',
      name: text(r.data.name) || 'harness-work',
      start,
      end: start + ms(duration),
      attrs,
      flows: [],
      onMainThread: true,
    });
  }
  const pid = tokens(identity.data.pid)!;
  const trace = writeTrace({capture, pid, machineId: tokens(identity.data.machineId) ?? 0,
    processName: 'claude', processLabel: 'Claude Code', category: 'claude',
    mainThread: pid > 0 ? {tid: pid, name: 'claude'} : undefined,
    sessions: [...sessions.values()], slices, counters,
    clocks: rows.filter(r => r.source === 'clock_snapshot').map(r => ({realtimeNs: BigInt(text(r.data.realtimeNs)), boottimeNs: BigInt(text(r.data.boottimeNs))}))});
  return {trace, summary: {source: 'claude-mod', sessions: sessions.size, responses: responses.length, tools: tools.size,
    measuredResponses: responses.filter(s => !s.attrs.incomplete).length,
    incompleteOperations: slices.filter(s => s.attrs.incomplete && ['prompt', 'assistant-message', 'tool-execution', 'compaction'].includes(text(s.attrs.kind))).length,
    measuredTools: [...tools.values()].filter(t => !t.attrs.incomplete).length,
    compactions: slices.filter(s => s.attrs.kind === 'compaction').length,
    inputTokens: slices.reduce((n, s) => n + (tokens(s.attrs.input_tokens) ?? 0), 0),
    outputTokens: slices.reduce((n, s) => n + (tokens(s.attrs.output_tokens) ?? 0), 0)}};
}

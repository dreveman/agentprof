// SPDX-License-Identifier: Apache-2.0
// Observe the normal session without changing prompts, streams or tool results.
let capture, session, segment = 0, awaitingSession = false, legacy = false, transition = 'idle', ending = false, initialized = false;
let traceTurnId = null; // Turn begun with /trace: stop and publish when it completes.
let captureContents = true; // AGENTPROF_CAPTURE_CONTENTS=0 opts out across harnesses.
let toolOutputChars = 0; // AGENTPROF_TOOL_OUTPUT_CHARS; 0 keeps no tool output.
let controls = Promise.resolve(), checkpoints = Promise.resolve();
let countScope, countedItems = new Map();
// Attribute only new work observed by hooks after the one capture-start
// baseline. Never re-read and diff the whole transcript on each model step.
let contextChanges = [];
const observe = (s, item) => {
  if (s.capture?.active && s.capture === capture && s.session === session && s.segment === segment && !awaitingSession)
    contextChanges.push(item);
};
const measuredContext = reading => {
  const value = {...reading, item_changes: contextChanges, removed_items: []};
  contextChanges = [];
  return value;
};
const controlTools = new Map(), prompts = new Map(), toolScopes = new Map(), agents = new Map();
const epoch = Date.now(), monotonic = performance.now();
const encoder = new TextEncoder();
const now = () => String(BigInt(epoch) * 1000000n + BigInt(Math.round((performance.now() - monotonic) * 1000000)));
const text = value => typeof value === 'string' ? value.slice(0, 128 * 1024) : undefined;
const usage = value => value && Object.fromEntries(['model', 'input_tokens', 'output_tokens',
  'cache_read_input_tokens', 'cache_creation_input_tokens'].filter(k => value[k] !== undefined).map(k => [k, value[k]]));
const context = value => value && {tokens: value.tokens, window: value.window};
const costUsd = value => typeof value?.usd === 'number' && Number.isFinite(value.usd) && value.usd >= 0 ? value.usd : undefined;
const readContext = async ($, includeMessages = false) => {
  let usage;
  try {usage = await $.session.usage({breakdown: 'summary'});} catch {usage = await $.session.usage();}
  const value = context(usage.context) ?? {}, b = usage.context?.breakdown;
  const totalCost = costUsd(usage.cost);
  if (totalCost !== undefined) value.session_cost_usd = totalCost;
  if (b) value.breakdown = {
    categories: b.categories.map(c => ({name: c.name, tokens: c.tokens, kind: c.kind})),
    raw_max_tokens: b.rawMaxTokens, auto_compact_threshold: b.autoCompactThreshold,
    total_tokens: b.totalTokens,
  };
  if (includeMessages) try {
    // Counts and call identities only, never a second copy of transcript text.
    value.items = (await $.session.messages()).flatMap((message, index) => {
      const role = message.role, items = [], chars = (message.text ?? '').length;
      if (chars) items.push({id: `message:${index}`, category: role === 'assistant' ? 'assistant' : 'prompts',
        chars, tokens: Math.ceil(chars / 4), label: role === 'assistant' ? 'Assistant history' : 'User prompt', source_kind: role === 'assistant' ? 'response' : 'prompt'});
      for (const result of message.toolResults ?? []) {
        const chars = (result.text ?? '').length;
        items.push({id: `result:${result.tool_use_id}`, category: 'results', chars, tokens: Math.ceil(chars / 4),
          source_id: result.tool_use_id, source_kind: 'tool', label: 'Tool result'});
      }
      for (const call of captureContents ? message.toolUses ?? [] : []) {
        const chars = JSON.stringify(call.input ?? {}).length + (call.tool ?? '').length;
        items.push({id: `call:${call.tool_use_id}`, category: 'assistant', chars, tokens: Math.ceil(chars / 4),
          source_id: call.tool_use_id, source_kind: 'tool', label: 'Tool arguments'});
      }
      return items;
    });
  } catch {value.items_unavailable = true;}
  if (b && includeMessages) {
    const details = [
      ...(b.memoryFiles ?? []).map((entry, index) => ({id: `memory:${entry.type}:${index}`, category: 'rules', tokens: entry.tokens, label: 'Memory file'})),
      ...(b.mcpTools ?? []).filter(entry => entry.isLoaded).map(entry => ({id: `schema:${entry.name}`, category: 'tools', tokens: entry.tokens, label: entry.name.slice(0, 96)})),
      ...(b.skills?.skillFrontmatter ?? []).map(entry => ({id: `skill:${entry.name}`, category: 'skills', tokens: entry.tokens, label: entry.name.slice(0, 96)})),
      ...(b.agents ?? []).map(entry => ({id: `agent:${entry.agentType}`, category: 'tools', tokens: entry.tokens, label: entry.agentType.slice(0, 96)})),
    ];
    value.items = [...(value.items ?? []), ...details];
  }
  return value;
};
// A callback retains its recording and conversation segment, even when /resume
// revisits the same native session id or a new recording starts before it ends.
const scope = agentId => ({capture, session, segment, agent_id: agentId});
const record = (scope, event, phase, id, data = {}, timestamp = now()) => {
  const c = scope?.capture;
  if (!c?.active || c.error || awaitingSession || scope.session !== session || scope.segment !== segment) return false;
  let line;
  try {
    const row = {source: 'claude.mod', timestamp,
      data: {event, phase, id, session_id: scope.session, segment: scope.segment, agent_id: scope.agent_id, ...data}};
    if (!c.capture_contents) {
      if (row.data.prompt !== undefined || row.data.arguments !== undefined || row.data.output !== undefined) row.data.content_omitted = true;
      delete row.data.prompt; delete row.data.arguments; delete row.data.output;
    }
    const reading = row.data.context;
    if (reading?.items) {
      const identity = `${c.captureId}:${scope.session}:${scope.segment}`;
      const reset = reading.items_reset === true || identity !== countScope;
      const previous = reset ? new Map() : countedItems;
      const current = new Map(reading.items.map(item => [item.id, item]));
      const changed = [...current.values()].filter(item => JSON.stringify(previous.get(item.id)) !== JSON.stringify(item));
      row.data.context = {...reading, items_reset: reset, item_changes: changed,
        removed_items: [...previous.keys()].filter(id => !current.has(id))};
      delete row.data.context.items;
      countScope = identity; countedItems = current;
    }
    line = JSON.stringify(row) + '\n';
    if (line.length > 512 * 1024) {
      // Preserve the operation even when a very large tool input cannot fit.
      delete row.data.arguments; delete row.data.prompt; delete row.data.output;
      row.data.content_omitted = true;
      line = JSON.stringify(row) + '\n';
    }
  } catch {c.dropped++; return false;}
  const size = encoder.encode(line).length;
  // Leave room for the final loss count even after reaching the recording cap.
  if (event !== 'session' && c.totalBytes + size > 64 * 1024 * 1024) {c.dropped++; return false;}
  c.rows.push(line); c.queuedBytes += size; c.totalBytes += size; c.published = false;
  if (['response', 'tool', 'compaction'].includes(event)) {
    const key = `${scope.agent_id ?? ''}:${event}:${id}`;
    if (phase === 'begin') c.open[key] = {event, id, agent_id: scope.agent_id, session: scope.session, segment: scope.segment};
    if (phase === 'end') delete c.open[key];
  }
  return true;
};
const recordThreadWork = (s, name, startTs, startedAt, extra = {}) => {
  const durationMs = performance.now() - startedAt;
  if (durationMs < 0.05) return;
  record(s, 'thread_work', 'complete', `${name}:${startTs}`, {name, duration_ms: durationMs, ...extra}, startTs);
};
const fail = ($, c, error) => {
  if (c.error) return;
  c.error = String(error); c.active = false; c.published = false; c.timer?.cancel();
  void $.ui.log(`Recording stopped: ${c.error}. Saved observations remain in ${c.directory}.`).catch(() => {});
  $.ui.invalidate('ui.render');
};
// Keep unflushed observations in Claude's host, not only the mod worker. A reload
// can replay an interrupted chunk at the same path before accepting more work.
const checkpoint = ($) => {
  checkpoints = checkpoints.then(async () => {
    const {timer, pending, ...saved} = capture ?? {};
    await $.state.set({plugin: 'agentprof', key: 'recorder'}, {
      session, segment, awaitingSession, capture: capture ? saved : null, traceTurnId,
      prompts: [...prompts], agents: [...agents], contextChanges: [...contextChanges],
    });
  }).catch(error => {if (capture) fail($, capture, error);});
  return checkpoints;
};
const flush = ($, c) => {
  if (!c || c.error || (!c.rows.length && !c.batches.length)) return c?.pending;
  let body = '';
  const write = body => {
    const path = `${c.directory}/events-${String(c.chunk++).padStart(6, '0')}.jsonl`;
    c.batches.push({path, body});
  };
  // The host API caps each write at 4 MiB; this also fits non-ASCII JSON.
  for (const line of c.rows) {
    if (body.length + line.length > 512 * 1024) {write(body); body = '';}
    body += line;
  }
  if (body) write(body);
  c.rows = []; c.queuedBytes = 0;
  c.pending = c.pending.then(async () => {
    await checkpoint($);
    while (c.batches.length && !c.error) {
      const batch = c.batches[0];
      await $.fs.write(batch.path, batch.body);
      c.batches.shift();
      await checkpoint($);
    }
  }).catch(error => fail($, c, error));
  return c.pending;
};
const retain = async ($, c = capture) => {
  if (legacy) return;
  if (c?.queuedBytes > 256 * 1024) await flush($, c);
  else await checkpoint($);
};
const status = () => ({state: transition !== 'idle' ? transition : capture?.error ? 'error' : capture?.active ? 'recording' : 'idle',
  recording: capture?.active === true, published: capture?.published === true,
  ...(capture ? {path: capture.output, capture_id: capture.captureId, capture_directory: capture.directory,
    ...(capture.driveLink ? {drive_link: capture.driveLink} : {}),
    ...(capture.driveWarning ? {drive_warning: capture.driveWarning} : {}),
    ...(capture.error ? {error: capture.error} : {})} : {})});
const driveSuffix = value => value?.driveLink ? `\nOpen in UI: ${value.driveLink}` :
  value?.drive_link ? `\nOpen in UI: ${value.drive_link}` :
  value?.driveWarning ? `\n${value.driveWarning}` :
  value?.drive_warning ? `\n${value.drive_warning}` : '';
const statusText = value => value.error ? `Tracing failed: ${value.error}${value.capture_directory ? `\nSaved observations: ${value.capture_directory}` : ''}` :
  value.recording ? `Recording: ${value.path}` : value.published ? `Tracing is idle. Last saved trace: ${value.path}${driveSuffix(value)}` : 'Tracing is idle.';

// Default output inside AGENTPROF_TRACING_DIR when it is set. Auto-trace
// files carry the full session id (claude-<id>-<YYYYMMDD-HHMMSS>-<unique>);
// manual starts keep the writer's existing default name.
const tracedDefaultPath = async ($, auto) => {
  const dir = (await $.env.get('AGENTPROF_TRACING_DIR'))?.trim();
  if (!dir) return undefined;
  if (!auto) return `${dir}/claude-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.pftrace`;
  const ts = new Date().toISOString(), stamp = `${ts.slice(0, 10).replace(/-/g, '')}-${ts.slice(11, 19).replace(/:/g, '')}`;
  const id = String(session ?? 'session').replace(/[^A-Za-z0-9_-]+/g, '_');
  return `${dir}/claude-${id}-${stamp}-${crypto.randomUUID().slice(0, 6)}.pftrace`;
};
const startRecording = async ($, path) => {
  if (ending) return {...status(), started: false, error: 'Claude is exiting.'};
  if (capture?.active) return {...status(), started: false, error: 'A recording is already active. Stop it before starting another.'};
  if (path !== undefined && (typeof path !== 'string' || !path.trim() || !path.endsWith('.pftrace') || path.includes('\0')))
    return {...status(), started: false, error: 'output_path must name a .pftrace file.'};
  if (path === undefined) path = await tracedDefaultPath($, false);
  transition = 'starting';
  try {
    const root = await $.session.id(), model = await $.session.model(), version = (await $.session.version()).version;
    const reading = await readContext($, true);
    let provider = 'anthropic';
    if (['1', 'true'].includes(await $.env.get('CLAUDE_CODE_USE_BEDROCK'))) provider = 'bedrock';
    else if (['1', 'true'].includes(await $.env.get('CLAUDE_CODE_USE_VERTEX'))) provider = 'vertex';
    else if (['1', 'true'].includes(await $.env.get('CLAUDE_CODE_USE_FOUNDRY'))) provider = 'foundry';
    const result = await $.process.run(['node', `${$.plugin.root}/runtime/direct-writer.mjs`, 'init', ...(path === undefined ? [] : [path])],
      {cwd: await $.session.cwd()});
    if (result.exitCode !== 0) throw new Error(result.stderr.trim());
    const c = {...JSON.parse(result.stdout), active: true, published: false, provider, version, started: now(), capture_contents: captureContents,
      rows: [], batches: [], open: {}, queuedBytes: 0, totalBytes: 0, dropped: 0, chunk: 0, pending: Promise.resolve()};
    capture = c; session = root; awaitingSession = false;
    contextChanges = [];
    record(scope(), 'session', 'begin', session, {model, provider, version, capture_contents: captureContents, context: reading});
    // Agent-triggered starts happen within a prompt. Preserve its description,
    // but never pretend its full duration was recorded.
    for (const [id, prompt] of prompts) if (prompt.session === session)
      record(scope(prompt.agent_id), 'prompt', 'begin', id, {...prompt.data, started_before_capture: true});
    for (const [id, agent] of agents) if (agent.session === session)
      record(scope(), 'agent', 'begin', id, {...agent.data, started_before_capture: true});
    await retain($, c);
    if (c.error) throw new Error(c.error);
    c.timer = $.clock.every(1000, () => flush($, c));
    return {...status(), state: 'recording', started: true};
  } catch (error) {return {...status(), state: capture?.active ? 'recording' : 'idle', started: false, error: String(error)};}
  finally {transition = 'idle'; $.ui.invalidate('ui.render');}
};
const save = async ($, reason, keepRecording = false, background = false) => {
  const c = capture;
  if (!c?.active) return {...status(), stopped: false, error: c?.error ?? 'No recording is active.'};
  transition = 'stopping';
  record(scope(), 'session', 'end', session, {reason, dropped: c.dropped});
  if (keepRecording) {
    // /clear, /resume and /branch continue the same file. Native SessionStart
    // supplies the next identity, even when resuming the same session id.
    awaitingSession = true;
    c.open = {};
    await flush($, c);
    transition = 'idle';
    return {...status(), stopped: false};
  }
  c.active = false; c.timer?.cancel();
  try {
    await flush($, c);
    if (c.error) throw new Error(c.error);
    const result = await $.process.run(['node', `${$.plugin.root}/runtime/direct-writer.mjs`, background ? 'finalize' : 'finish', c.directory]);
    if (result.exitCode !== 0) throw new Error(result.stderr.trim());
    const summary = JSON.parse(result.stdout);
    c.published = !background;
    c.driveLink = summary.driveLink;
    c.driveWarning = summary.driveWarning;
    await checkpoint($);
    return {...status(), state: 'idle', stopped: true, saving: background, summary,
      ...(summary.incompleteOperations ? {warning: `Recording includes ${summary.incompleteOperations} incomplete operations. See the trace for details.`} : {})};
  } catch (error) {fail($, c, error); return {...status(), state: 'error', stopped: true, published: false, error: c.error};}
  finally {transition = 'idle'; await checkpoint($); $.ui.invalidate('ui.render');}
};
const control = ($, action, path, reason = 'manual', keepRecording = false, background = false) => {
  if (legacy) return Promise.resolve({state: 'unavailable', recording: false, published: false, error: 'Tracing is managed by the OpenTelemetry launcher.'});
  if (action === 'status') return Promise.resolve(status());
  // A stop waits for a pending start, and a new start waits for publication.
  const result = controls.then(() => action === 'start' ? startRecording($, path) : save($, reason, keepRecording, background));
  controls = result.catch(() => {});
  return result;
};
const readDriveStartupHint = async ($) => {
  const flag = String(await $.env.get('AGENTPROF_DRIVE_HINT') ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') return undefined;
  const explicit = String(await $.env.get('AGENTPROF_DRIVE_CONFIG') ?? '').trim();
  const xdg = String(await $.env.get('XDG_CONFIG_HOME') ?? '').trim();
  const home = String(await $.env.get('HOME') ?? '').trim();
  const configPath = explicit || (xdg ? `${xdg}/agentprof/drive.json` : home ? `${home}/.config/agentprof/drive.json` : '');
  if (!configPath) return undefined;
  try {
    const parsed = JSON.parse(await $.fs.read(configPath));
    if (parsed && typeof parsed === 'object') {
      if (parsed.dismissed === true || parsed.refreshToken || (parsed.webClientId && parsed.apiKey)) return undefined;
    }
  } catch {
    // Missing or unreadable config means Google Drive is not configured yet.
  }
  return 'Agent Profiler: Connect Google Drive for shareable UI deep links & optional auto-upload — ask Claude to "set up Google Drive for Agent Profiler" (or run /tracing drive dismiss to hide).';
};
const command = async ($, args) => {
  const match = /^(\S+)?(?:\s+([\s\S]*))?$/.exec(args.trim()), action = match?.[1] ?? 'status';
  let path = match?.[2];
  if (action === 'drive') {
    const sub = (path ?? 'status').trim();
    if (sub !== 'status' && sub !== 'dismiss') {
      return {text: 'Usage: /tracing drive [status|dismiss]', exitCode: 1};
    }
    const res = await $.process.run(['node', `${$.plugin.root}/runtime/direct-writer.mjs`, `drive-${sub}`]);
    if (res.exitCode !== 0) return {text: res.stderr.trim() || 'Drive command failed.', exitCode: 1};
    const parsed = JSON.parse(res.stdout || '{}');
    return {text: parsed.text ?? 'Done.', exitCode: 0};
  }
  if (action === 'help' || !['start', 'stop', 'status'].includes(action) || (action !== 'start' && path))
    return {text: 'Usage: /tracing start [output.pftrace] | stop | status | drive [status|dismiss]', exitCode: action === 'help' ? 0 : 1};
  if (path && ['"', "'"].includes(path[0])) {
    if (path.at(-1) !== path[0] || path.length < 2) return {text: 'The output path has an unmatched quote.', exitCode: 1};
    path = path.slice(1, -1);
  }
  const result = await control($, action, path);
  const driveLine = driveSuffix(result.summary ?? result);
  return {text: result.error ? `${result.error}${result.path ? `\nTrace: ${result.path}` : ''}` : result.started ? `Recording started: ${result.path}` :
    result.stopped ? `Saved trace: ${result.path}${driveLine}` : statusText(result), exitCode: result.error ? 1 : 0};
};

export function register(on, options) {
  on('session.start', async ($, e, next) => {
    legacy = Boolean(await $.env.get('AGENTPROF_CAPTURE_ENDPOINT'));
    if (legacy) return next(e);
    captureContents = options.capture_contents !== false && !['0', 'false'].includes(String(await $.env.get('AGENTPROF_CAPTURE_CONTENTS')).toLowerCase());
    // Same parse as toolOutputLimit in pi-tracing/annotations.ts.
    const outputSetting = String(await $.env.get('AGENTPROF_TOOL_OUTPUT_CHARS') ?? '').trim();
    toolOutputChars = /^\d+$/.test(outputSetting) ? Math.min(Number(outputSetting), 65536) : 0;
    session = await $.session.id();
    const {value} = await $.state.get({plugin: 'agentprof', key: 'recorder'});
    const held = value ? JSON.parse(JSON.stringify(value)) : undefined;
    const restored = held?.session === session;
    if (restored && held.capture?.capture_contents === false) captureContents = false;
    if (restored) {
      segment = held.segment; awaitingSession = held.awaitingSession; traceTurnId = held.traceTurnId ?? null;
      for (const [id, prompt] of held.prompts ?? []) prompts.set(id, captureContents ? prompt :
        {...prompt, data: {...prompt.data, prompt: undefined, content_omitted: true}});
      for (const [id, agent] of held.agents ?? []) agents.set(id, captureContents ? agent :
        {...agent, data: {...agent.data, prompt: undefined, content_omitted: true}});
      contextChanges = held.contextChanges ?? [];
      if (held.capture) {
        capture = {...held.capture, capture_contents: captureContents, pending: Promise.resolve()};
        // A worker reload cannot resume its old middleware callbacks. Keep the
        // observations, but bound those operations and mark their ends unknown.
        for (const op of Object.values(capture.open))
          record({...op, capture}, op.event, 'end', op.id, {incomplete: true});
        await flush($, capture);
        if (capture.active && !capture.error) capture.timer = $.clock.every(1000, () => flush($, capture));
      }
    }
    await $.command.register({name: 'tracing', description: 'Start, stop or inspect an Agent Profiler recording',
      argumentHint: 'start [output.pftrace] | stop | status | drive [status|dismiss]', immediate: true});
    const startTool = await $.tool.register({name: 'tracing_start',
      description: 'Start an Agent Profiler recording of this Claude session and its subagents. Await this before the work to measure. Optionally choose an unused .pftrace output_path, absolute or relative to the project directory. Returns the absolute path and capture_id. Call tracing_stop after the work to save it.',
      inputSchema: {type: 'object', properties: {output_path: {type: 'string', description: 'An unused .pftrace file path. Omit for a unique file under agentprof-traces/.'}}, additionalProperties: false}});
    controlTools.set(startTool.tool, 'start');
    const stopTool = await $.tool.register({name: 'tracing_stop',
      description: 'Stop and save the active Agent Profiler recording. Returns the saved .pftrace path, capture_id and published status. In-flight work is marked incomplete; wait for measured work to finish before stopping.',
      inputSchema: {type: 'object', properties: {}, additionalProperties: false}});
    controlTools.set(stopTool.tool, 'stop');
    const statusTool = await $.tool.register({name: 'tracing_status',
      description: 'Read Agent Profiler recording state, current or last trace path, capture_id and whether the trace has been saved.',
      inputSchema: {type: 'object', properties: {}, additionalProperties: false}});
    controlTools.set(statusTool.tool, 'status');
    const file = await $.env.get('AGENTPROF_TRACE_FILE');
    const autoSetting = String(await $.env.get('AGENTPROF_AUTO_TRACE') ?? '').toLowerCase();
    const autoTrace = autoSetting === '1' || autoSetting === 'true';
    if (!restored && (file || autoTrace || (options.auto_start && autoSetting !== '0' && autoSetting !== 'false'))) {
      const result = await control($, 'start', file || (autoTrace ? await tracedDefaultPath($, true) : undefined));
      await $.ui.log(result.started ? `Recording to ${result.path}` : statusText(result));
    }
    if (!restored && !legacy) {
      const hint = await readDriveStartupHint($);
      if (hint) await $.ui.log(hint);
    }
    await checkpoint($);
    initialized = true;
    return next(e);
  });
  on('command.run', {command: 'tracing'}, ($, e) => command($, e.args));
  on('ui.render', {component: 'AbovePrompt'}, async ($, e, next) => {
    if (legacy || options.show_controls === false || e.props.hasSurvey) return next(e);
    const {Box, Text, Button} = $.ui.resolve(e), current = status();
    const children = [Text({bold: true, children: ['Agent Profiler']}),
      Text({children: [current.recording ? '● Recording' : current.error ? 'Recording failed' : transition !== 'idle' ? transition : 'Idle']})];
    if (transition === 'idle') children.push(Button({key: 'toggle-tracing',
      label: current.recording ? 'Stop recording' : 'Start recording', hotkey: 'r',
      onPress: async () => {
        const result = await command($, capture?.active ? 'stop' : 'start');
        await $.ui.log(result.text);
      }}));
    const other = await next(e);
    return Box({flexDirection: 'column', children: [
      Box({flexDirection: 'row', columnGap: 1, children}),
      Text({dimColor: true, wrap: 'truncate-middle', children: [current.error ? statusText(current) :
        current.path ?? 'Ctrl+X then Tab, R to record · /tracing start [path]']}),
      ...(other ? [other] : []),
    ]});
  });
  on('classic.SessionStart', async ($, e, next) => {
    // Native startup may precede session.start. Do not overwrite a reload's
    // checkpoint, or mistake a fresh idle checkpoint for restored recording.
    if (!initialized) return next(e);
    if (e.session_id !== session || awaitingSession) {
      session = e.session_id; segment++; awaitingSession = false; prompts.clear(); agents.clear(); toolScopes.clear();
      contextChanges = [];
      if (capture?.active) {
        try {record(scope(), 'session', 'begin', session, {model: e.model, provider: capture.provider,
          version: capture.version, context: await readContext($)});}
        catch (error) {fail($, capture, error);}
      }
    }
    if (capture?.active && !capture.error) await retain($);
    return next(e);
  });
  on('turn.start', async ($, e, next) => {
    // /trace <prompt>: start before this prompt is recorded so the whole turn
    // is captured, and stop when it completes (see turn.complete). The model
    // still receives the typed text including the /trace marker; the stored
    // prompt omits it. Already recording: leave that capture untouched.
    let promptText = e.text;
    if (!e.agentId && typeof e.text === 'string') {
      const traced = /^\/trace\s+([\s\S]+)$/.exec(e.text.trim());
      if (traced) {
        promptText = traced[1];
        if (legacy) await $.ui.log('Agent Profiler: /trace is unavailable while the OpenTelemetry launcher manages tracing.');
        else if (capture?.active) await $.ui.log('Agent Profiler: already recording; this turn joins that recording. Stop it first to trace one turn with /trace.');
        else {
          const result = await control($, 'start');
          if (result.started) traceTurnId = e.turnId;
          else await $.ui.log(`Agent Profiler: tracing did not start: ${result.error ?? 'unknown error'}`);
        }
      } else if (e.text.trim() === '/trace') await $.ui.log('Agent Profiler: usage: /trace <prompt>');
    }
    const data = {prompt: captureContents ? text(promptText) : undefined, prompt_length: promptText.length,
      ...(!captureContents ? {content_omitted: true} : {})};
    prompts.set(e.turnId, {session, data, agent_id: e.agentId});
    if (!e.agentId) observe(scope(), {id: `turn:${e.turnId}`, category: 'prompts', chars: promptText.length,
      tokens: Math.ceil(promptText.length / 4), label: 'User prompt', source_kind: 'prompt'});
    record(scope(e.agentId), 'prompt', 'begin', e.turnId, data);
    await retain($);
    return next(e);
  });
  on('turn.complete', async ($, e, next) => {
    const s = scope(e.agentId), endedAt = now();
    // Close and checkpoint the prompt together with its already-observed item
    // deltas BEFORE waiting on the host's usage summary. A reload while that
    // read is in flight must not leave an open prompt or move these deltas to
    // the next turn.
    if (!e.agentId && s.capture?.active)
      record(s, 'context', 'sample', e.turnId, {context: measuredContext({})}, endedAt);
    record(s, 'prompt', 'end', e.turnId, {aborted: e.isAborted}, endedAt);
    prompts.delete(e.turnId);
    if (e.agentId) agents.delete(e.agentId);
    await retain($);
    if (!e.agentId && s.capture?.active) try {
      record(s, 'context', 'summary', e.turnId, {context: await readContext($)});
      // The timer/next turn persists this optional summary; the prompt and
      // item deltas are already durable, so no extra checkpoint is required.
    } catch {}
    if (!e.agentId && traceTurnId === e.turnId) {
      traceTurnId = null;
      const result = await control($, 'stop', undefined, 'trace');
      await $.ui.log(result.stopped ? `Saved trace: ${result.path}${driveSuffix(result.summary ?? result)}` :
        `Agent Profiler: the /trace recording did not save: ${result.error ?? 'unknown error'}`);
    }
    return next(e);
  });
  on('turn.step', async function* ($, e, next) {
    const s = scope(e.agentId), c = s.capture;
    if (!c?.active || c.error) return yield* next(e);
    const id = `${e.turnId}:${e.index}`;
    const corrId = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 200 ? value.trim() : undefined;
    let firstContent, firstText, complete = false, responseChars = 0;
    let responseId = corrId(e.responseId ?? e.response_id);
    let requestId = corrId(e.requestId ?? e.request_id);
    let traceId = corrId(e.traceId ?? e.trace_id);
    const start = performance.now();
    record(s, 'response', 'begin', id, {
      turn_id: e.turnId, model: e.model, effort: e.effort,
      ...(requestId ? {request_id: requestId} : {}),
      ...(responseId ? {response_id: responseId} : {}),
      ...(traceId ? {trace_id: traceId} : {}),
    });
    const stream = next(e);
    // Start the real request before the checkpoint RPC, but do not expose its
    // first chunk until the BEGIN is durable for reload/recovery.
    const first = stream.next().then(value => ({value}), error => ({error}));
    await retain($, c);
    try {
      let initial = true;
      while (true) {
        const result = initial ? await first : {value: await stream.next()};
        initial = false;
        if ('error' in result) throw result.error;
        const item = result.value;
        if (item.done) {
          complete = true;
          const finStart = performance.now(), finTs = now();
          responseId ??= corrId(item.value?.responseId ?? item.value?.response_id ?? item.value?.message?.id ?? item.value?.id);
          requestId ??= corrId(item.value?.requestId ?? item.value?.request_id);
          traceId ??= corrId(item.value?.traceId ?? item.value?.trace_id);
          if (!e.agentId && responseChars) observe(s, {id: `response:${id}`, category: 'assistant',
            chars: responseChars, tokens: Math.ceil(responseChars / 4), label: 'Assistant history', source_kind: 'response'});
          record(s, 'response', 'end', id, {usage: usage(item.value?.usage),
            stop_reason: item.value?.stopReason, first_content_ms: firstContent, first_text_ms: firstText,
            ...(responseId ? {response_id: responseId} : {}),
            ...(requestId ? {request_id: requestId} : {}),
            ...(traceId ? {trace_id: traceId} : {})});
          recordThreadWork(s, 'response-finalize', finTs, finStart, {turn_id: e.turnId});
          // The session API describes the main conversation, never a child's window.
          await retain($, c);
          return item.value;
        }
        responseId ??= corrId(item.value?.responseId ?? item.value?.response_id ?? item.value?.message?.id);
        requestId ??= corrId(item.value?.requestId ?? item.value?.request_id);
        traceId ??= corrId(item.value?.traceId ?? item.value?.trace_id);
        const kind = item.value.kind;
        if (['text', 'thinking', 'tool', 'input'].includes(kind)) firstContent ??= performance.now() - start;
        if (kind === 'text') firstText ??= performance.now() - start;
        if (kind === 'text' && !e.agentId && typeof item.value.text === 'string') responseChars += item.value.text.length;
        yield item.value;
      }
    } finally {
      if (!complete) {
        record(s, 'response', 'end', id, {incomplete: true, first_content_ms: firstContent, first_text_ms: firstText,
          ...(responseId ? {response_id: responseId} : {}),
          ...(requestId ? {request_id: requestId} : {}),
          ...(traceId ? {trace_id: traceId} : {})});
        await retain($, c);
        await stream.return?.();
      }
    }
  });
  // The start of a tool result, for content-capture recordings only. Same cut
  // as toolOutputAnnotations in pi-tracing/annotations.ts.
  const boundedOutput = value => {
    try {
      const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
      if (text.length <= toolOutputChars) return {output: text};
      let size = toolOutputChars;
      if (/[\uD800-\uDBFF]/.test(text[size - 1])) size--;
      return {output: text.slice(0, size), output_truncated: true};
    } catch {return {};}
  };
  on('tool.call', async ($, e, next) => {
    const action = controlTools.get(e.tool);
    if (action) {
      const result = await control($, action, e.output_path, 'tool');
      // Registered tools use Claude's MCP output shape: text or content blocks.
      return {result: JSON.stringify(result), ...(result.error ? {isError: true} : {})};
    }
    const {tool, tool_use_id: id, agentId} = e, s = scope(agentId);
    const prepStart = performance.now(), prepTs = now();
    const args = captureContents ? Object.fromEntries(Object.entries(e).filter(([key]) =>
      !['tool', 'tool_use_id', 'agentId'].includes(key))) : undefined;
    if (captureContents && !agentId && s.capture?.active) try {
      const chars = JSON.stringify(args).length;
      observe(s, {id: `call:${id}`, category: 'assistant', chars, tokens: Math.ceil(chars / 4),
        source_id: id, source_kind: 'tool', label: 'Tool arguments'});
    } catch { /* Unserializable tool inputs must not change tool execution. */ }
    const key = `${agentId ?? ''}:${id}`;
    toolScopes.set(key, s);
    recordThreadWork(s, `tool-prepare:${tool}`, prepTs, prepStart, {tool, call_id: id});
    if (record(s, 'tool', 'begin', id, {tool, ...(captureContents ? {arguments: args} : {content_omitted: true})}))
      await retain($, s.capture);
    let completed = false;
    try {
      // Measure the execution here, in the wrapper that brackets every
      // tool call. The classic PostToolUse hook that reports host
      // duration may not be delivered when another plugin runs first and
      // forwards the event before this plugin's classic handlers run;
      // without this fallback, every tool interval falls back to
      // dispatch-only with unknown duration.
      const startedAt = performance.now();
      const result = await next(e); completed = true;
      const durationMs = performance.now() - startedAt;
      const ingestStart = performance.now(), ingestTs = now();
      if (captureContents && !agentId && s.capture?.active) try {
        const output = result.result;
        const chars = typeof output === 'string' ? output.length : JSON.stringify(output ?? '').length;
        observe(s, {id: `result:${id}`, category: 'results', chars, tokens: Math.ceil(chars / 4),
          source_id: id, source_kind: 'tool', label: 'Tool result'});
      } catch { /* Results are never modified by profiling. */ }
      recordThreadWork(s, `tool-ingest:${tool}`, ingestTs, ingestStart, {tool, call_id: id});
      if (record(s, 'tool', 'end', id, {is_error: result.isError === true || Boolean(result.deny), denied: Boolean(result.deny), duration_ms: durationMs,
        ...(captureContents && toolOutputChars > 0 ? boundedOutput(result.result) : {})}))
        await retain($, s.capture);
      return result;
    } finally {
      if (!completed && record(s, 'tool', 'end', id, {incomplete: true})) await retain($, s.capture);
      toolScopes.delete(key);
    }
  });
  const execution = (e, failed) => {
    if (!controlTools.has(e.tool_name)) record(toolScopes.get(`${e.agent_id ?? ''}:${e.tool_use_id}`), 'execution', 'end', e.tool_use_id,
      {tool: e.tool_name, duration_ms: e.duration_ms, is_error: failed, interrupted: e.is_interrupt});
  };
  on('classic.PostToolUse', async ($, e, next) => {execution(e, false); return next(e);});
  on('classic.PostToolUseFailure', async ($, e, next) => {execution(e, true); return next(e);});
  on('agent.spawn', async ($, e, next) => {
    const at = now(), s = scope();
    const result = await next(e);
    if (result.agentId && s.session === session && s.segment === segment) {
      const data = {agent_id: result.agentId,
      parent_agent_id: e.parentAgentId, call_id: e.tool_use_id, model: result.model,
      role: e.subagentType, prompt: captureContents ? text(e.prompt) : undefined, prompt_length: e.prompt.length,
      ...(!captureContents ? {content_omitted: true} : {})};
      agents.set(result.agentId, {session, data});
      if (capture !== s.capture && capture?.active)
        record(scope(), 'agent', 'begin', result.agentId, {...data, started_before_capture: true}, capture.started);
      else record(s, 'agent', 'begin', result.agentId, data, at);
      await retain($);
    }
    return result;
  });
  on('session.compact', async ($, e, next) => {
    const id = crypto.randomUUID(), s = scope(e.agentId);
    record(s, 'compaction', 'begin', id, {trigger: e.trigger});
    await retain($, s.capture);
    let completed = false;
    try {
      const result = await next(e); completed = true;
      let compactContext, compactModel;
      if (!e.agentId && !result.skip) {
        try {compactContext = {...await readContext($, true), items_reset: true};}
        catch {compactContext = {items: [], items_reset: true, items_unavailable: true};}
        try {compactModel = await $.session.model();} catch {}
        contextChanges = [];
      }
      record(s, 'compaction', 'end', id, {context: compactContext, model: compactModel, success: !result.skip, skipped: Boolean(result.skip),
        pre_tokens: result.tokensBefore, post_tokens: result.tokensAfter, usage: usage(result.usage)});
      return result;
    } finally {
      if (!completed) record(s, 'compaction', 'end', id, {success: false, incomplete: true});
      await retain($, s.capture);
    }
  });
  on('session.measure', async ($, e, next) => {
    const s = scope();
    if (s.capture?.active) {
      try {
        const totalCost = costUsd(e.cost);
        record(s, 'context', 'sample', session, {
          model: await $.session.model(),
          context: context(e.context),
          ...(totalCost !== undefined ? {session_cost_usd: totalCost} : {}),
        });
      }
      catch (error) {fail($, s.capture, error);}
    }
    // A measurement has no open operation to recover. The next turn
    // checkpoint or one-second batch flush persists it without an RPC here.
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    const continuing = ['clear', 'resume'].includes(e.reason);
    ending = !continuing;
    if (capture?.active || transition !== 'idle') {
      const result = await control($, 'stop', undefined, e.reason, continuing, !continuing);
      if (result.published && !result.error) await $.ui.log(`Saved recording: ${result.path}`);
      else if (result.saving) await $.ui.log(`Saving recording: ${result.path}. If interrupted, recover from ${result.capture_directory}.`);
    }
    return next(e);
  });
}

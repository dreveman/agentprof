// SPDX-License-Identifier: Apache-2.0
import {test, expect} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {INCLUDE_CORE_MODULES_SQL, STDLIB_PACKAGE_ARG} from '../../tools/stdlib-sql.ts';
import {convert, type Capture, type HookEvent} from './convert.ts';
import {parseTranscript} from './transcript.ts';

const ROOT_ID = 'f838dff2-5dce-4e76-bdb4-7ee0aa3a8ddf';
const CHILD_ID = 'c748a7e6-8706-4ad1-82de-758828181e0d';
// 2027-01-01T06:44:00.000Z in nanoseconds
const BASE_NS = BigInt(Date.parse('2027-01-01T06:44:00Z')) * 1_000_000n;
const at = (ms: number) => (BASE_NS + BigInt(ms) * 1_000_000n).toString();

function queryTrace(trace: Uint8Array, sql: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'agy-trace-test-'));
  try {
    writeFileSync(join(dir, 'trace.pftrace'), trace);
    writeFileSync(join(dir, 'query.sql'), `${INCLUDE_CORE_MODULES_SQL}\n${sql}`);
    const proc = spawnSync(
      process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor'),
      ['--add-sql-package', STDLIB_PACKAGE_ARG, join(dir, 'trace.pftrace'), '-q', join(dir, 'query.sql')],
      {encoding: 'utf8'},
    );
    if (proc.status !== 0) throw new Error(proc.stderr || proc.stdout || String(proc.error));
    return proc.stdout.trim().split('\n').at(-1) ?? '';
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function buildFixture(options: {priced?: boolean; captureContents?: boolean} = {}) {
  const capture: Capture = {
    id: 'agy-fixture-1',
    session: ROOT_ID,
    pid: 42424,
    machineId: 77,
    start: at(0),
    end: at(5000),
    clocks: [{realtimeNs: at(0), boottimeNs: '5000000000'}],
    harnessVersion: 'cli-1.6.7',
    model: 'gemini-helium-low',
    provider: 'google',
    sessionLabels: ['coding', 'fast'],
    capture_contents: options.captureContents ?? true,
  };

  const rootTranscript = parseTranscript(
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2027-01-01T06:44:00Z',
        content: '<USER_REQUEST>\nRun a check and delegate a helper.\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:00Z',
        model: 'gemini-helium-low',
        input_tokens: 10000,
        cache_read_tokens: 0,
        output_tokens: 120,
        ...(options.priced ? {cost_usd: 0.004, cost_input_usd: 0.003, cost_output_usd: 0.001} : {}),
        response_id: 'r-root-1',
        tool_calls: [
          {name: 'run_command', args: {CommandLine: 'echo hi'}},
          {name: 'invoke_subagent', args: {TypeName: 'research', Role: 'Helper', Prompt: 'Check docs'}},
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        exit_code: 0,
        created_at: '2027-01-01T06:44:01Z',
        content: 'Created At: 2027-01-01T06:44:01Z\nCompleted At: 2027-01-01T06:44:01Z\nhi\n',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2027-01-01T06:44:01Z',
        content: `Created the following subagent:\n{"conversationId":"${CHILD_ID}","logAbsoluteUri":"file:///brain/${CHILD_ID}/.system_generated/logs/transcript.jsonl"}`,
      }),
      JSON.stringify({
        step_index: 4,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        status: 'DONE',
        created_at: '2027-01-01T06:44:02Z',
        before_tokens: 14000,
        after_tokens: 4000,
        trigger: 'auto',
      }),
      JSON.stringify({
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:04Z',
        model: 'gemini-helium-low',
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 60,
        ...(options.priced ? {cost_usd: 0.002, cost_input_usd: 0.0005, cost_cache_read_usd: 0.0005, cost_output_usd: 0.001} : {}),
        response_id: 'r-root-2',
        content: 'Done.',
      }),
    ].join('\n'),
    ROOT_ID,
    capture.capture_contents,
  );

  const childTranscript = parseTranscript(
    [
      JSON.stringify({
        step_index: 0,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:01Z',
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2027-01-01T06:44:01Z sender=${ROOT_ID} priority=HIGH content=Check docs\n</SYSTEM_MESSAGE>`,
      }),
      JSON.stringify({
        step_index: 1,
        source: 'SYSTEM',
        type: 'ERROR_MESSAGE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:01Z',
        error_code: 429,
        error: 'rate limited',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:02Z',
        model: 'gemini-helium-low',
        input_tokens: 5000,
        cache_read_tokens: 0,
        output_tokens: 40,
        response_id: 'r-child-1',
        content: 'ok',
      }),
    ].join('\n'),
    CHILD_ID,
    capture.capture_contents,
  );
  childTranscript.parent = ROOT_ID;

  const hooks: HookEvent[] = [
    {at: at(10), event: 'SessionStart', conversationId: ROOT_ID, rootConversationId: ROOT_ID, modelName: 'gemini-helium-low'},
    {at: at(50), event: 'PreInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: 1, modelName: 'gemini-helium-low'},
    // Parallel tool calls: run_command [1050..1200], invoke_subagent [1060..1150]
    {at: at(1050), event: 'PreToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: 2, toolCall: {id: 'call-cmd', name: 'run_command', args: {CommandLine: 'echo hi'}}},
    {at: at(1060), event: 'PreToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: 3, toolCall: {id: 'call-sub', name: 'invoke_subagent', args: {TypeName: 'research', Role: 'Helper', Prompt: 'Check docs'}}},
    {at: at(1150), event: 'PostToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: 3, toolCall: {id: 'call-sub', name: 'invoke_subagent', args: {TypeName: 'research', Role: 'Helper'}}, subagentLink: {conversationId: CHILD_ID}},
    {at: at(1200), event: 'PostToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: 2, toolCall: {id: 'call-cmd', name: 'run_command'}, resultChars: 3},
    {at: at(1220), event: 'PostInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: 1},
    // Child hooks
    {at: at(1250), event: 'SessionStart', conversationId: CHILD_ID, rootConversationId: ROOT_ID, modelName: 'gemini-helium-low'},
    {at: at(1300), event: 'PreInvocation', conversationId: CHILD_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: 0, modelName: 'gemini-helium-low'},
    {at: at(2500), event: 'PostInvocation', conversationId: CHILD_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: 0},
    {at: at(2520), event: 'Stop', conversationId: CHILD_ID, rootConversationId: ROOT_ID, terminationReason: 'NO_TOOL_CALL', fullyIdle: true},
    // Root final invocation
    {at: at(3000), event: 'PreInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 1, initialNumSteps: 4, modelName: 'gemini-helium-low'},
    {at: at(3800), event: 'PostInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 1, initialNumSteps: 4},
    {at: at(3820), event: 'Stop', conversationId: ROOT_ID, rootConversationId: ROOT_ID, terminationReason: 'NO_TOOL_CALL', fullyIdle: true},
  ];

  return {capture, transcripts: [rootTranscript, childTranscript], hooks};
}

test('Antigravity trace imports cleanly into Trace Processor with prompt_tokens, context cache, subagents, compaction, and labels', () => {
  const f = buildFixture();
  const converted = convert(f.capture, f.transcripts, f.hooks);
  expect(converted.summary).toMatchObject({
    sessions: 2,
    responses: 3,
    tools: 2,
    inputTokens: 17000,
    promptTokens: 25000,
    outputTokens: 220,
    unavailableChildren: 0,
  });

  const result = queryTrace(
    converted.trace,
    `SELECT
      (SELECT count FROM dev_agentprof_detected) = 2,
      (SELECT COUNT(*) FROM stats WHERE severity = 'error' AND value > 0) = 0,
      (SELECT COUNT(*) FROM dev_agentprof_capture_runs WHERE harness = 'antigravity') = 2,
      (SELECT COUNT(*) FROM dev_agentprof_messages WHERE prompt_tokens = 10000 AND prompt_tokens_basis = 'recorded') = 2,
      (SELECT COUNT(*) FROM dev_agentprof_messages WHERE prompt_tokens = 5000 AND prompt_tokens_basis = 'recorded') = 1,
      (SELECT COUNT(*) FROM dev_agentprof_messages WHERE cost_usd IS NOT NULL) = 0,
      (SELECT COUNT(*) FROM dev_agentprof_context_observations WHERE linked_response_id IS NOT NULL) = 3,
      (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 3,
      (SELECT COUNT(*) FROM dev_agentprof_compactions WHERE trigger = 'auto' AND skipped = 0 AND success = 1 AND before_tokens = 14000 AND after_tokens = 4000) = 1,
      (SELECT COUNT(*) FROM dev_agentprof_tool_calls) = 2,
      (SELECT COUNT(*) FROM dev_agentprof_capture_hierarchy AS h
         JOIN dev_agentprof_captures AS c ON c.capture_id = h.capture_id
         JOIN dev_agentprof_captures AS p ON p.capture_id = h.parent_capture_id
         WHERE p.session_id = '${ROOT_ID}' AND c.session_id = '${CHILD_ID}' AND h.is_subagent = 1) = 1,
      (SELECT COUNT(*) FROM slice WHERE name = 'profile (1)' AND EXTRACT_ARG(arg_set_id, 'debug.session_labels[0]') = 'coding') = 1,
      (SELECT COUNT(*) FROM process WHERE pid = 42424 AND name = 'agy') = 1,
      (SELECT COUNT(*) FROM counter_track WHERE name = 'Cost (USD)') = 0;`,
  );
  expect(result).toBe('1,1,1,1,1,1,1,1,1,1,1,1,1,1');

  // Verify exact ms-level hook timing:
  // root resp 1: [50..1050] = 1000ms, root resp 2: [3000..3800] = 800ms, child resp 1: [1300..2500] = 1200ms -> 3000ms total
  // tools: run_command [1050..1200] = 150ms, invoke_subagent [1060..1150] = 90ms -> 240ms total
  const durations = queryTrace(
    converted.trace,
    `SELECT
      (SELECT SUM(dur) FROM dev_agentprof_messages) = 3000000000,
      (SELECT SUM(dur) FROM dev_agentprof_tool_calls) = 240000000;`,
  );
  expect(durations).toBe('1,1');
});

test('priced Antigravity responses emit cost_usd annotations and Cost (USD) counter', () => {
  const f = buildFixture({priced: true});
  const converted = convert(f.capture, f.transcripts, f.hooks);
  const result = queryTrace(
    converted.trace,
    `SELECT
      (SELECT COUNT(*) FROM dev_agentprof_messages WHERE cost_usd IS NOT NULL) = 2,
      ABS((SELECT SUM(cost_usd) FROM dev_agentprof_messages) - 0.006) < 1e-9,
      (SELECT COUNT(*) FROM counter_track WHERE name = 'Cost (USD)') = 1;`,
  );
  expect(result).toBe('1,1,1');
});

test('metadata-only capture omits prompt text, tool arguments, and tool outputs', () => {
  const f = buildFixture({captureContents: false});
  const converted = convert(f.capture, f.transcripts, f.hooks);
  const result = queryTrace(
    converted.trace,
    `SELECT
      (SELECT COUNT(*) FROM args WHERE string_value LIKE '%echo hi%' OR string_value LIKE '%Run a check%') = 0,
      (SELECT COUNT(*) FROM dev_agentprof_tool_calls) = 2;`,
  );
  expect(result).toBe('1,1');
});

test('pre-recording transcript replies, prompts, tokens, and stale models are excluded from mid-session captures', () => {
  const transcript = parseTranscript(
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2027-01-01T06:43:50Z',
        content: '<USER_REQUEST>\nSECRET_PROMPT_BEFORE_START\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2027-01-01T06:43:55Z',
        model: 'old-pre-capture-model',
        input_tokens: 99999,
        output_tokens: 555,
        cost_usd: 9.99,
        content: 'SECRET_BEFORE_START',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2027-01-01T06:44:02Z',
        content: '<USER_REQUEST>\nCaptured prompt\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2027-01-01T06:44:03Z',
        model: 'gemini-helium-low',
        input_tokens: 1200,
        cache_read_tokens: 800,
        output_tokens: 40,
        content: 'Captured reply',
      }),
    ].join('\n'),
    ROOT_ID,
    true,
    {replyLimit: 4096},
  );

  // Recording starts at 06:44:00Z (at(0)), AFTER step 1 finished at 06:43:55Z.
  const capture: Capture = {
    id: 'agy-mid-session',
    session: ROOT_ID,
    pid: 42424,
    machineId: 77,
    start: at(0),
    end: at(5000),
    clocks: [{realtimeNs: at(0), boottimeNs: '5000000000'}],
    capture_contents: true,
  };
  const converted = convert(capture, [transcript], []);
  expect(converted.summary).toMatchObject({responses: 1, inputTokens: 1200, promptTokens: 2000, outputTokens: 40});
  const result = queryTrace(
    converted.trace,
    `SELECT
      (SELECT COUNT(*) FROM args WHERE string_value LIKE '%SECRET_BEFORE_START%' OR string_value LIKE '%SECRET_PROMPT_BEFORE_START%') = 0,
      (SELECT COUNT(*) FROM dev_agentprof_messages) = 1,
      (SELECT COUNT(*) FROM dev_agentprof_messages WHERE cost_usd IS NOT NULL) = 0,
      (SELECT COUNT(*) FROM dev_agentprof_capture_runs WHERE model = 'gemini-helium-low') = 1;`,
  );
  expect(result).toBe('1,1,1,1');
});

test('large multi-turn transcript conversion scales linearly without quadratic stalls', () => {
  const lines: string[] = [];
  const hooks: HookEvent[] = [];
  const turns = 150;
  let stepIndex = 0;
  for (let t = 0; t < turns; t++) {
    const baseMs = t * 1000;
    const iso = new Date(Date.parse('2027-01-01T06:44:00Z') + baseMs).toISOString();
    lines.push(JSON.stringify({step_index: stepIndex++, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso, content: `<USER_REQUEST>\nTurn ${t}\n</USER_REQUEST>`}));
    const initSteps = stepIndex;
    lines.push(JSON.stringify({step_index: stepIndex++, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso, model: 'gemini-helium-low', input_tokens: 100, cache_read_tokens: 50, output_tokens: 10, tool_calls: [{name: 'read_file', args: {Path: `f${t}.ts`}}]}));
    const toolStep = stepIndex++;
    lines.push(JSON.stringify({step_index: toolStep, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: iso, content: 'ok'}));
    hooks.push(
      {at: at(baseMs + 10), event: 'PreInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: initSteps},
      {at: at(baseMs + 200), event: 'PreToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: toolStep, toolCall: {id: `c-${t}`, name: 'read_file'}},
      {at: at(baseMs + 250), event: 'PostToolUse', conversationId: ROOT_ID, rootConversationId: ROOT_ID, stepIdx: toolStep, toolCall: {id: `c-${t}`, name: 'read_file'}},
      {at: at(baseMs + 260), event: 'PostInvocation', conversationId: ROOT_ID, rootConversationId: ROOT_ID, invocationNum: 0, initialNumSteps: initSteps},
      {at: at(baseMs + 270), event: 'Stop', conversationId: ROOT_ID, rootConversationId: ROOT_ID, terminationReason: 'NO_TOOL_CALL', fullyIdle: true},
    );
  }
  const transcript = parseTranscript(lines.join('\n'), ROOT_ID, true);
  const capture: Capture = {
    id: 'agy-scale',
    session: ROOT_ID,
    pid: 42424,
    machineId: 77,
    start: at(0),
    end: at(turns * 1000 + 500),
    clocks: [{realtimeNs: at(0), boottimeNs: '5000000000'}],
  };
  const t0 = performance.now();
  const converted = convert(capture, [transcript], hooks);
  const elapsedMs = performance.now() - t0;
  expect(converted.summary).toMatchObject({responses: turns, tools: turns});
  expect(elapsedMs).toBeLessThan(1500);
});

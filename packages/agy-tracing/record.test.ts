// SPDX-License-Identifier: Apache-2.0
import {test, expect} from 'bun:test';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {INCLUDE_CORE_MODULES_SQL, STDLIB_PACKAGE_ARG} from '../../tools/stdlib-sql.ts';
import {clockStampPath, journalPath, resolveSafeChildTranscript, statePath} from './record.ts';

const SCRIPT = resolve('packages/agy-tracing/scripts/agy-tracing.mjs');
const NODE = process.env.AGENTPROF_NODE ?? 'node';

function runNode(args: string[], input?: string, env?: NodeJS.ProcessEnv) {
  const proc = spawnSync(NODE, [SCRIPT, ...args], {
    input,
    encoding: 'utf8',
    env: {...process.env, AGENTPROF_SYSTEM_TRACE: '0', ...env},
    timeout: 20_000,
  });
  expect(proc.status, proc.stderr || proc.stdout).toBe(0);
  return proc.stdout.trim();
}

function queryTrace(tracePath: string, sql: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rec-sql-'));
  try {
    writeFileSync(join(dir, 'query.sql'), `${INCLUDE_CORE_MODULES_SQL}\n${sql}`);
    const proc = spawnSync(
      process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor'),
      ['--add-sql-package', STDLIB_PACKAGE_ARG, tracePath, '-q', join(dir, 'query.sql')],
      {encoding: 'utf8'},
    );
    if (proc.status !== 0) throw new Error(proc.stderr || proc.stdout || String(proc.error));
    return proc.stdout.trim().split('\n').at(-1) ?? '';
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test('packaged agy-tracing.mjs handles typed controls, hooks, transcript join, and Drive dismiss', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-record-test-'));
  try {
    const data = join(root, 'plugin-data');
    const cwd = join(root, 'workspace');
    const convId = '11111111-1111-4111-8111-111111111111';
    const transcriptDir = join(root, 'brain', convId, '.system_generated', 'logs');
    const transcriptPath = join(transcriptDir, 'transcript_full.jsonl');
    mkdirSync(data, {recursive: true});
    mkdirSync(cwd, {recursive: true});
    mkdirSync(transcriptDir, {recursive: true});

    const env = {
      HOME: join(root, 'home'),
      XDG_CONFIG_HOME: join(root, 'xdg-config'),
      AGENTPROF_AGY_DATA_DIR: data,
      AGENTPROF_DRIVE_HINT: '0',
      ANTIGRAVITY_LS_VERSION: 'cli-1.6.7',
    };
    mkdirSync(env.HOME, {recursive: true});

    // 1. SessionStart
    const startResp = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'SessionStart',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      modelName: 'gemini-helium-low',
      transcriptPath,
    }), env));
    expect(startResp).toEqual({});

    // 2. Typed control: tracing start traces/custom.pftrace
    const ctrlStart = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: 'tracing start traces/custom.pftrace',
      modelName: 'gemini-helium-low',
      transcriptPath,
    }), env));
    expect(ctrlStart.terminationBehavior).toBe('terminate');
    expect(ctrlStart.injectSteps[0].systemMessage.metadata.user_markdown).toContain('recording');

    // Duplicate wakeup with same initialNumSteps must NOT re-trigger control prompt!
    const dupWake = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: 'tracing start traces/custom.pftrace',
      modelName: 'gemini-helium-low',
      transcriptPath,
    }), env));
    expect(dupWake).toEqual({});

    // 3. Normal turn hooks + transcript steps
    const nowIso = new Date().toISOString();
    writeFileSync(transcriptPath, [
      JSON.stringify({step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: nowIso, content: '<USER_REQUEST>\nSay hello\n</USER_REQUEST>'}),
      JSON.stringify({step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: nowIso, model: 'gemini-helium-low', input_tokens: 1000, cache_read_tokens: 500, output_tokens: 25, response_id: 'r-1', tool_calls: [{name: 'run_command', args: {CommandLine: 'echo ok'}}]}),
      JSON.stringify({step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', exit_code: 0, created_at: nowIso, content: 'ok'}),
    ].join('\n') + '\n');

    runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      invocationNum: 0,
      initialNumSteps: 3,
      lastUserInput: 'Say hello',
      modelName: 'gemini-helium-low',
      transcriptPath,
    }), env);
    runNode(['hook'], JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: convId,
      rootConversationId: convId,
      stepIdx: 4,
      toolCall: {id: 'call-1', name: 'run_command', args: {CommandLine: 'echo ok'}},
      transcriptPath,
    }), env);
    runNode(['hook'], JSON.stringify({
      hookEventName: 'PostToolUse',
      conversationId: convId,
      rootConversationId: convId,
      stepIdx: 4,
      toolCall: {id: 'call-1', name: 'run_command'},
      error: '',
      result: 'ok',
      transcriptPath,
    }), env);
    runNode(['hook'], JSON.stringify({
      hookEventName: 'PostInvocation',
      conversationId: convId,
      rootConversationId: convId,
      invocationNum: 0,
      initialNumSteps: 3,
      transcriptPath,
    }), env);
    runNode(['hook'], JSON.stringify({
      hookEventName: 'Stop',
      conversationId: convId,
      rootConversationId: convId,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      transcriptPath,
    }), env);

    // 4. Typed control: tracing stop
    const ctrlStop = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 6,
      lastUserInput: 'tracing stop',
      transcriptPath,
    }), env));
    expect(ctrlStop.terminationBehavior).toBe('terminate');
    expect(ctrlStop.injectSteps[0].systemMessage.metadata.user_markdown).toContain('saved');

    const tracePath = join(cwd, 'traces', 'custom.pftrace');
    expect(existsSync(tracePath)).toBe(true);
    expect(queryTrace(tracePath, `SELECT
      (SELECT COUNT(*) FROM dev_agentprof_capture_runs WHERE harness = 'antigravity') = 1,
      (SELECT SUM(prompt_tokens) FROM dev_agentprof_messages) = 1500,
      (SELECT COUNT(*) FROM dev_agentprof_tool_calls WHERE name = 'run_command') = 1;`)).toBe('1,1,1');

    // 5. Typed control: tracing drive dismiss
    const ctrlDrive = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 7,
      lastUserInput: 'tracing drive dismiss',
      transcriptPath,
    }), env));
    expect(ctrlDrive.terminationBehavior).toBe('terminate');
    expect(ctrlDrive.injectSteps[0].systemMessage.metadata.user_markdown).toContain('hidden');

    // 6. Offline convert CLI
    const offlineOut = join(cwd, 'offline.pftrace');
    const offlineRes = JSON.parse(runNode(['convert', transcriptPath, offlineOut, '--session', convId], undefined, env));
    expect(offlineRes.summary.responses).toBe(1);
    expect(existsSync(offlineOut)).toBe(true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('packaged agy-tracing.mjs MCP server handles server/discover (-32601), initialize, tools/list, and _meta session routing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-mcp-test-'));
  const data = join(root, 'plugin-data');
  const cwd = join(root, 'workspace');
  const convId = '22222222-2222-4222-8222-222222222222';
  mkdirSync(data, {recursive: true});
  mkdirSync(cwd, {recursive: true});

  const env = {
    ...process.env,
    AGENTPROF_SYSTEM_TRACE: '0',
    AGENTPROF_AGY_DATA_DIR: data,
    AGENTPROF_DRIVE_HINT: '0',
    // Simulate inherited outer-shell conversation ID that must NOT override _meta!
    ANTIGRAVITY_CONVERSATION_ID: '99999999-9999-4999-8999-999999999999',
    ANTIGRAVITY_ROOT_CONVERSATION_ID: '99999999-9999-4999-8999-999999999999',
  };

  try {
    // Seed SessionStart for convId
    runNode(['hook'], JSON.stringify({
      hookEventName: 'SessionStart',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
    }), env);

    const server = spawn(NODE, [SCRIPT, 'mcp'], {env, stdio: ['pipe', 'pipe', 'pipe']});
    const lines = createInterface({input: server.stdout});
    const iter = lines[Symbol.asyncIterator]();
    const sendAndRead = async (req: Record<string, unknown>) => {
      server.stdin.write(JSON.stringify(req) + '\n');
      const next = await iter.next();
      return JSON.parse(next.value as string);
    };

    try {
      // Antigravity sends server/discover before initialize; must immediately return -32601.
      const discover = await sendAndRead({jsonrpc: '2.0', id: 1, method: 'server/discover', params: {}});
      expect(discover).toEqual({jsonrpc: '2.0', id: 1, error: {code: -32601, message: 'Method not found'}});

      const init = await sendAndRead({jsonrpc: '2.0', id: 2, method: 'initialize', params: {protocolVersion: '2025-11-25'}});
      expect(init.result.serverInfo.name).toBe('agentprof');

      // Notification must not emit a response
      server.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized', params: {}}) + '\n');

      const listed = await sendAndRead({jsonrpc: '2.0', id: 3, method: 'tools/list', params: {}});
      expect(listed.result.tools.map((t: any) => t.name)).toEqual(['tracing_start', 'tracing_stop', 'tracing_status']);

      const started = await sendAndRead({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          _meta: {'antigravity.google/root_conversation_id': convId, 'antigravity.google/conversation_id': convId},
          name: 'tracing_start',
          arguments: {output_path: 'mcp-trace.pftrace'},
        },
      });
      const startPayload = JSON.parse(started.result.content[0].text);
      expect(startPayload.state).toBe('recording');
      expect(startPayload.session_id).toBe(convId);

      const stopped = await sendAndRead({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          _meta: {'antigravity.google/root_conversation_id': convId},
          name: 'tracing_stop',
          arguments: {},
        },
      });
      const stopPayload = JSON.parse(stopped.result.content[0].text);
      expect(stopPayload.state).toBe('saved');
      expect(existsSync(join(cwd, 'mcp-trace.pftrace'))).toBe(true);
    } finally {
      server.stdin.end();
      server.kill();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('packaged agy-tracing.mjs configure and watcher finalize when owner process exits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-watch-test-'));
  const data = join(root, 'plugin-data');
  const cwd = join(root, 'workspace');
  const convId = '33333333-3333-4333-8333-333333333333';
  mkdirSync(data, {recursive: true});
  mkdirSync(cwd, {recursive: true});
  const env = {...process.env, AGENTPROF_SYSTEM_TRACE: '0', AGENTPROF_AGY_DATA_DIR: data, AGENTPROF_DRIVE_HINT: '0'};

  try {
    expect(runNode(['configure', '--auto-start'], undefined, env)).toContain('--auto-start');
    expect(JSON.parse(readFileSync(join(data, 'config.json'), 'utf8')).auto_start).toBe(true);

    // Spawn a short-lived dummy host process that invokes SessionStart then exits.
    const outPath = join(cwd, 'watched.pftrace');
    const host = spawn(NODE, ['-e', `
      const {spawnSync} = require('node:child_process');
      spawnSync(${JSON.stringify(NODE)}, [${JSON.stringify(SCRIPT)}, 'hook'], {
        input: JSON.stringify({hookEventName: 'SessionStart', conversationId: ${JSON.stringify(convId)}, rootConversationId: ${JSON.stringify(convId)}, cwd: ${JSON.stringify(cwd)}}),
        env: {...process.env, AGENTPROF_AUTO_TRACE: '0'},
      });
      spawnSync(${JSON.stringify(NODE)}, [${JSON.stringify(SCRIPT)}, 'start', ${JSON.stringify(outPath)}, '--session', ${JSON.stringify(convId)}], {env: process.env});
      setTimeout(() => process.exit(0), 200);
    `], {env});
    await new Promise<void>((res, rej) => {
      host.once('error', rej);
      host.once('exit', () => res());
    });

    // Wait up to 8s for detached watcher to finalize on host exit.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !existsSync(outPath)) {
      await new Promise(r => setTimeout(r, 100));
    }
    expect(existsSync(outPath)).toBe(true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('security and reliability regressions: child symlink isolation, resumable finalization, recovery watermark, offline privacy/no-overwrite, control retry, clock throttle, and root transcript warning', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hardening-test-'));
  try {
    const data = join(root, 'plugin-data');
    const cwd = join(root, 'workspace');
    const brain = join(root, 'brain');
    const convId = '44444444-4444-4444-8444-444444444444';
    const siblingId = '55555555-5555-4555-8555-555555555555';
    const evilChildId = '66666666-6666-4666-8666-666666666666';
    mkdirSync(data, {recursive: true});
    mkdirSync(cwd, {recursive: true});
    mkdirSync(join(brain, siblingId, '.system_generated', 'logs'), {recursive: true});
    mkdirSync(join(brain, evilChildId, '.system_generated', 'logs'), {recursive: true});
    const siblingTranscript = join(brain, siblingId, '.system_generated', 'logs', 'transcript_full.jsonl');
    writeFileSync(siblingTranscript, JSON.stringify({step_index: 0, type: 'USER_INPUT', content: 'SIBLING_SECRET'}) + '\n');
    // Symlink evilChild's transcript to sibling's transcript -> MUST be rejected.
    symlinkSync(siblingTranscript, join(brain, evilChildId, '.system_generated', 'logs', 'transcript_full.jsonl'));
    expect(await resolveSafeChildTranscript(brain, siblingId)).toBe(siblingTranscript);
    expect(await resolveSafeChildTranscript(brain, evilChildId)).toBeUndefined();

    const env = {
      HOME: join(root, 'home'),
      XDG_CONFIG_HOME: join(root, 'xdg-config'),
      AGENTPROF_AGY_DATA_DIR: data,
      AGENTPROF_DRIVE_HINT: '0',
      AGENTPROF_AUTO_UPLOAD: '0',
    };
    mkdirSync(env.HOME, {recursive: true});

    // 1. Offline convert respects `configure --no-content`, refuses overwrite, refuses symlink, uses 0600.
    runNode(['configure', '--no-content'], undefined, env);
    const offlineOut = join(cwd, 'offline-private.pftrace');
    runNode(['convert', siblingTranscript, offlineOut, '--session', siblingId], undefined, env);
    expect(statSync(offlineOut).mode & 0o777).toBe(0o600);
    expect(queryTrace(offlineOut, `SELECT COUNT(*) FROM args WHERE string_value LIKE '%SIBLING_SECRET%';`)).toBe('0');

    // Overwrite existing file -> must fail!
    const overwriteProc = spawnSync(NODE, [SCRIPT, 'convert', siblingTranscript, offlineOut], {
      encoding: 'utf8',
      env: {...process.env, AGENTPROF_SYSTEM_TRACE: '0', ...env},
    });
    expect(overwriteProc.status).not.toBe(0);
    expect(overwriteProc.stderr).toContain('already exists');

    // Symlink destination -> must fail!
    const symlinkTarget = join(cwd, 'target.txt');
    const symlinkOut = join(cwd, 'symlink.pftrace');
    writeFileSync(symlinkTarget, 'keep-me');
    symlinkSync(symlinkTarget, symlinkOut);
    const symProc = spawnSync(NODE, [SCRIPT, 'convert', siblingTranscript, symlinkOut], {
      encoding: 'utf8',
      env: {...process.env, AGENTPROF_SYSTEM_TRACE: '0', ...env},
    });
    expect(symProc.status).not.toBe(0);
    expect(readFileSync(symlinkTarget, 'utf8')).toBe('keep-me');

    // Re-enable content capture for subsequent control/finalization tests.
    runNode(['configure', '--capture-content'], undefined, env);

    // 2. Control retry after failure + distinct command at same initialNumSteps
    const missingTranscript = join(brain, convId, '.system_generated', 'logs', 'transcript_full.jsonl');
    runNode(['hook'], JSON.stringify({
      hookEventName: 'SessionStart',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      transcriptPath: missingTranscript,
    }), env);

    // Try starting on an already-existing file -> fails cleanly, terminates (does NOT leak to model)
    const failedStart = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: `tracing start ${offlineOut}`,
    }), env));
    expect(failedStart.terminationBehavior).toBe('terminate');
    expect(failedStart.injectSteps[0].systemMessage.metadata.user_markdown).toContain('already exists');

    // Retry with a valid path at the EXACT same initialNumSteps=1 -> MUST succeed!
    const validOut = join(cwd, 'recovered.pftrace');
    const retryStart = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: `tracing start ${validOut}`,
    }), env));
    expect(retryStart.terminationBehavior).toBe('terminate');
    expect(retryStart.injectSteps[0].systemMessage.metadata.user_markdown).toContain('recording');

    // Different command (`tracing status`) at the EXACT same initialNumSteps=1 -> MUST execute!
    const statusSameStep = JSON.parse(runNode(['hook'], JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      rootConversationId: convId,
      cwd,
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: 'tracing status',
    }), env));
    expect(statusSameStep.terminationBehavior).toBe('terminate');
    expect(statusSameStep.injectSteps[0].systemMessage.metadata.user_markdown).toContain('recording');

    // 3. Clock sampling throttle: backdate clock stamp by 120s, fire 3 hooks -> only 1 clock row added!
    const recState = JSON.parse(readFileSync(statePath(data, convId), 'utf8'));
    const capId: string = recState.capture.id;
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(clockStampPath(data, convId, capId), oldTime, oldTime);
    for (let k = 0; k < 3; k++) {
      runNode(['hook'], JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: convId,
        rootConversationId: convId,
        stepIdx: 2 + k,
        toolCall: {id: `c-${k}`, name: 'read_file'},
      }), env);
    }
    const journalLines = readFileSync(journalPath(data, convId, capId), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(journalLines.filter(r => r.source === 'agy-clock')).toHaveLength(1);

    // 4. Missing root transcript surfaces transcriptWarning + incomplete=1, AND
    //    resumable finalization recovers cleanly if interrupted right after link()!
    const stopped = JSON.parse(runNode(['stop', '--session', convId], undefined, env));
    expect(stopped.state).toBe('saved');
    expect(stopped.summary.transcriptWarning).toContain('missing');
    expect(queryTrace(validOut, `SELECT
      (SELECT COUNT(*) FROM dev_agentprof_capture_runs WHERE incomplete >= 1) = 1,
      (SELECT COUNT(*) FROM slice WHERE name = 'profile (1)' AND EXTRACT_ARG(arg_set_id, 'debug.incomplete') = 1) = 1;`)).toBe('1,1');

    // Simulate crash immediately after publication checkpoint (published=true, output already exists, stopping=true)
    const crashedState = JSON.parse(readFileSync(statePath(data, convId), 'utf8'));
    crashedState.capture = {
      id: '77777777-7777-4777-8777-777777777777',
      session: convId,
      pid: 999999,
      machineId: 1,
      start: String(BigInt(Date.now()) * 1_000_000n),
      end: String(BigInt(Date.now()) * 1_000_000n),
      clocks: [{realtimeNs: String(BigInt(Date.now()) * 1_000_000n), boottimeNs: '1000000'}],
      published: true,
      publishedSummary: {sessions: 1, responses: 0, tools: 0},
    };
    crashedState.output = validOut;
    crashedState.stopping = true;
    writeFileSync(statePath(data, convId), JSON.stringify(crashedState), {mode: 0o600});
    const resumed = JSON.parse(runNode(['recover', '--session', convId], undefined, env));
    expect(resumed.state).toBe('saved');
    expect(resumed.output_path).toBe(validOut);

    // 5. Recovery watermark: dead owner + later transcript turn appended after crash -> later turn excluded!
    const recTranscript = join(brain, convId, '.system_generated', 'logs', 'transcript_full.jsonl');
    mkdirSync(join(brain, convId, '.system_generated', 'logs'), {recursive: true});
    const tBase = Date.now() - 60_000;
    const tStartNs = (BigInt(tBase) * 1_000_000n).toString();
    const tHookNs = (BigInt(tBase + 2000) * 1_000_000n).toString();
    writeFileSync(recTranscript, [
      JSON.stringify({step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(tBase + 500).toISOString(), content: '<USER_REQUEST>\nRecorded turn\n</USER_REQUEST>'}),
      JSON.stringify({step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(tBase + 1000).toISOString(), model: 'gemini-helium-low', input_tokens: 100, output_tokens: 10, content: 'OK'}),
      // Post-crash resumed turn 30s later (MUST NOT be included in recovery!)
      JSON.stringify({step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(tBase + 30_000).toISOString(), content: '<USER_REQUEST>\nPOST_CRASH_SECRET\n</USER_REQUEST>'}),
      JSON.stringify({step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(tBase + 31_000).toISOString(), model: 'gemini-helium-low', input_tokens: 9999, output_tokens: 99, content: 'POST_CRASH_REPLY'}),
    ].join('\n') + '\n');
    const watermarkCapId = '88888888-8888-4888-8888-888888888888';
    const watermarkOut = join(cwd, 'watermark.pftrace');
    writeFileSync(
      journalPath(data, convId, watermarkCapId),
      JSON.stringify({
        source: 'agy-hook',
        timestamp: tHookNs,
        data: {captureId: watermarkCapId, at: tHookNs, event: 'Stop', conversationId: convId, rootConversationId: convId},
      }) + '\n',
      {mode: 0o600},
    );
    writeFileSync(statePath(data, convId), JSON.stringify({
      session: convId,
      pid: 999999,
      cwd,
      transcriptPath: recTranscript,
      brainRoot: brain,
      lastSeen: tHookNs,
      output: watermarkOut,
      stopping: false,
      capture: {
        id: watermarkCapId,
        session: convId,
        pid: 999999,
        machineId: 1,
        start: tStartNs,
        end: tStartNs,
        clocks: [{realtimeNs: tStartNs, boottimeNs: '1000000'}],
        capture_contents: true,
      },
    }), {mode: 0o600});
    const recoveredWatermark = JSON.parse(runNode(['recover', '--session', convId], undefined, env));
    expect(recoveredWatermark.state).toBe('saved');
    expect(queryTrace(watermarkOut, `SELECT
      (SELECT COUNT(*) FROM dev_agentprof_messages) = 1,
      (SELECT COUNT(*) FROM args WHERE string_value LIKE '%POST_CRASH_SECRET%' OR string_value LIKE '%POST_CRASH_REPLY%') = 0;`)).toBe('1,1');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

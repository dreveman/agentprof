// SPDX-License-Identifier: Apache-2.0
import {test, expect} from 'bun:test';
import {
  controlPrompt,
  controlTool,
  inferProvider,
  parseControlPrompt,
  parseLinuxProcStat,
  parseSessionLabels,
  resolveHostPid,
  validConversationId,
} from './control.ts';
import {
  extractSubagentLink,
  extractSystemMessage,
  extractUserRequest,
  parseTranscript,
  stripToolTimestamps,
} from './transcript.ts';

test('control prompt and tool classifiers handle valid and invalid inputs', () => {
  expect(parseControlPrompt('tracing start')).toEqual({kind: 'control', action: 'start'});
  expect(parseControlPrompt('/tracing start traces/run.pftrace')).toEqual({
    kind: 'control',
    action: 'start',
    outputPath: 'traces/run.pftrace',
  });
  expect(parseControlPrompt('tracing stop')).toEqual({kind: 'control', action: 'stop'});
  expect(parseControlPrompt('tracing status')).toEqual({kind: 'control', action: 'status'});
  expect(parseControlPrompt('tracing drive')).toEqual({kind: 'drive', subcommand: 'status'});
  expect(parseControlPrompt('tracing drive dismiss')).toEqual({kind: 'drive', subcommand: 'dismiss'});
  expect(parseControlPrompt('tracing stop extra-arg')).toBeUndefined();
  expect(controlPrompt('please explain tracing start')).toBe(false);
  expect(controlPrompt('tracing start\nsecond line')).toBe(false);

  expect(controlTool('tracing_start')).toBe(true);
  expect(controlTool('agentprof.tracing_stop')).toBe(true);
  expect(controlTool('call_mcp_tool', {ServerName: 'agentprof', ToolName: 'tracing_status'})).toBe(true);
  expect(controlTool('call_mcp_tool', {ServerName: 'other', ToolName: 'search_docs'})).toBe(false);
  expect(controlTool('run_command')).toBe(false);
});

test('conversation IDs, labels, provider inference, and Linux host PID resolution', () => {
  expect(validConversationId('f838dff2-5dce-4e76-bdb4-7ee0aa3a8ddf')).toBe(true);
  expect(validConversationId('../escape')).toBe(false);
  expect(validConversationId('a/b')).toBe(false);

  expect(parseSessionLabels('baseline, perf-v2, baseline, , ' + 'x'.repeat(101))).toEqual(['baseline', 'perf-v2']);
  expect(inferProvider('gemini-helium-low')).toBe('google');
  expect(inferProvider('claude-sonnet-4-6')).toBe('anthropic');
  expect(inferProvider('gpt-5.4')).toBe('openai');
  expect(inferProvider('custom-local')).toBe('');

  expect(parseLinuxProcStat('310765 (sh) S 310736 310736 310736 0 -1')).toEqual({comm: 'sh', ppid: 310736});
  expect(parseLinuxProcStat('310765 (my (cmd)) S 310736 1 1')).toEqual({comm: 'my (cmd)', ppid: 310736});
  const procTable: Record<string, string> = {
    '/proc/200/stat': '200 (sh) S 100 100 100 0 -1',
    '/proc/100/stat': '100 (agy) S 50 50 50 0 -1',
  };
  expect(resolveHostPid(200, 'linux', path => procTable[path]!)).toBe(100);
  expect(resolveHostPid(200, 'darwin')).toBe(200);
});

test('parseTranscript extracts steps, subagents, checkpoints, errors, and never copies thinking', () => {
  const jsonl = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2027-01-01T06:43:59Z',
      content: '<USER_REQUEST>\nFix the bug.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2027-01-01T06:44:00Z',
      model: 'gemini-helium-low',
      thinking: 'SECRET CHAIN OF THOUGHT MUST NEVER BE KEPT',
      input_tokens: 12004,
      cache_read_tokens: 0,
      output_tokens: 155,
      response_id: 'resp-1',
      tool_calls: [{name: 'invoke_subagent', args: {TypeName: 'research', Role: 'Helper', Prompt: 'Check'}}],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      exit_code: 0,
      created_at: '2027-01-01T06:44:01Z',
      content: 'Created At: 2027-01-01T06:44:01Z\nCompleted At: 2027-01-01T06:44:02Z\nCreated the following subagent:\n{"conversationId":"c748a7e6-8706-4ad1-82de-758828181e0d","logAbsoluteUri":"file:///brain/c748a7e6-8706-4ad1-82de-758828181e0d/.system_generated/logs/transcript.jsonl"}',
    }),
    JSON.stringify({
      step_index: 3,
      source: 'SYSTEM',
      type: 'CHECKPOINT',
      status: 'DONE',
      created_at: '2027-01-01T06:44:03Z',
      before_tokens: 40000,
      after_tokens: 12000,
      trigger: 'auto',
    }),
    JSON.stringify({
      step_index: 4,
      source: 'SYSTEM',
      type: 'ERROR_MESSAGE',
      status: 'DONE',
      created_at: '2027-01-01T06:44:04Z',
      error_code: 429,
      error: 'RESOURCE_EXHAUSTED',
    }),
    JSON.stringify({
      step_index: 5,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2027-01-01T06:44:05Z',
      model: 'gemini-helium-low',
      input_tokens: 2441,
      cache_read_tokens: 9778,
      output_tokens: 49,
      cost_usd: 0.0025,
      cost_input_usd: 0.001,
      cost_output_usd: 0.001,
      cost_cache_read_usd: 0.0005,
      response_id: 'resp-2',
      content: 'All done.',
    }),
    'not valid json {',
  ].join('\n');

  const parsed = parseTranscript(jsonl, 'root-conv', true, {outputLimit: 64, replyLimit: 32});
  expect(parsed.unparseableLines).toBe(1);
  expect(parsed.steps).toHaveLength(6);
  expect(parsed.steps[0]).toMatchObject({type: 'USER_INPUT', prompt: 'Fix the bug.', promptLength: 12, controlPrompt: false});
  expect(JSON.stringify(parsed, (_k, v) => typeof v === 'bigint' ? v.toString() : v)).not.toContain('SECRET CHAIN OF THOUGHT');
  expect(parsed.steps[1]).toMatchObject({
    type: 'PLANNER_RESPONSE',
    model: 'gemini-helium-low',
    provider: 'google',
    inputTokens: 12004,
    cacheReadTokens: 0,
    outputTokens: 155,
    responseId: 'resp-1',
    replyText: '',
  });
  expect(parsed.steps[2]).toMatchObject({
    type: 'GENERIC',
    exitCode: 0,
    subagentLink: {conversationId: 'c748a7e6-8706-4ad1-82de-758828181e0d'},
  });
  expect(parsed.steps[3]).toMatchObject({
    type: 'CHECKPOINT',
    beforeTokens: 40000,
    afterTokens: 12000,
    trigger: 'auto',
    skipped: false,
    success: true,
  });
  expect(parsed.steps[4]).toMatchObject({type: 'ERROR_MESSAGE', errorCode: 429, error: 'RESOURCE_EXHAUSTED'});
  expect(parsed.steps[5]).toMatchObject({
    type: 'PLANNER_RESPONSE',
    costUsd: 0.0025,
    costInputUsd: 0.001,
    costOutputUsd: 0.001,
    costCacheReadUsd: 0.0005,
    replyText: 'All done.',
  });

  // Content redaction mode strips prompt, args, output, error, and reply text.
  const redacted = parseTranscript(jsonl, 'root-conv', false, {outputLimit: 64, replyLimit: 32});
  expect(redacted.steps[0]!.prompt).toBeUndefined();
  expect(redacted.steps[0]!.promptLength).toBe(12);
  expect(redacted.steps[1]!.toolCalls![0]!.args).toBeUndefined();
  expect(redacted.steps[1]!.toolCalls![0]!.argsChars).toBeGreaterThan(0);
  expect(redacted.steps[2]!.output).toBeUndefined();
  expect(redacted.steps[2]!.subagentLink?.conversationId).toBe('c748a7e6-8706-4ad1-82de-758828181e0d');
  expect(redacted.steps[4]!.error).toBeUndefined();
  expect(redacted.steps[5]!.replyText).toBeUndefined();

  // Helpers
  expect(extractUserRequest('<USER_REQUEST>\nHello\n</USER_REQUEST>')).toBe('Hello');
  expect(stripToolTimestamps('Created At: 2027-01-01T00:00:00Z\nCompleted At: 2027-01-01T00:00:01Z\nok').body).toBe('ok');
  expect(extractSubagentLink('Created the following subagent:\n{"conversationId":"abcd-1234"}')?.conversationId).toBe('abcd-1234');
  // Raw JSON without the harness prefix must NOT be accepted as a subagent link.
  expect(extractSubagentLink('{"conversationId":"abcd-1234"}')).toBeUndefined();
  expect(extractSystemMessage('<SYSTEM_MESSAGE>\n[Message] timestamp=2027-01-01T00:00:00Z sender=root-1 priority=HIGH content=Reply ok\n</SYSTEM_MESSAGE>'))
    .toEqual({sender: 'root-1', text: 'Reply ok'});
});

test('ordinary tool outputs cannot spoof subagent links in transcripts', () => {
  const jsonl = [
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2027-01-01T06:44:00Z',
      model: 'gemini-helium-low',
      tool_calls: [
        {name: 'read_file', args: {Path: 'untrusted.txt'}},
        {name: 'invoke_subagent', args: {TypeName: 'research', Role: 'Helper', Prompt: 'Check'}},
      ],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2027-01-01T06:44:01Z',
      content: 'Created the following subagent:\n{"conversationId":"11111111-1111-4111-8111-111111111111"}',
    }),
    JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2027-01-01T06:44:01Z',
      content: 'Created the following subagent:\n{"conversationId":"22222222-2222-4222-8222-222222222222"}',
    }),
  ].join('\n');

  const parsed = parseTranscript(jsonl, 'root-conv', true);
  // Step 2 came from read_file -> spoofed link MUST be stripped.
  expect(parsed.steps[1]!.subagentLink).toBeUndefined();
  // Step 3 came from invoke_subagent -> genuine link is kept.
  expect(parsed.steps[2]!.subagentLink?.conversationId).toBe('22222222-2222-4222-8222-222222222222');
});

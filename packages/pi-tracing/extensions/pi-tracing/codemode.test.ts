// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {CodemodeCalls, classifierQuestions, modelCallOutcome, parseModelIdentity} from './codemode.ts';
import type {Recorder} from './tracer.ts';

test('content-enabled codemode still sees model calls after long ordinary prefixes', () => {
  const calls = Array.from({length: 4096}, (_, i) => ({id: `ordinary-${i}`, name: 'read', status: 'ok'}));
  const begins: string[] = [], ends: Record<string, unknown>[] = [];
  const recorder = {trackSet: () => ({used: new Set<bigint>()}), addBeginFlow() {},
    beginToolSlice: (_id: string, name: string) => {begins.push(name); return 17;},
    emitEnd: (_id: number, attrs: Record<string, unknown>) => {ends.push(attrs);}} as unknown as Recorder;
  const parser = new CodemodeCalls();
  parser.observe(recorder, 'parent', 1, {details: {calls: [...calls,
    {id: 'model', name: 'models.classify', status: 'running'}]}}, false, true);
  parser.observe(recorder, 'parent', 1, {details: {calls: [...calls,
    {id: 'model', name: 'models.classify', status: 'ok'}]}}, true, true);
  expect(begins).toEqual(['models.classify']);
  expect(ends).toEqual([{status: 'ok', is_error: false, stop_reason: 'stop'}]);
});

test('model identity parses string, object, and result shapes', () => {
  expect(parseModelIdentity({args: 'openai/gpt-6-luna'})).toEqual({provider: 'openai', model: 'gpt-6-luna'});
  expect(parseModelIdentity({args: 'typesafe/jev-latest/extra'})).toEqual({provider: 'typesafe', model: 'jev-latest/extra'});
  expect(parseModelIdentity({model: {provider: 'openrouter', id: 'typesafe/jev-1.13'}})).toEqual({provider: 'openrouter', model: 'typesafe/jev-1.13'});
  expect(parseModelIdentity({result: {provider: 'openai', model: 'gpt-6-luna'}})).toEqual({provider: 'openai', model: 'gpt-6-luna'});
  expect(parseModelIdentity({args: 'no-slash'})).toBeUndefined();
  expect(parseModelIdentity({})).toBeUndefined();
});

test('classifier outcome summarizes answers, usage, and stop reason', () => {
  const call = {name: 'models.classify', status: 'ok', result: {
    provider: 'openai', model: 'gpt-6-luna', stopReason: 'stop', responseId: 'resp-1',
    answers: {
      approved: {type: 'bool', probability: 1},
      sentiment: {type: 'choice', choice: 'positive', probabilities: {positive: 0.99, neutral: 0.01}, confidence: 0.99},
      urgency: {type: 'score', score: 2, confidence: 0.8},
    },
    usage: {input: 284, output: 0, totalTokens: 284, cost: {input: 0.0000284, output: 0, total: 0.0000284}},
  }};
  const outcome = modelCallOutcome(call, 'models.classify', 'ok');
  expect(outcome).toMatchObject({stop_reason: 'stop', response_id: 'resp-1',
    input_tokens: 284, output_tokens: 0, total_tokens: 284,
    cost_usd: 0.0000284, cost_input_usd: 0.0000284, cost_output_usd: 0});
  expect(JSON.parse(String(outcome.classifier_answers))).toEqual({
    approved: {type: 'bool', probability: 1},
    sentiment: {type: 'choice', choice: 'positive', probabilities: {positive: 0.99, neutral: 0.01}, confidence: 0.99},
    urgency: {type: 'score', score: 2, confidence: 0.8}});
  expect(modelCallOutcome({status: 'error', errorMessage: 'denied'}, 'models.classify', 'error'))
    .toEqual({error_message: 'denied', stop_reason: 'error'});
});

test('classifier questions record ids, types, and bounded definitions only', () => {
  const call = {args: {questions: {
    approved: {type: 'bool', instructions: 'Approve?', criteria: {true: 'Yes', false: 'No'}},
    sentiment: {type: 'choice', instructions: 'Sentiment?', criteria: {positive: 'Happy'}},
  }}};
  const questions = classifierQuestions(call);
  expect(questions.question_count).toBe(2);
  expect(questions.question_ids).toBe('approved,sentiment');
  expect(JSON.parse(String(questions.classifier_questions)).approved.type).toBe('bool');
});

test('completed-only classify call is recorded without a fabricated start', () => {
  const begins: Record<string, unknown>[] = [], ends: Record<string, unknown>[] = [];
  const recorder = {trackSet: () => ({used: new Set<bigint>()}), addBeginFlow() {},
    beginToolSlice: (_id: string, name: string, _t: unknown, _flows: unknown, opts: {annotations: Record<string, unknown>}) => {
      begins.push(opts.annotations); return 9;},
    emitEnd: (_id: number, attrs: Record<string, unknown>) => {ends.push(attrs);}} as unknown as Recorder;
  const parser = new CodemodeCalls();
  parser.observe(recorder, 'script', 1, {details: {calls: [{id: 'c1', name: 'models.classify',
    status: 'ok', args: 'openai/gpt-6-luna',
    result: {stopReason: 'stop', answers: {approved: {type: 'bool', probability: 1}}, usage: {input: 10, totalTokens: 10}}}] }}, false, true);
  expect(begins).toEqual([{parent_call_id: 'script', timing: 'codemode-lifecycle', model_kind: 'classifier',
    start_not_recorded: true, provider: 'openai', model: 'gpt-6-luna'}]);
  expect(ends[0]).toMatchObject({status: 'ok', is_error: false, stop_reason: 'stop', input_tokens: 10,
    classifier_answers: JSON.stringify({approved: {type: 'bool', probability: 1}})});
  // A repeated terminal snapshot does not record the call twice.
  parser.observe(recorder, 'script', 1, {details: {calls: [{id: 'c1', name: 'models.classify', status: 'ok'}] }}, false, true);
  expect(begins).toHaveLength(1);
});

test('content-disabled codemode snapshots examine at most 4096 call identities', () => {
  let inspected = 0;
  const calls = new Proxy(new Array(1_000_000), {
    getOwnPropertyDescriptor(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        inspected++;
        if (Number(key) >= 4096) throw new Error('unbounded scan');
      }
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const parser = new CodemodeCalls();
  parser.observe({} as Recorder, 'parent', 1, {details: {calls}}, false, false);
  expect(inspected).toBe(4096);
  let read = false;
  parser.observe({} as Recorder, 'parent', 1, {get details() {read = true; throw new Error('getter');}}, true, false);
  expect(read).toBe(false);
});

test('error_message is omitted when content capture is disabled and running-at-final calls close as interrupted', () => {
  const hidden = modelCallOutcome({errorMessage: 'SECRET_PROMPT_ECHO'}, 'models.classify', 'error', false);
  expect(hidden.error_message).toBeUndefined();
  expect(hidden.stop_reason).toBe('error');
  const shown = modelCallOutcome({errorMessage: 'provider failed'}, 'models.classify', 'error', true);
  expect(shown.error_message).toBe('provider failed');

  const begins: Record<string, unknown>[] = [], ends: Record<string, unknown>[] = [];
  const recorder = {
    trackSet: () => ({used: new Set<bigint>()}),
    addBeginFlow() {},
    beginToolSlice: (_id: string, _name: string, _t: unknown, _flows: unknown, opts: {annotations: Record<string, unknown>}) => {
      begins.push(opts.annotations);
      return begins.length;
    },
    emitEnd: (_id: number, attrs: Record<string, unknown>) => {ends.push(attrs);},
  } as unknown as Recorder;
  const parser = new CodemodeCalls();
  // Start c1 while running, then finish script with c1 still running and c2 first-seen running.
  parser.observe(recorder, 'script', 1, {details: {calls: [
    {id: 'c1', name: 'models.classify', status: 'running'},
  ]}}, false, false);
  parser.observe(recorder, 'script', 1, {details: {calls: [
    {id: 'c1', name: 'models.classify', status: 'running'},
    {id: 'c2', name: 'models.classify', status: 'running'},
  ]}}, true, false);
  expect(begins).toHaveLength(1);
  expect(ends).toEqual([{incomplete: true, status: 'interrupted'}]);
});

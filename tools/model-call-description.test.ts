// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {modelCallDescription, toolOutputSummary} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/tool_description.ts';

test('classifier description shows answers, tokens, and cost', () => {
  expect(modelCallDescription({
    provider: 'openai', model: 'gpt-6-luna', model_kind: 'classifier',
    classifier_answers: JSON.stringify({
      approved: {type: 'bool', probability: 1},
      sentiment: {type: 'choice', choice: 'positive', confidence: 0.99},
      urgency: {type: 'score', score: 2, confidence: 0.8},
    }),
    total_tokens: 284, cost_usd: 0.0000284,
  })).toBe('openai/gpt-6-luna · approved: true (p=1.00); sentiment: positive (p=0.99); urgency: score 2 (p=0.80) · 284 tokens · $0.000028');
});

test('model-call description degrades without answers or identity', () => {
  expect(modelCallDescription({model_kind: 'classifier', question_ids: 'approved,sentiment'}))
    .toBe('classifier · questions: approved,sentiment');
  expect(modelCallDescription({stop_reason: 'error'})).toBe('error');
  expect(modelCallDescription({})).toBeUndefined();
  expect(modelCallDescription({classifier_answers: 'not json', provider: 'openai', model: 'gpt-6-luna'}))
    .toBe('openai/gpt-6-luna');
});

test('tool output summary shows the recorded start and marks a truncated result', () => {
  expect(toolOutputSummary(null, false)).toBeUndefined();
  expect(toolOutputSummary('  ERROR: no such column: foo\n', false))
    .toEqual({text: 'ERROR: no such column: foo', title: '  ERROR: no such column: foo\n'});
  expect(toolOutputSummary('1001\n1002', true))
    .toEqual({text: '1001\n1002', title: '1001\n1002\n\n(The recording kept only this start of the result.)'});
  expect(toolOutputSummary(' ', false)?.text).toBe('(empty)');
});

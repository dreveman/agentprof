// SPDX-License-Identifier: Apache-2.0
import {EXAMPLES, requestedExampleRoute} from './examples';

const {endToEnd, inference, claude} = EXAMPLES;

test('a link to an example keeps the page it asks for', () => {
  for (const [example, route] of [
    [endToEnd, '/agentprof/turns'],
    [endToEnd, '/agentprof/inference/accelerator'],
    [endToEnd, '/agentprof/custom:gpu-time'],
    [endToEnd, '/pytorch/functions'],
    [endToEnd, '/viewer'],
    [inference, '/pytorch/kernels'],
    [claude, '/agentprof/context'],
    [claude, '/query'],
  ] as const) {
    expect(requestedExampleRoute(example, `#!${route}?agentprof_example=x`)).toBe(route);
  }
});

test('a page that the example does not have opens its start page', () => {
  expect(requestedExampleRoute(claude, '#!/pytorch/functions?a=b')).toBe('/agentprof');
  expect(requestedExampleRoute(inference, '#!/agentprof/turns')).toBe('/pytorch');
  for (const hash of ['', '#!/', '#!/?agentprof_example=glimmer', '#!/missing', '#!/viewer/<b>']) {
    expect(requestedExampleRoute(endToEnd, hash)).toBe('/agentprof');
  }
});

test('Pi vs Claude Code opens in its default comparison summary state without moments', () => {
  expect(EXAMPLES.comparison.defaultState).toBe('compare-summary');
  expect('moments' in EXAMPLES.comparison).toBe(false);
});

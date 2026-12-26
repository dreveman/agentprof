// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {findProblems, type Timing} from './bench-sql.ts';
import {agentTrace, trainingTrace} from './bench-sql-traces.ts';

const timing = (values: Partial<Timing>): Timing => ({trace: 'agent', small: 10, large: 40, rows: 5, ...values});

test('a benchmark passes when it is fast, linear and has data in one of the traces', () => {
  expect(findProblems('item', [timing({}), timing({trace: 'training', rows: 0})])).toEqual([]);
  // Loading a module returns no rows.
  expect(findProblems('module', [timing({rows: undefined})])).toEqual([]);
  // Growth and slowdowns of a few milliseconds are noise.
  expect(findProblems('item', [timing({small: 1, large: 45, base: 10})])).toEqual([]);
});

test('each kind of problem is reported', () => {
  expect(findProblems('item', [timing({rows: 0}), timing({trace: 'training', rows: 0})])).toEqual([
    'item has no rows in any trace. Add the data it reads to tools/bench-sql-traces.ts.']);
  expect(findProblems('item', [timing({small: 2_000, large: 8_000})])).toEqual([
    'item takes 8000 ms on the large agent trace. The limit is 5000 ms.']);
  expect(findProblems('item', [timing({small: 25, large: 400})])).toEqual([
    'item takes 16.0 times as long with 4 times the data (25 to 400 ms, agent trace).']);
  expect(findProblems('item', [timing({small: 50, large: 200, base: 100})])).toEqual([
    'item got slower: 100 to 200 ms on the large agent trace.']);
});

test('the traces are the same every time', () => {
  for (const make of [agentTrace, trainingTrace]) {
    const digest = () => createHash('sha256').update(make(1)).digest('hex');
    expect(digest()).toBe(digest());
  }
});

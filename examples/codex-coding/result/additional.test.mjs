// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';

test('simultaneous starts and ends respect half-open endpoints', () => {
  assert.deepEqual(summarizeIntervals([[2, 5], [0, 2], [2, 4], [0, 2]]),
    {activeMs: 5, peakConcurrency: 2});
});

test('duplicated intervals count separately toward concurrency', () => {
  assert.deepEqual(summarizeIntervals([[1, 6], [1, 6], [1, 6]]),
    {activeMs: 5, peakConcurrency: 3});
});

test('zero-length intervals contribute neither duration nor concurrency', () => {
  assert.deepEqual(summarizeIntervals([[0, 0], [3, 3]]),
    {activeMs: 0, peakConcurrency: 0});
  assert.deepEqual(summarizeIntervals([[0, 3], [0, 0], [1, 1], [3, 3]]),
    {activeMs: 3, peakConcurrency: 1});
});

test('frozen input remains unchanged', () => {
  const input = Object.freeze([
    Object.freeze([4, 8]), Object.freeze([0, 5]), Object.freeze([2, 2]),
  ]);
  assert.deepEqual(summarizeIntervals(input), {activeMs: 8, peakConcurrency: 2});
  assert.deepEqual(input, [[4, 8], [0, 5], [2, 2]]);
});

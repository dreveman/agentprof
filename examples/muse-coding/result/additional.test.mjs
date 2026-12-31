// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';

test('simultaneous starts and ends', () => {
  assert.deepEqual(
    summarizeIntervals([[0, 4], [4, 8], [0, 8], [8, 12]]),
    {activeMs: 12, peakConcurrency: 2},
  );
});

test('duplicated intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[1, 4], [1, 4], [1, 4]]),
    {activeMs: 3, peakConcurrency: 3},
  );
});

test('zero-length intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[2, 2], [0, 3], [3, 3]]),
    {activeMs: 3, peakConcurrency: 1},
  );
  assert.deepEqual(
    summarizeIntervals([[5, 5], [6, 6]]),
    {activeMs: 0, peakConcurrency: 0},
  );
});

test('frozen input', () => {
  const input = Object.freeze([Object.freeze([6, 9]), Object.freeze([0, 3])]);
  assert.deepEqual(summarizeIntervals(input), {activeMs: 6, peakConcurrency: 1});
  assert.deepEqual(input, [[6, 9], [0, 3]]);
});

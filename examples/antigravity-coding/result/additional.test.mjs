// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';

test('simultaneous starts and ends', () => {
  assert.deepEqual(
    summarizeIntervals([[0, 5], [0, 5], [5, 10], [5, 10]]),
    {activeMs: 10, peakConcurrency: 2},
  );
});

test('duplicated intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[2, 6], [2, 6], [2, 6]]),
    {activeMs: 4, peakConcurrency: 3},
  );
});

test('zero-length intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[3, 3], [3, 3], [7, 7]]),
    {activeMs: 0, peakConcurrency: 0},
  );
});

test('frozen input', () => {
  const input = Object.freeze([
    Object.freeze([10, 15]),
    Object.freeze([2, 12]),
    Object.freeze([12, 12]),
  ]);
  assert.deepEqual(
    summarizeIntervals(input),
    {activeMs: 13, peakConcurrency: 2},
  );
});

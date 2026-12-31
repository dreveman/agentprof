// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';

test('simultaneous starts and ends', () => {
  assert.deepEqual(
    summarizeIntervals([[0, 4], [0, 4], [4, 8], [4, 8]]),
    {activeMs: 8, peakConcurrency: 2},
  );
});

test('duplicated intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[1, 3], [1, 3]]),
    {activeMs: 2, peakConcurrency: 2},
  );
});

test('zero-length intervals', () => {
  assert.deepEqual(
    summarizeIntervals([[2, 2], [0, 3], [3, 3]]),
    {activeMs: 3, peakConcurrency: 1},
  );
  assert.deepEqual(
    summarizeIntervals([[7, 7], [7, 7]]),
    {activeMs: 0, peakConcurrency: 0},
  );
});

test('frozen input is not mutated', () => {
  const input = Object.freeze([
    Object.freeze([5, 9]),
    Object.freeze([1, 6]),
    Object.freeze([9, 9]),
  ]);
  const before = JSON.stringify(input);
  assert.deepEqual(
    summarizeIntervals(input),
    {activeMs: 8, peakConcurrency: 2},
  );
  assert.equal(JSON.stringify(input), before);
});

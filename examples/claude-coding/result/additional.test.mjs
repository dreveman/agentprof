// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIntervals} from './intervals.mjs';

test('simultaneous starts and ends', () => {
  // Two intervals starting at 0 overlap; a third starting exactly where the first ends does not add concurrency.
  assert.deepEqual(
    summarizeIntervals([[0, 4], [0, 4], [4, 6]]),
    {activeMs: 6, peakConcurrency: 2},
  );
});

test('duplicated intervals', () => {
  // Identical intervals count once for union duration but each contributes to concurrency.
  assert.deepEqual(
    summarizeIntervals([[1, 3], [1, 3], [1, 3]]),
    {activeMs: 2, peakConcurrency: 3},
  );
});

test('zero-length intervals', () => {
  // Empty intervals add no duration and never count as simultaneously active.
  assert.deepEqual(
    summarizeIntervals([[2, 2], [2, 2], [0, 5]]),
    {activeMs: 5, peakConcurrency: 1},
  );
});

test('frozen input', () => {
  // Deeply frozen input must not throw and must not be mutated.
  const input = Object.freeze([
    Object.freeze([5, 9]),
    Object.freeze([0, 3]),
    Object.freeze([2, 6]),
  ]);
  const before = JSON.stringify(input);
  assert.deepEqual(
    summarizeIntervals(input),
    {activeMs: 9, peakConcurrency: 2},
  );
  assert.equal(JSON.stringify(input), before);
});

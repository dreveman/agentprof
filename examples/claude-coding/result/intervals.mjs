// SPDX-License-Identifier: Apache-2.0
// Summarize half-open [start, end) intervals in milliseconds.
export function summarizeIntervals(intervals) {
  // Zero-length intervals are empty and never count toward union or concurrency.
  const nonempty = intervals.filter(([start, end]) => end > start);

  // Union duration: merge a sorted copy (input is not mutated).
  const sorted = [...nonempty].sort((a, b) => a[0] - b[0]);
  let activeMs = 0;
  let curStart = null;
  let curEnd = null;
  for (const [start, end] of sorted) {
    if (curStart === null || start > curEnd) {
      if (curStart !== null) activeMs += curEnd - curStart;
      curStart = start;
      curEnd = end;
    } else if (end > curEnd) {
      curEnd = end;
    }
  }
  if (curStart !== null) activeMs += curEnd - curStart;

  // Peak concurrency: sweep events; at equal times process ends (-1) before starts (+1)
  // so that touching intervals [a, b) and [b, c) do not overlap.
  const events = [];
  for (const [start, end] of nonempty) {
    events.push([start, 1], [end, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let peakConcurrency = 0;
  for (const [, delta] of events) {
    active += delta;
    if (active > peakConcurrency) peakConcurrency = active;
  }

  return {activeMs, peakConcurrency};
}

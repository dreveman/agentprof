// SPDX-License-Identifier: Apache-2.0
// Summarize half-open [start, end) intervals in milliseconds.
export function summarizeIntervals(intervals) {
  const events = [];
  for (const [start, end] of intervals) {
    if (end > start) {
      events.push([start, 1], [end, -1]);
    }
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let activeMs = 0;
  let peakConcurrency = 0;
  let current = 0;
  let prev = null;
  for (const [time, delta] of events) {
    if (prev !== null && current > 0) {
      activeMs += time - prev;
    }
    current += delta;
    if (current > peakConcurrency) peakConcurrency = current;
    prev = time;
  }
  return {activeMs, peakConcurrency};
}

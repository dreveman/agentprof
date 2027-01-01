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
  let concurrency = 0;
  let peakConcurrency = 0;
  let prevTime = 0;

  for (const [time, delta] of events) {
    if (concurrency > 0) {
      activeMs += time - prevTime;
    }
    concurrency += delta;
    if (concurrency > peakConcurrency) {
      peakConcurrency = concurrency;
    }
    prevTime = time;
  }

  return {activeMs, peakConcurrency};
}

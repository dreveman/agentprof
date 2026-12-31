// SPDX-License-Identifier: Apache-2.0
// Summarize half-open [start, end) intervals in milliseconds.
export function summarizeIntervals(intervals) {
  // Sweep line over events. At equal times, ends sort before starts so that
  // touching intervals do not count as overlapping. Zero-length intervals are skipped.
  const events = [];
  for (const [start, end] of intervals) {
    if (end > start) {
      events.push([start, 1], [end, -1]);
    }
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let active = 0;
  let peakConcurrency = 0;
  let activeMs = 0;
  let openedAt = 0;
  for (const [time, delta] of events) {
    if (delta > 0 && active === 0) {
      openedAt = time;
    }
    active += delta;
    if (delta < 0 && active === 0) {
      activeMs += time - openedAt;
    }
    peakConcurrency = Math.max(peakConcurrency, active);
  }
  return {activeMs, peakConcurrency};
}

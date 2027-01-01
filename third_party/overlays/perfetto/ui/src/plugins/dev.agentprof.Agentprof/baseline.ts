// SPDX-License-Identifier: Apache-2.0
// Difference of one session or profile metric relative to a baseline.
// Directional tones highlight metrics where lower (latency, tokens, context
// share, errors) or higher (throughput) is generally preferable, while
// remaining descriptive only across profiles that may cover different tasks.

export type DeltaKind = 'duration' | 'tokens' | 'count' | 'rate' | 'share' | 'percent' | 'bytes' | 'cost';
export type DeltaMode = 'both' | 'percent' | 'off';
export type MetricPolarity = 'higher_is_better' | 'lower_is_better' | 'neutral';
export type DeltaTone = 'better' | 'worse' | 'neutral';

export interface Delta {
  difference: number;
  /** Signed percent of |baseline|; undefined when the baseline is 0. */
  percent?: number;
}

export interface DeltaInfo {
  text: string;
  tone: DeltaTone;
}

function numeric(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

export function computeDelta(value: unknown, baseline: unknown): Delta | undefined {
  const current = numeric(value), base = numeric(baseline);
  if (current === undefined || base === undefined) return undefined;
  const difference = current - base;
  return {difference, percent: base !== 0 ? difference / Math.abs(base) * 100 : undefined};
}

/** Classify whether a metric delta is better, worse, or neutral given its
 * polarity. Differences below sameThresholdPct (default 1%) stay neutral. */
export function classifyDelta(
  value: unknown,
  baseline: unknown,
  polarity: MetricPolarity = 'neutral',
  sameThresholdPct = 1,
): DeltaTone {
  if (polarity === 'neutral') return 'neutral';
  const current = numeric(value), base = numeric(baseline);
  if (current === undefined || base === undefined || current === base) return 'neutral';
  const relPct = base !== 0 ? Math.abs(current - base) / Math.abs(base) * 100 : Infinity;
  if (relPct < sameThresholdPct) return 'neutral';
  return polarity === 'higher_is_better'
    ? (current > base ? 'better' : 'worse')
    : (current < base ? 'better' : 'worse');
}

const sign = (n: number) => n > 0 ? '+' : n < 0 ? '−' : '';
const grouped = (n: number) => Math.abs(n).toLocaleString('en-US', {maximumFractionDigits: 0});

function formatAbsolute(difference: number, kind: DeltaKind): string {
  const prefix = sign(difference), amount = Math.abs(difference);
  if (kind === 'duration') {
    return prefix + (amount >= 1000 ? `${(amount / 1000).toFixed(2)} s` : `${amount.toFixed(1)} ms`);
  }
  if (kind === 'cost') {
    const formatted = amount === 0 ? '0.00'
      : amount < 0.01 ? amount.toFixed(4)
      : amount < 1 ? amount.toFixed(3)
      : amount.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    return `${prefix}$${formatted}`;
  }
  if (kind === 'share') return `${prefix}${(amount * 100).toFixed(1)} pts`;
  if (kind === 'percent') return `${prefix}${amount.toFixed(1)} pts`;
  if (kind === 'bytes') {
    if (amount >= 1024 * 1024 * 1024) return `${prefix}${(amount / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
    if (amount >= 1024 * 1024) return `${prefix}${(amount / (1024 * 1024)).toFixed(1)} MiB`;
    if (amount >= 1024) return `${prefix}${(amount / 1024).toFixed(1)} KiB`;
    return `${prefix}${Math.round(amount)} B`;
  }
  if (kind === 'rate') return `${prefix}${amount.toLocaleString('en-US', {maximumFractionDigits: 1})}`;
  return prefix + grouped(Math.round(amount));
}

function formatPercent(percent: number): string {
  const amount = Math.abs(percent);
  const text = amount >= 10 ? String(Math.round(amount)) : amount.toFixed(1).replace(/\.0$/, '');
  return `${sign(percent)}${text}%`;
}

/** Human-readable delta, or undefined when either side was not recorded. */
export function deltaText(value: unknown, baseline: unknown, kind: DeltaKind,
                          mode: DeltaMode = 'both'): string | undefined {
  if (mode === 'off') return undefined;
  const delta = computeDelta(value, baseline);
  if (delta === undefined) return undefined;
  if (delta.difference === 0) return '±0';
  // Percentage metrics (0..1 share or 0..100 percent) are clearest as points,
  // so percent-only mode still shows points for them.
  if (kind === 'share' || kind === 'percent') {
    return mode === 'both' && delta.percent !== undefined
      ? `${formatAbsolute(delta.difference, kind)} (${formatPercent(delta.percent)})`
      : formatAbsolute(delta.difference, kind);
  }
  if (mode === 'percent') {
    return delta.percent === undefined ? formatAbsolute(delta.difference, kind)
      : formatPercent(delta.percent);
  }
  return delta.percent === undefined ? formatAbsolute(delta.difference, kind)
    : `${formatAbsolute(delta.difference, kind)} (${formatPercent(delta.percent)})`;
}

/** Formatted delta together with its directional tone. */
export function deltaInfo(
  value: unknown,
  baseline: unknown,
  kind: DeltaKind,
  mode: DeltaMode = 'both',
  polarity: MetricPolarity = 'neutral',
  sameThresholdPct = 1,
): DeltaInfo | undefined {
  const text = deltaText(value, baseline, kind, mode);
  if (text === undefined) return undefined;
  return {text, tone: classifyDelta(value, baseline, polarity, sameThresholdPct)};
}

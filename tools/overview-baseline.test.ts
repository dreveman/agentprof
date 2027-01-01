// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {
  classifyDelta,
  computeDelta,
  deltaInfo,
  deltaText,
} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/baseline.ts';

test('deltas describe the difference without inventing missing values', () => {
  expect(computeDelta(150, 100)).toEqual({difference: 50, percent: 50});
  expect(computeDelta(40, 100)).toEqual({difference: -60, percent: -60});
  expect(computeDelta(null, 100)).toBeUndefined();
  expect(computeDelta(100, undefined)).toBeUndefined();
  expect(computeDelta('n/a', 100)).toBeUndefined();
  expect(deltaText(null, 100, 'tokens')).toBeUndefined();
});

test('zero baselines show absolute differences only', () => {
  expect(computeDelta(5, 0)).toEqual({difference: 5, percent: undefined});
  expect(deltaText(5, 0, 'count')).toBe('+5');
  expect(deltaText(5, 0, 'count', 'percent')).toBe('+5');
  expect(deltaText(100, 100, 'tokens')).toBe('±0');
});

test('delta formatting follows the metric kind and display mode', () => {
  expect(deltaText(1500, 1000, 'tokens')).toBe('+500 (+50%)');
  expect(deltaText(1500, 1000, 'tokens', 'percent')).toBe('+50%');
  expect(deltaText(1500, 1000, 'tokens', 'off')).toBeUndefined();
  expect(deltaText(2500, 4000, 'duration')).toBe('−1.50 s (−38%)');
  expect(deltaText(12.5, 10, 'rate')).toBe('+2.5 (+25%)');
  expect(deltaText(0.5, 0.25, 'share')).toBe('+25.0 pts (+100%)');
  expect(deltaText(0.5, 0.25, 'share', 'percent')).toBe('+25.0 pts');
  expect(deltaText(0.067, 0.108, 'cost')).toBe('−$0.041 (−38%)');
  expect(deltaText(0.0042, 0.0084, 'cost')).toBe('−$0.0042 (−50%)');
  expect(deltaText(2.5, 1.0, 'cost')).toBe('+$1.50 (+150%)');
  expect(deltaText(10.4, 25.4, 'percent')).toBe('−15.0 pts (−59%)');
  expect(deltaText(10.4, 25.4, 'percent', 'percent')).toBe('−15.0 pts');
  expect(deltaText(100 * 1024 * 1024, 250 * 1024 * 1024, 'bytes')).toBe('−150.0 MiB (−60%)');
  expect(deltaText(2 * 1024 * 1024 * 1024, 1024 * 1024 * 1024, 'bytes')).toBe('+1.00 GiB (+100%)');
});

test('classifyDelta applies metric polarity and deadband threshold', () => {
  expect(classifyDelta(120, 100, 'higher_is_better')).toBe('better');
  expect(classifyDelta(80, 100, 'higher_is_better')).toBe('worse');
  expect(classifyDelta(80, 100, 'lower_is_better')).toBe('better');
  expect(classifyDelta(120, 100, 'lower_is_better')).toBe('worse');
  expect(classifyDelta(120, 100, 'neutral')).toBe('neutral');
  // Sub-1% differences stay neutral to avoid noisy color flips.
  expect(classifyDelta(100.5, 100, 'higher_is_better')).toBe('neutral');
  expect(classifyDelta(99.5, 100, 'lower_is_better')).toBe('neutral');
  expect(classifyDelta(100, 100, 'lower_is_better')).toBe('neutral');
  // Zero baseline with non-zero current is always classified.
  expect(classifyDelta(2, 0, 'lower_is_better')).toBe('worse');
  expect(classifyDelta(5, 0, 'higher_is_better')).toBe('better');
  expect(classifyDelta(null, 100, 'lower_is_better')).toBe('neutral');
  expect(classifyDelta(100, undefined, 'lower_is_better')).toBe('neutral');
});

test('deltaInfo pairs formatted text with directional tone', () => {
  expect(deltaInfo(60, 40, 'rate', 'both', 'higher_is_better')).toEqual({
    text: '+20 (+50%)',
    tone: 'better',
  });
  expect(deltaInfo(2500, 4000, 'duration', 'both', 'lower_is_better')).toEqual({
    text: '−1.50 s (−38%)',
    tone: 'better',
  });
  expect(deltaInfo(6000, 4000, 'duration', 'percent', 'lower_is_better')).toEqual({
    text: '+50%',
    tone: 'worse',
  });
  expect(deltaInfo(5, 3, 'count', 'both', 'neutral')).toEqual({
    text: '+2 (+67%)',
    tone: 'neutral',
  });
  expect(deltaInfo(1500, 1000, 'tokens', 'off', 'lower_is_better')).toBeUndefined();
  expect(deltaInfo(0.067, 0.108, 'cost', 'both', 'lower_is_better')).toEqual({
    text: '−$0.041 (−38%)',
    tone: 'better',
  });
  expect(deltaInfo(0.142, 0.100, 'cost', 'both', 'lower_is_better')).toEqual({
    text: '+$0.042 (+42%)',
    tone: 'worse',
  });
});

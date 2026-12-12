// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 The Android Open Source Project
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import m from 'mithril';
import {Duration, Time} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {navigate} from './navigation';
import type {ProfilerSpanData, WorkloadMetrics} from './overview_data';

export function formatWorkloadEngine(
  engine: string | null | undefined,
): string | undefined {
  if (!engine) return undefined;
  const trimmed = engine.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'sglang') return 'SGLang';
  if (lower === 'vllm') return 'vLLM';
  return trimmed;
}

export function formatThroughput(
  value: number | null | undefined,
  unit: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'N/A';
  }
  const decimals = Math.abs(value) >= 100 ? 1 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })} ${unit}`;
}

export function formatLatencyMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'N/A';
  }
  const decimals = Math.abs(value) >= 100 ? 1 : 2;
  return `${value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })} ms`;
}

export type MetricPolarity = 'higher_is_better' | 'lower_is_better' | 'neutral';

export type MetricDeltaTone = 'better' | 'worse' | 'neutral';

export interface MetricDelta {
  readonly text: string;
  readonly tone: MetricDeltaTone;
}

export function classifyMetricDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  polarity: MetricPolarity = 'neutral',
  sameThresholdPct = 1,
): MetricDeltaTone {
  if (
    polarity === 'neutral' ||
    cur === null ||
    cur === undefined ||
    base === null ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur === base
  ) {
    return 'neutral';
  }
  const relPct =
    base !== 0 ? (Math.abs(cur - base) / Math.abs(base)) * 100 : Infinity;
  if (relPct < sameThresholdPct) {
    return 'neutral';
  }
  if (polarity === 'higher_is_better') {
    return cur > base ? 'better' : 'worse';
  }
  return cur < base ? 'better' : 'worse';
}

export function renderMetricDelta(
  delta: MetricDelta | string | undefined,
  toneOverride?: MetricDeltaTone,
  leadingSpace = false,
): m.Children {
  if (delta === undefined) return null;
  const text = typeof delta === 'string' ? delta : delta.text;
  if (text === '') return null;
  const tone =
    toneOverride ?? (typeof delta === 'string' ? 'neutral' : delta.tone);
  const className =
    tone === 'better'
      ? 'pf-pytorch-metric-diff__delta--better'
      : tone === 'worse'
        ? 'pf-pytorch-metric-diff__delta--worse'
        : undefined;
  return m(
    'span.pf-pytorch-metric-diff__delta',
    {className},
    leadingSpace ? ' ' + text : text,
  );
}

export function formatMetricDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  unit: string,
  decimals = 1,
): string | undefined {
  if (
    cur === null ||
    cur === undefined ||
    base === null ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base)
  ) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const diffStr = `${sign}${diff.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}${unit ? ' ' + unit : ''}`;
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${diffStr}) (${pct})`;
}

// A duration in ns with its change from a baseline, as the metric tables
// show it; lower is better.
export function renderDurationWithDelta(
  cur: number,
  base: number | undefined,
  polarity: MetricPolarity = 'lower_is_better',
): m.Children {
  const text = Duration.humanise(BigInt(Math.round(cur)));
  if (base === undefined || !Number.isFinite(base)) return text;
  const diff = cur - base;
  const abs = Duration.humanise(BigInt(Math.round(Math.abs(diff))));
  const diffText = diff === 0 ? '+0s' : `${diff > 0 ? '+' : '-'}${abs}`;
  return m(
    'span.pf-pytorch-metric-diff',
    text,
    renderMetricDelta(
      `(${diffText}) (${formatRelativeDelta(cur, base)})`,
      classifyMetricDelta(cur, base, polarity),
      true,
    ),
  );
}

// A count with its change from a baseline.
export function renderCountWithDelta(
  cur: number,
  base: number | undefined,
): m.Children {
  const text = cur.toLocaleString(undefined, {maximumFractionDigits: 1});
  if (base === undefined || !Number.isFinite(base)) return text;
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  return m(
    'span.pf-pytorch-metric-diff',
    text,
    renderMetricDelta(
      `(${sign}${diff.toLocaleString(undefined, {maximumFractionDigits: 1})}) (${formatRelativeDelta(cur, base)})`,
      'neutral',
      true,
    ),
  );
}

function formatRelativeDelta(cur: number, base: number): string {
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  if (base === 0) return diff === 0 ? '+0%' : `${sign}inf%`;
  return `${sign}${((diff / base) * 100).toFixed(1)}%`;
}

export function buildMetricDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  unit: string,
  decimals = 1,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  const text = formatMetricDelta(cur, base, unit, decimals);
  if (text === undefined) return undefined;
  return {
    text,
    tone: classifyMetricDelta(cur, base, polarity),
  };
}

export function openWorkloadSliceInTimeline(
  trace: Trace,
  wm: WorkloadMetrics,
  fallbackSpanTs = wm.ts,
  fallbackSpanDur = wm.duration,
): void {
  const start = wm.ts;
  const end =
    wm.duration > 0n
      ? Time.add(wm.ts, wm.duration)
      : fallbackSpanDur > 0n
        ? Time.add(fallbackSpanTs, fallbackSpanDur)
        : Time.add(wm.ts, 1_000_000_000n);
  trace.timeline.panSpanIntoView(start, end, {
    align: 'zoom',
    margin: 0.1,
  });
  if (wm.sliceId >= 0) {
    trace.selection.selectSqlEvent('slice', wm.sliceId, {
      scrollToSelection: true,
    });
  }
  navigate(trace, '/viewer');
}

export interface WorkloadHighlightItem {
  readonly label: string;
  readonly value: string;
  readonly icon: string;
  readonly subtitle: string;
  readonly delta?: string;
  readonly deltaTone?: MetricDeltaTone;
}

export function resolveWorkloadAcceleratorCount(
  data?: ProfilerSpanData,
): number | undefined {
  if (!data) return undefined;
  const explicit = data.workloadMetrics?.tpSize;
  if (
    explicit !== null &&
    explicit !== undefined &&
    Number.isFinite(explicit) &&
    explicit > 0
  ) {
    return Math.round(explicit);
  }
  if (data.deviceWork <= 0 || data.acceleratorDevices.length === 0) {
    return undefined;
  }
  const loadedRankCount =
    data.context.ranks.length > 0
      ? data.context.ranks.length
      : (data.span.members?.length ?? data.context.pids?.length ?? 1);
  const worldSize = data.context.worldSize;
  if (worldSize !== undefined && worldSize > 0) {
    if (loadedRankCount >= worldSize) {
      return data.acceleratorDevices.length;
    }
    if (data.acceleratorDevices.length === loadedRankCount) {
      return worldSize;
    }
    return undefined;
  }
  return data.acceleratorDevices.length;
}

function resolveMetricTpgs(
  throughput: number | null | undefined,
  accelCount: number | undefined,
): number | undefined {
  if (
    throughput !== null &&
    throughput !== undefined &&
    Number.isFinite(throughput) &&
    accelCount !== undefined &&
    accelCount > 0
  ) {
    return throughput / accelCount;
  }
  return undefined;
}

function formatTpgsSubtitle(
  description: string,
  accelCount: number | undefined,
  extra?: string,
): string {
  const accelPart =
    accelCount !== undefined && accelCount > 1
      ? `${accelCount.toLocaleString()} accelerators`
      : undefined;
  return [description, accelPart, extra].filter(Boolean).join(' · ');
}

export function buildWorkloadHighlightItems(
  data: ProfilerSpanData,
  baseline?: ProfilerSpanData,
  maxItems = 4,
): ReadonlyArray<WorkloadHighlightItem> {
  const wm = data.workloadMetrics;
  if (!wm) return [];
  const baseWm = baseline?.workloadMetrics;
  const accelCount = resolveWorkloadAcceleratorCount(data);
  const baseAccelCount = resolveWorkloadAcceleratorCount(baseline);
  const outputTpgs = resolveMetricTpgs(wm.outputTokenThroughput, accelCount);
  const baseOutputTpgs = resolveMetricTpgs(
    baseWm?.outputTokenThroughput,
    baseAccelCount,
  );
  const totalTpgs = resolveMetricTpgs(wm.totalTokenThroughput, accelCount);
  const baseTotalTpgs = resolveMetricTpgs(
    baseWm?.totalTokenThroughput,
    baseAccelCount,
  );
  const inputTpgs = resolveMetricTpgs(wm.inputTokenThroughput, accelCount);
  const baseInputTpgs = resolveMetricTpgs(
    baseWm?.inputTokenThroughput,
    baseAccelCount,
  );

  const items: WorkloadHighlightItem[] = [];
  const durationS =
    wm.durationS !== null && wm.durationS !== undefined
      ? wm.durationS
      : wm.duration > 0n
        ? Number(wm.duration) / 1e9
        : undefined;
  const baseDurationS =
    baseWm?.durationS !== null && baseWm?.durationS !== undefined
      ? baseWm.durationS
      : baseWm && baseWm.duration > 0n
        ? Number(baseWm.duration) / 1e9
        : undefined;
  if (durationS !== undefined && Number.isFinite(durationS)) {
    const reqCount =
      wm.successfulRequests !== null && wm.successfulRequests !== undefined
        ? Math.round(wm.successfulRequests)
        : undefined;
    const reqPart =
      reqCount !== undefined
        ? `${reqCount.toLocaleString()} ${reqCount === 1 ? 'request' : 'requests'}`
        : undefined;
    items.push({
      label: 'Workload duration',
      value: `${durationS.toFixed(2)} s`,
      icon: 'timelapse',
      subtitle:
        [reqPart, wm.label].filter(Boolean).join(' · ') ||
        'Measured benchmark window',
      delta: formatMetricDelta(durationS, baseDurationS, 's', 2),
      deltaTone: classifyMetricDelta(
        durationS,
        baseDurationS,
        'lower_is_better',
      ),
    });
  }
  const generatedTokensPart =
    wm.outputTokens !== null && wm.outputTokens !== undefined
      ? `${Math.round(wm.outputTokens).toLocaleString()} generated tokens`
      : undefined;
  if (outputTpgs !== undefined) {
    const totalRatePart =
      accelCount !== undefined &&
      accelCount > 1 &&
      wm.outputTokenThroughput !== null &&
      wm.outputTokenThroughput !== undefined
        ? `${formatThroughput(wm.outputTokenThroughput, 'tok/s')} total`
        : generatedTokensPart;
    items.push({
      label: 'Output TPGS',
      value: formatThroughput(outputTpgs, 'tok/s'),
      icon: 'speed',
      subtitle: formatTpgsSubtitle(
        'Output tokens per accelerator per second',
        accelCount,
        totalRatePart,
      ),
      delta: formatMetricDelta(outputTpgs, baseOutputTpgs, 'tok/s'),
      deltaTone: classifyMetricDelta(
        outputTpgs,
        baseOutputTpgs,
        'higher_is_better',
      ),
    });
  } else if (
    wm.outputTokenThroughput !== null &&
    wm.outputTokenThroughput !== undefined
  ) {
    items.push({
      label: 'Output token throughput',
      value: formatThroughput(wm.outputTokenThroughput, 'tok/s'),
      icon: 'speed',
      subtitle: generatedTokensPart ?? wm.label ?? 'Generated token rate',
      delta: formatMetricDelta(
        wm.outputTokenThroughput,
        baseWm?.outputTokenThroughput,
        'tok/s',
      ),
      deltaTone: classifyMetricDelta(
        wm.outputTokenThroughput,
        baseWm?.outputTokenThroughput,
        'higher_is_better',
      ),
    });
  }
  if (wm.meanTtftMs !== null && wm.meanTtftMs !== undefined) {
    items.push({
      label: 'Mean TTFT',
      value: formatLatencyMs(wm.meanTtftMs),
      icon: 'timer',
      subtitle:
        latencyPercentileSubtitle(wm.medianTtftMs, wm.p99TtftMs) ??
        'Time to first token',
      delta: formatMetricDelta(wm.meanTtftMs, baseWm?.meanTtftMs, 'ms'),
      deltaTone: classifyMetricDelta(
        wm.meanTtftMs,
        baseWm?.meanTtftMs,
        'lower_is_better',
      ),
    });
  }
  if (wm.meanTtitMs !== null && wm.meanTtitMs !== undefined) {
    items.push({
      label: 'Mean TTIT',
      value: formatLatencyMs(wm.meanTtitMs),
      icon: 'timer',
      subtitle:
        latencyPercentileSubtitle(wm.medianTtitMs, wm.p99TtitMs) ??
        'Inter-token latency',
      delta: formatMetricDelta(wm.meanTtitMs, baseWm?.meanTtitMs, 'ms', 2),
      deltaTone: classifyMetricDelta(
        wm.meanTtitMs,
        baseWm?.meanTtitMs,
        'lower_is_better',
      ),
    });
  }
  if (wm.requestThroughput !== null && wm.requestThroughput !== undefined) {
    items.push({
      label: 'Request throughput',
      value: formatThroughput(wm.requestThroughput, 'req/s'),
      icon: 'swap_horiz',
      subtitle:
        wm.successfulRequests !== null && wm.successfulRequests !== undefined
          ? `${Math.round(wm.successfulRequests).toLocaleString()} requests`
          : 'Completed request rate',
      delta: formatMetricDelta(
        wm.requestThroughput,
        baseWm?.requestThroughput,
        'req/s',
        2,
      ),
      deltaTone: classifyMetricDelta(
        wm.requestThroughput,
        baseWm?.requestThroughput,
        'higher_is_better',
      ),
    });
  }
  const totalTokensPart =
    wm.inputTokens !== null &&
    wm.inputTokens !== undefined &&
    wm.outputTokens !== null &&
    wm.outputTokens !== undefined
      ? `${Math.round(wm.inputTokens + wm.outputTokens).toLocaleString()} total tokens`
      : undefined;
  if (totalTpgs !== undefined) {
    items.push({
      label: 'Total TPGS',
      value: formatThroughput(totalTpgs, 'tok/s'),
      icon: 'speed',
      subtitle: formatTpgsSubtitle(
        'Total tokens per accelerator per second',
        accelCount,
        accelCount === 1 ? totalTokensPart : undefined,
      ),
      delta: formatMetricDelta(totalTpgs, baseTotalTpgs, 'tok/s'),
      deltaTone: classifyMetricDelta(
        totalTpgs,
        baseTotalTpgs,
        'higher_is_better',
      ),
    });
  } else if (
    wm.totalTokenThroughput !== null &&
    wm.totalTokenThroughput !== undefined
  ) {
    items.push({
      label: 'Total token throughput',
      value: formatThroughput(wm.totalTokenThroughput, 'tok/s'),
      icon: 'speed',
      subtitle: totalTokensPart ?? 'Input + output token rate',
      delta: formatMetricDelta(
        wm.totalTokenThroughput,
        baseWm?.totalTokenThroughput,
        'tok/s',
      ),
      deltaTone: classifyMetricDelta(
        wm.totalTokenThroughput,
        baseWm?.totalTokenThroughput,
        'higher_is_better',
      ),
    });
  }
  if (wm.meanE2eLatencyMs !== null && wm.meanE2eLatencyMs !== undefined) {
    items.push({
      label: 'Mean E2E latency',
      value: formatLatencyMs(wm.meanE2eLatencyMs),
      icon: 'schedule',
      subtitle:
        latencyPercentileSubtitle(wm.medianE2eLatencyMs, wm.p99E2eLatencyMs) ??
        'End-to-end request latency',
      delta: formatMetricDelta(
        wm.meanE2eLatencyMs,
        baseWm?.meanE2eLatencyMs,
        'ms',
      ),
      deltaTone: classifyMetricDelta(
        wm.meanE2eLatencyMs,
        baseWm?.meanE2eLatencyMs,
        'lower_is_better',
      ),
    });
  }
  const inputTokensPart =
    wm.inputTokens !== null && wm.inputTokens !== undefined
      ? `${Math.round(wm.inputTokens).toLocaleString()} input tokens`
      : undefined;
  if (inputTpgs !== undefined) {
    items.push({
      label: 'Input TPGS',
      value: formatThroughput(inputTpgs, 'tok/s'),
      icon: 'speed',
      subtitle: formatTpgsSubtitle(
        'Input tokens per accelerator per second',
        accelCount,
        accelCount === 1 ? inputTokensPart : undefined,
      ),
      delta: formatMetricDelta(inputTpgs, baseInputTpgs, 'tok/s'),
      deltaTone: classifyMetricDelta(
        inputTpgs,
        baseInputTpgs,
        'higher_is_better',
      ),
    });
  } else if (
    wm.inputTokenThroughput !== null &&
    wm.inputTokenThroughput !== undefined
  ) {
    items.push({
      label: 'Input token throughput',
      value: formatThroughput(wm.inputTokenThroughput, 'tok/s'),
      icon: 'speed',
      subtitle: inputTokensPart ?? 'Prefill token rate',
      delta: formatMetricDelta(
        wm.inputTokenThroughput,
        baseWm?.inputTokenThroughput,
        'tok/s',
      ),
      deltaTone: classifyMetricDelta(
        wm.inputTokenThroughput,
        baseWm?.inputTokenThroughput,
        'higher_is_better',
      ),
    });
  }
  if (wm.samplesPerSecond !== null && wm.samplesPerSecond !== undefined) {
    items.push({
      label: 'Training throughput',
      value: formatThroughput(wm.samplesPerSecond, 'samples/s'),
      icon: 'speed',
      subtitle: wm.label ?? 'Measured training throughput',
      delta: formatMetricDelta(
        wm.samplesPerSecond,
        baseWm?.samplesPerSecond,
        'samples/s',
      ),
      deltaTone: classifyMetricDelta(
        wm.samplesPerSecond,
        baseWm?.samplesPerSecond,
        'higher_is_better',
      ),
    });
  }
  if (
    wm.lastGenerationTokenThroughput !== null &&
    wm.lastGenerationTokenThroughput !== undefined
  ) {
    items.push({
      label: 'Last decode throughput',
      value: formatThroughput(wm.lastGenerationTokenThroughput, 'tok/s'),
      icon: 'speed',
      subtitle: 'Latest decode batch throughput',
      delta: formatMetricDelta(
        wm.lastGenerationTokenThroughput,
        baseWm?.lastGenerationTokenThroughput,
        'tok/s',
      ),
      deltaTone: classifyMetricDelta(
        wm.lastGenerationTokenThroughput,
        baseWm?.lastGenerationTokenThroughput,
        'higher_is_better',
      ),
    });
  }
  return items.slice(0, maxItems);
}

export class WorkloadCard implements m.ClassComponent<{
  trace: Trace;
  data: ProfilerSpanData;
  baseline?: ProfilerSpanData;
}> {
  view({
    attrs: {trace, data, baseline},
  }: m.CVnode<{
    trace: Trace;
    data: ProfilerSpanData;
    baseline?: ProfilerSpanData;
  }>) {
    const wm = data.workloadMetrics;
    const baseWm = baseline?.workloadMetrics;
    if (!wm) {
      return m(
        Card,
        {className: 'pf-pytorch-workload'},
        m('h2', 'Workload metrics'),
        m(
          'p.pf-pytorch-workload__message',
          'No workload metadata metrics found for the selected profiler span.',
        ),
      );
    }

    const throughputBoxes: m.Children[] = [];
    const accelCount = resolveWorkloadAcceleratorCount(data);
    const baseAccelCount = resolveWorkloadAcceleratorCount(baseline);
    const showSeparateAggregate = accelCount === undefined || accelCount > 1;
    const outputTpgs = resolveMetricTpgs(wm.outputTokenThroughput, accelCount);
    const baseOutputTpgs = resolveMetricTpgs(
      baseWm?.outputTokenThroughput,
      baseAccelCount,
    );
    const totalTpgs = resolveMetricTpgs(wm.totalTokenThroughput, accelCount);
    const baseTotalTpgs = resolveMetricTpgs(
      baseWm?.totalTokenThroughput,
      baseAccelCount,
    );
    const inputTpgs = resolveMetricTpgs(wm.inputTokenThroughput, accelCount);
    const baseInputTpgs = resolveMetricTpgs(
      baseWm?.inputTokenThroughput,
      baseAccelCount,
    );
    const generatedTokensPart =
      wm.outputTokens !== null && wm.outputTokens !== undefined
        ? `${Math.round(wm.outputTokens).toLocaleString()} generated tokens`
        : undefined;
    if (
      (showSeparateAggregate || outputTpgs === undefined) &&
      wm.outputTokenThroughput !== null &&
      wm.outputTokenThroughput !== undefined
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Output token throughput',
          formatThroughput(wm.outputTokenThroughput, 'tok/s'),
          generatedTokensPart,
          buildMetricDelta(
            wm.outputTokenThroughput,
            baseWm?.outputTokenThroughput,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (outputTpgs !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Output TPGS',
          formatThroughput(outputTpgs, 'tok/s'),
          formatTpgsSubtitle(
            'Output tokens per accelerator per second',
            accelCount,
            !showSeparateAggregate ? generatedTokensPart : undefined,
          ),
          buildMetricDelta(
            outputTpgs,
            baseOutputTpgs,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    const totalTokensPart =
      wm.inputTokens !== null &&
      wm.inputTokens !== undefined &&
      wm.outputTokens !== null &&
      wm.outputTokens !== undefined
        ? `${Math.round(wm.inputTokens + wm.outputTokens).toLocaleString()} total tokens`
        : undefined;
    if (
      (showSeparateAggregate || totalTpgs === undefined) &&
      wm.totalTokenThroughput !== null &&
      wm.totalTokenThroughput !== undefined
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Total token throughput',
          formatThroughput(wm.totalTokenThroughput, 'tok/s'),
          totalTokensPart,
          buildMetricDelta(
            wm.totalTokenThroughput,
            baseWm?.totalTokenThroughput,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (totalTpgs !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Total TPGS',
          formatThroughput(totalTpgs, 'tok/s'),
          formatTpgsSubtitle(
            'Total tokens per accelerator per second',
            accelCount,
            !showSeparateAggregate ? totalTokensPart : undefined,
          ),
          buildMetricDelta(
            totalTpgs,
            baseTotalTpgs,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    const inputTokensPart =
      wm.inputTokens !== null && wm.inputTokens !== undefined
        ? `${Math.round(wm.inputTokens).toLocaleString()} input tokens`
        : undefined;
    if (
      (showSeparateAggregate || inputTpgs === undefined) &&
      wm.inputTokenThroughput !== null &&
      wm.inputTokenThroughput !== undefined
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Input token throughput',
          formatThroughput(wm.inputTokenThroughput, 'tok/s'),
          inputTokensPart,
          buildMetricDelta(
            wm.inputTokenThroughput,
            baseWm?.inputTokenThroughput,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (inputTpgs !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Input TPGS',
          formatThroughput(inputTpgs, 'tok/s'),
          formatTpgsSubtitle(
            'Input tokens per accelerator per second',
            accelCount,
            !showSeparateAggregate ? inputTokensPart : undefined,
          ),
          buildMetricDelta(
            inputTpgs,
            baseInputTpgs,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (wm.requestThroughput !== null && wm.requestThroughput !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Request throughput',
          formatThroughput(wm.requestThroughput, 'req/s'),
          wm.successfulRequests !== null && wm.successfulRequests !== undefined
            ? `${Math.round(wm.successfulRequests).toLocaleString()} successful requests`
            : undefined,
          buildMetricDelta(
            wm.requestThroughput,
            baseWm?.requestThroughput,
            'req/s',
            2,
            'higher_is_better',
          ),
        ),
      );
    }
    if (
      wm.lastGenerationTokenThroughput !== null &&
      wm.lastGenerationTokenThroughput !== undefined
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Last generation throughput',
          formatThroughput(wm.lastGenerationTokenThroughput, 'tok/s'),
          undefined,
          buildMetricDelta(
            wm.lastGenerationTokenThroughput,
            baseWm?.lastGenerationTokenThroughput,
            'tok/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (wm.samplesPerSecond !== null && wm.samplesPerSecond !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Training throughput',
          formatThroughput(wm.samplesPerSecond, 'samples/s'),
          undefined,
          buildMetricDelta(
            wm.samplesPerSecond,
            baseWm?.samplesPerSecond,
            'samples/s',
            1,
            'higher_is_better',
          ),
        ),
      );
    }
    if (wm.durationS !== null && wm.durationS !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Benchmark duration',
          `${wm.durationS.toFixed(2)} s`,
          undefined,
          buildMetricDelta(
            wm.durationS,
            baseWm?.durationS,
            's',
            2,
            'lower_is_better',
          ),
        ),
      );
    }
    if (wm.successfulRequests !== null && wm.successfulRequests !== undefined) {
      throughputBoxes.push(
        workloadMetricBox(
          'Successful requests',
          Math.round(wm.successfulRequests).toLocaleString(),
          undefined,
          buildMetricDelta(
            wm.successfulRequests,
            baseWm?.successfulRequests,
            '',
            0,
            'neutral',
          ),
        ),
      );
    }
    if (
      wm.batchSize !== null &&
      wm.batchSize !== undefined &&
      Number.isFinite(wm.batchSize) &&
      wm.batchSize >= 1
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Batch size',
          Math.round(wm.batchSize).toLocaleString(),
          'Configured batch size (bs)',
          buildMetricDelta(wm.batchSize, baseWm?.batchSize, '', 0, 'neutral'),
        ),
      );
    }
    if (
      wm.maxConcurrency !== null &&
      wm.maxConcurrency !== undefined &&
      Number.isFinite(wm.maxConcurrency) &&
      wm.maxConcurrency >= 1
    ) {
      throughputBoxes.push(
        workloadMetricBox(
          'Concurrency',
          Math.round(wm.maxConcurrency).toLocaleString(),
          'Max concurrent requests (C)',
          buildMetricDelta(
            wm.maxConcurrency,
            baseWm?.maxConcurrency,
            '',
            0,
            'neutral',
          ),
        ),
      );
    }
    if (
      wm.inputTokens !== null &&
      wm.inputTokens !== undefined &&
      wm.outputTokens !== null &&
      wm.outputTokens !== undefined
    ) {
      const totalTokens = wm.inputTokens + wm.outputTokens;
      const baseTotalTokens =
        baseWm?.inputTokens !== null &&
        baseWm?.inputTokens !== undefined &&
        baseWm?.outputTokens !== null &&
        baseWm?.outputTokens !== undefined
          ? baseWm.inputTokens + baseWm.outputTokens
          : undefined;
      throughputBoxes.push(
        workloadMetricBox(
          'Total tokens',
          Math.round(totalTokens).toLocaleString(),
          `${Math.round(wm.inputTokens).toLocaleString()} input · ${Math.round(wm.outputTokens).toLocaleString()} generated`,
          buildMetricDelta(totalTokens, baseTotalTokens, '', 0, 'neutral'),
        ),
      );
    }

    const latencyRows = buildLatencyRows(wm, baseWm);

    return m(
      Card,
      {className: 'pf-pytorch-workload pf-pytorch-workload-detail'},
      m(
        'header.pf-pytorch-overview__card-heading',
        m('h2', 'Workload performance'),
        wm.sliceId >= 0 &&
          m(Button, {
            label: 'Inspect in timeline',
            icon: 'open_in_new',
            variant: ButtonVariant.Outlined,
            onclick: () =>
              openWorkloadSliceInTimeline(
                trace,
                wm,
                data.span.ts,
                data.span.duration,
              ),
          }),
      ),
      m(
        'p.pf-pytorch-workload__message',
        'High-level workload metrics from the Workload Spans track tied to this profiler span. Select "Inspect in timeline" to view the raw debug arguments on the Profile slice.',
      ),
      throughputBoxes.length > 0 &&
        m('dl.pf-pytorch-workload__metrics', throughputBoxes),
      latencyRows.length > 0 && [
        m('h3.pf-pytorch-subheading', 'Latency breakdown'),
        wm.latencyBasis && m('p.pf-pytorch-workload__message', wm.latencyBasis),
        m(
          '.pf-pytorch-workload-table-wrap',
          m(
            'table.pf-pytorch-session-table',
            m(
              'thead',
              m(
                'tr',
                m('th', {'data-label': 'Stage'}, 'Stage'),
                m('th', {'data-label': 'Mean'}, 'Mean'),
                m('th', {'data-label': 'Median'}, 'Median'),
                m('th', {'data-label': 'Std'}, 'Std'),
                m('th', {'data-label': 'P90'}, 'P90'),
                m('th', {'data-label': 'P95'}, 'P95'),
                m('th', {'data-label': 'P99'}, 'P99'),
                m('th', {'data-label': 'Max'}, 'Max'),
              ),
            ),
            m(
              'tbody',
              latencyRows.map((row) =>
                m(
                  'tr.pf-pytorch-session-row',
                  {key: row.label},
                  m('td', {'data-label': 'Stage'}, m('strong', row.label)),
                  m(
                    'td',
                    {'data-label': 'Mean'},
                    renderLatencyCell(row.mean, row.baseMean),
                  ),
                  m(
                    'td',
                    {'data-label': 'Median'},
                    renderLatencyCell(row.median, row.baseMedian),
                  ),
                  m('td', {'data-label': 'Std'}, formatLatencyCell(row.std)),
                  m(
                    'td',
                    {'data-label': 'P90'},
                    renderLatencyCell(row.p90, row.baseP90),
                  ),
                  m(
                    'td',
                    {'data-label': 'P95'},
                    renderLatencyCell(row.p95, row.baseP95),
                  ),
                  m(
                    'td',
                    {'data-label': 'P99'},
                    renderLatencyCell(row.p99, row.baseP99),
                  ),
                  m(
                    'td',
                    {'data-label': 'Max'},
                    renderLatencyCell(row.max, row.baseMax),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
      m(
        'dl.pf-pytorch-context',
        ...(wm.engine
          ? [metric('Engine', formatWorkloadEngine(wm.engine)!)]
          : []),
        ...(wm.batchSize !== null &&
        wm.batchSize !== undefined &&
        Number.isFinite(wm.batchSize) &&
        wm.batchSize >= 1
          ? [metric('Batch size', Math.round(wm.batchSize).toLocaleString())]
          : []),
        ...(wm.maxConcurrency !== null &&
        wm.maxConcurrency !== undefined &&
        Number.isFinite(wm.maxConcurrency) &&
        wm.maxConcurrency >= 1
          ? [
              metric(
                'Concurrency',
                Math.round(wm.maxConcurrency).toLocaleString(),
              ),
            ]
          : []),
        ...(wm.label ? [metric('Workload label', wm.label)] : []),
        ...(wm.metricBasis ? [metric('Metric basis', wm.metricBasis)] : []),
        ...(wm.timestampBasis
          ? [metric('Timestamp basis', wm.timestampBasis)]
          : []),
      ),
    );
  }
}

interface LatencyRow {
  readonly label: string;
  readonly mean?: number | null;
  readonly median?: number | null;
  readonly std?: number | null;
  readonly p90?: number | null;
  readonly p95?: number | null;
  readonly p99?: number | null;
  readonly max?: number | null;
  readonly baseMean?: number | null;
  readonly baseMedian?: number | null;
  readonly baseP90?: number | null;
  readonly baseP95?: number | null;
  readonly baseP99?: number | null;
  readonly baseMax?: number | null;
}

function buildLatencyRows(
  wm: WorkloadMetrics,
  baseWm?: WorkloadMetrics,
): LatencyRow[] {
  const rows: LatencyRow[] = [];
  if (
    wm.meanTtftMs !== null ||
    wm.medianTtftMs !== null ||
    wm.p90TtftMs !== null ||
    wm.p99TtftMs !== null
  ) {
    if (
      wm.meanTtftMs !== undefined ||
      wm.medianTtftMs !== undefined ||
      wm.p90TtftMs !== undefined ||
      wm.p99TtftMs !== undefined
    ) {
      rows.push({
        label: 'Time to first token (TTFT)',
        mean: wm.meanTtftMs,
        median: wm.medianTtftMs,
        std: wm.stdTtftMs,
        p90: wm.p90TtftMs,
        p95: wm.p95TtftMs,
        p99: wm.p99TtftMs,
        baseMean: baseWm?.meanTtftMs,
        baseMedian: baseWm?.medianTtftMs,
        baseP90: baseWm?.p90TtftMs,
        baseP95: baseWm?.p95TtftMs,
        baseP99: baseWm?.p99TtftMs,
      });
    }
  }
  if (
    wm.meanTtitMs !== null ||
    wm.medianTtitMs !== null ||
    wm.p90TtitMs !== null ||
    wm.p99TtitMs !== null ||
    wm.maxTtitMs !== null
  ) {
    if (
      wm.meanTtitMs !== undefined ||
      wm.medianTtitMs !== undefined ||
      wm.p90TtitMs !== undefined ||
      wm.p99TtitMs !== undefined ||
      wm.maxTtitMs !== undefined
    ) {
      rows.push({
        label: 'Inter-token latency (TTIT)',
        mean: wm.meanTtitMs,
        median: wm.medianTtitMs,
        std: wm.stdTtitMs,
        p90: wm.p90TtitMs,
        p95: wm.p95TtitMs,
        p99: wm.p99TtitMs,
        max: wm.maxTtitMs,
        baseMean: baseWm?.meanTtitMs,
        baseMedian: baseWm?.medianTtitMs,
        baseP90: baseWm?.p90TtitMs,
        baseP95: baseWm?.p95TtitMs,
        baseP99: baseWm?.p99TtitMs,
        baseMax: baseWm?.maxTtitMs,
      });
    }
  }
  if (
    wm.meanE2eLatencyMs !== null ||
    wm.medianE2eLatencyMs !== null ||
    wm.p90E2eLatencyMs !== null ||
    wm.p99E2eLatencyMs !== null
  ) {
    if (
      wm.meanE2eLatencyMs !== undefined ||
      wm.medianE2eLatencyMs !== undefined ||
      wm.p90E2eLatencyMs !== undefined ||
      wm.p99E2eLatencyMs !== undefined
    ) {
      rows.push({
        label: 'End-to-end latency (E2E)',
        mean: wm.meanE2eLatencyMs,
        median: wm.medianE2eLatencyMs,
        std: wm.stdE2eLatencyMs,
        p90: wm.p90E2eLatencyMs,
        p95: wm.p95E2eLatencyMs,
        p99: wm.p99E2eLatencyMs,
        baseMean: baseWm?.meanE2eLatencyMs,
        baseMedian: baseWm?.medianE2eLatencyMs,
        baseP90: baseWm?.p90E2eLatencyMs,
        baseP95: baseWm?.p95E2eLatencyMs,
        baseP99: baseWm?.p99E2eLatencyMs,
      });
    }
  }
  return rows;
}

function formatLatencyCell(v: number | null | undefined): string {
  return v !== null && v !== undefined && Number.isFinite(v)
    ? formatLatencyMs(v)
    : '—';
}

function renderLatencyCell(
  v: number | null | undefined,
  base?: number | null,
): m.Children {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const delta = buildMetricDelta(
    v,
    base,
    'ms',
    v >= 100 ? 1 : 2,
    'lower_is_better',
  );
  return [formatLatencyMs(v), renderMetricDelta(delta, undefined, true)];
}

function latencyPercentileSubtitle(
  median: number | null | undefined,
  p99: number | null | undefined,
): string | undefined {
  const parts: string[] = [];
  if (median !== null && median !== undefined && Number.isFinite(median)) {
    parts.push(`Median ${formatLatencyMs(median)}`);
  }
  if (p99 !== null && p99 !== undefined && Number.isFinite(p99)) {
    parts.push(`P99 ${formatLatencyMs(p99)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function workloadMetricBox(
  label: string,
  value: string,
  subtitle?: string,
  delta?: MetricDelta | string,
): m.Children {
  return m(
    'div',
    m('dt', label),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', value),
        renderMetricDelta(delta),
      ),
      subtitle !== undefined &&
        m(
          '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
          m('span.pf-pytorch-metric-box__sub', subtitle),
        ),
    ),
  );
}

function metric(label: string, value: string): m.Children {
  return m('div', m('dt', label), m('dd', value));
}

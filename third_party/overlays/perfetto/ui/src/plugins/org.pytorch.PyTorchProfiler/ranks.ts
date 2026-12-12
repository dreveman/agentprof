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
import {Duration, type duration} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button, ButtonVariant} from '../../widgets/button';
import {computeDurationStats, type RankSummary} from './overview_data';
import {
  detectAcceleratorVendor,
  renderAcceleratorVendorIcon,
} from './accelerator_presentation';
import {
  classifyMetricDelta,
  renderMetricDelta,
  type MetricPolarity,
} from './workload';
import {
  intervalPosition,
  renderNameWithTimelineLink,
  sessionFact,
  shareBar,
} from './waterfall';

type RankSortColumn =
  | 'rank'
  | 'device'
  | 'stepTime'
  | 'computeTime'
  | 'collectiveTime'
  | 'busy'
  | 'window';

export interface RankSummaryTableAttrs {
  readonly trace: Trace;
  readonly ranks: ReadonlyArray<RankSummary>;
  readonly spanDuration: duration;
  readonly apis?: ReadonlyArray<string>;
  readonly baselineRank?: RankSummary;
  readonly onSetBaseline?: (rank: RankSummary | undefined) => void;
}

function formatRankDurationDelta(cur: duration, base: duration): string {
  const diff = cur - base;
  const absDiff = diff < 0n ? -diff : diff;
  const diffStr =
    diff === 0n
      ? '+0s'
      : `${diff > 0n ? '+' : '-'}${Duration.humanise(absDiff)}`;
  const pctSign = diff >= 0n ? '+' : '';
  const pct =
    base === 0n
      ? diff === 0n
        ? '+0%'
        : `${pctSign}inf%`
      : `${pctSign}${((Number(diff) / Number(base)) * 100).toFixed(1)}%`;
  return `(${diffStr}) (${pct})`;
}

function formatRankCountDelta(cur: number, base: number): string {
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${sign}${diff.toLocaleString()}) (${pct})`;
}

function renderRankDeltaBadge(
  cur: duration,
  base: duration,
  polarity: MetricPolarity = 'lower_is_better',
): m.Children {
  const tone = classifyMetricDelta(Number(cur), Number(base), polarity);
  const className =
    tone === 'better'
      ? 'pf-pytorch-rank-delta--better'
      : tone === 'worse'
        ? 'pf-pytorch-rank-delta--worse'
        : undefined;
  return m(
    'span.pf-pytorch-rank-delta',
    {className},
    formatRankDurationDelta(cur, base),
  );
}

function renderDurationWithDelta(
  cur: duration,
  base?: duration,
  polarity: MetricPolarity = 'lower_is_better',
): m.Children {
  const formatted = Duration.humanise(cur);
  if (base === undefined) return formatted;
  return m(
    'span.pf-pytorch-metric-diff',
    formatted,
    renderMetricDelta(
      formatRankDurationDelta(cur, base),
      classifyMetricDelta(Number(cur), Number(base), polarity),
      true,
    ),
  );
}

function renderCountWithDelta(cur: number, base?: number): m.Children {
  const formatted = cur.toLocaleString();
  if (base === undefined) return formatted;
  return m(
    'span.pf-pytorch-metric-diff',
    formatted,
    m(
      'span.pf-pytorch-metric-diff__delta',
      ` ${formatRankCountDelta(cur, base)}`,
    ),
  );
}

function rankPrimaryTime(r: RankSummary): duration {
  return r.stepTime > 0n ? r.stepTime : r.activeDuration;
}

function deviceLabel(r: RankSummary, totalRanks: number): string {
  if (r.ugpu === null && r.deviceIndex === null && !r.deviceName) {
    return 'CPU';
  }
  const base = r.deviceName ?? r.deviceVendor ?? 'Accelerator';
  const idx = r.deviceIndex ?? r.ugpu ?? r.rank;
  return totalRanks > 1 ? `${base} #${idx}` : base;
}

function renderActivityWindow(
  activeDuration: duration,
  bins: ReadonlyArray<number>,
): m.Children {
  return m(
    '.pf-pytorch-window-cell',
    m('span.pf-pytorch-window-cell__value', Duration.humanise(activeDuration)),
    bins.length > 0 &&
      m(
        '.pf-pytorch-spark',
        {
          'role': 'img',
          'aria-label':
            'Measured rank activity across 48 equal time buckets of the shared multi-rank window',
          'title':
            'Activity across 48 equal time buckets of the shared multi-rank window',
        },
        bins.map((fraction) =>
          m('.pf-pytorch-spark__bar', {
            style: {
              height: `${Math.max(4, Math.min(1, Math.max(0, fraction)) * 100).toFixed(1)}%`,
            },
          }),
        ),
      ),
  );
}

export class RankSummaryTable implements m.ClassComponent<RankSummaryTableAttrs> {
  private readonly expandedRanks = new Set<number>();
  private localBaseline?: RankSummary;
  private sortColumn: RankSortColumn = 'rank';
  private sortDirection: 'asc' | 'desc' = 'asc';

  private toggleSort(column: RankSortColumn) {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection =
        column === 'rank' || column === 'device' ? 'asc' : 'desc';
    }
  }

  private sortRanks(
    ranks: ReadonlyArray<RankSummary>,
    totalRanks: number,
  ): RankSummary[] {
    const dir = this.sortDirection === 'asc' ? 1 : -1;
    return [...ranks].sort((a, b) => {
      let cmp = 0;
      switch (this.sortColumn) {
        case 'rank':
          cmp = a.rank - b.rank;
          break;
        case 'device':
          cmp = deviceLabel(a, totalRanks).localeCompare(
            deviceLabel(b, totalRanks),
          );
          break;
        case 'stepTime': {
          const ta = rankPrimaryTime(a);
          const tb = rankPrimaryTime(b);
          cmp = ta < tb ? -1 : ta > tb ? 1 : 0;
          break;
        }
        case 'computeTime':
          cmp =
            a.computeKernelTime < b.computeKernelTime
              ? -1
              : a.computeKernelTime > b.computeKernelTime
                ? 1
                : 0;
          break;
        case 'collectiveTime':
          cmp =
            a.collectiveKernelTime < b.collectiveKernelTime
              ? -1
              : a.collectiveKernelTime > b.collectiveKernelTime
                ? 1
                : 0;
          break;
        case 'busy':
          cmp =
            a.deviceBusyTime < b.deviceBusyTime
              ? -1
              : a.deviceBusyTime > b.deviceBusyTime
                ? 1
                : 0;
          break;
        case 'window':
          cmp =
            a.activeDuration < b.activeDuration
              ? -1
              : a.activeDuration > b.activeDuration
                ? 1
                : 0;
          break;
      }
      return cmp !== 0 ? cmp * dir : a.rank - b.rank;
    });
  }

  private renderStepTimeline(trace: Trace, r: RankSummary): m.Children {
    if (r.steps.length === 0) return null;
    const origin = BigInt(r.activeStart);
    const limit =
      BigInt(r.activeEnd) > origin
        ? BigInt(r.activeEnd)
        : origin + BigInt(r.activeDuration);
    return m(
      '.pf-pytorch-waterfall',
      m(
        '.pf-pytorch-waterfall__header',
        m('h3.pf-pytorch-subheading', `Rank ${r.rank} step & phase timeline`),
        m(
          'span.pf-pytorch-waterfall__window',
          `${Duration.humanise(limit - origin)} active window`,
        ),
      ),
      m(
        '.pf-pytorch-waterfall__axis',
        m('span', '0'),
        m('span', Duration.humanise(limit - origin)),
      ),
      r.steps.map((step, idx) => {
        const isStepMarker = step.name.startsWith('ProfilerStep#');
        const start = BigInt(step.ts);
        const end = start + BigInt(step.duration);
        const pos = intervalPosition(start, end, origin, limit);
        const displayName = isStepMarker
          ? 'Step ' + step.name.slice('ProfilerStep#'.length)
          : step.name;
        return m(
          '.pf-pytorch-waterfall__row',
          {key: `${step.id}:${idx}`},
          m(
            '.pf-pytorch-waterfall__label',
            {style: {paddingLeft: isStepMarker ? '0px' : '14px'}},
            renderNameWithTimelineLink({
              trace,
              name: displayName,
              icon: isStepMarker ? 'format_list_numbered' : 'segment',
              detailTitle: `${displayName}: ${Duration.humanise(step.duration)}`,
              onOpenDetail: () => {},
              sampleId: step.id,
              sampleTs: step.ts,
              sampleDuration: step.duration,
            }),
          ),
          m(
            '.pf-pytorch-waterfall__track',
            {
              'role': 'img',
              'aria-label': `${displayName}: ${Duration.humanise(step.duration)}`,
              'title': `${displayName}: ${Duration.humanise(step.duration)}`,
            },
            m('.pf-pytorch-waterfall__bar', {
              className: isStepMarker
                ? 'pf-pytorch-waterfall__bar--function'
                : 'pf-pytorch-waterfall__bar--operator',
              style: {left: `${pos.left}%`, width: `${pos.width}%`},
            }),
          ),
          m(
            'span.pf-pytorch-waterfall__duration',
            Duration.humanise(step.duration),
          ),
        );
      }),
    );
  }

  view({
    attrs: {trace, ranks, spanDuration, apis = [], baselineRank, onSetBaseline},
  }: m.CVnode<RankSummaryTableAttrs>) {
    if (ranks.length <= 1) return null;
    const activeBaseline =
      baselineRank !== undefined ? baselineRank : this.localBaseline;
    const setBaseline = (next: RankSummary | undefined) => {
      if (onSetBaseline) {
        onSetBaseline(next);
      } else {
        this.localBaseline = next;
      }
    };
    const hasSteps = ranks.some((r) => r.stepTime > 0n);
    const firstRank = ranks[0];
    if (firstRank === undefined) return null;
    let fastestRank = firstRank;
    let slowestRank = firstRank;
    for (const r of ranks) {
      if (rankPrimaryTime(r) < rankPrimaryTime(fastestRank)) fastestRank = r;
      if (rankPrimaryTime(r) > rankPrimaryTime(slowestRank)) slowestRank = r;
    }
    const fastestTime = rankPrimaryTime(fastestRank);
    const slowestTime = rankPrimaryTime(slowestRank);
    const hasStraggler = slowestTime > fastestTime;

    const sorted = this.sortRanks(ranks, ranks.length);
    const columns: Array<[string, string]> = [
      ['rank', 'Rank'],
      ['device', 'Accelerator'],
      ['stepTime', hasSteps ? 'Step time' : 'Active time'],
      ['computeTime', 'Compute kernels'],
      ['collectiveTime', 'Collective kernels'],
      ['busy', 'Device busy'],
      ['window', 'Activity window'],
      ['expand', ''],
    ];

    return m(
      '.pf-pytorch-ranks',
      activeBaseline &&
        m(
          '.pf-pytorch-baseline-banner',
          m('span.pf-pytorch-baseline-banner__swatch'),
          m(
            'span.pf-pytorch-baseline-banner__text',
            'Baseline rank: ',
            `Rank ${activeBaseline.rank} (${deviceLabel(activeBaseline, ranks.length)})`,
          ),
          m(Button, {
            label: 'Clear baseline',
            icon: 'close',
            compact: true,
            variant: ButtonVariant.Outlined,
            onclick: () => setBaseline(undefined),
          }),
        ),
      m(
        'table.pf-pytorch-session-table.pf-pytorch-ranks-table',
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              if (key === 'expand') {
                return m('th', {'aria-label': 'Expand rank'});
              }
              const col = key as RankSortColumn;
              const active = this.sortColumn === col;
              return m(
                'th.pf-pytorch-sortable',
                {
                  'data-label': label,
                  'className': active
                    ? 'pf-pytorch-sortable--active'
                    : undefined,
                  'aria-sort': active
                    ? this.sortDirection === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none',
                  'tabindex': 0,
                  'title': 'Sort by ' + label.toLowerCase(),
                  'onclick': () => this.toggleSort(col),
                  'onkeydown': (e: KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      this.toggleSort(col);
                    }
                  },
                },
                m('span.pf-pytorch-sortable__label', label),
              );
            }),
          ),
        ),
        m(
          'tbody',
          sorted.flatMap((r) => {
            const isExpanded = this.expandedRanks.has(r.rank);
            const isBaseline = activeBaseline?.rank === r.rank;
            const compareBase =
              activeBaseline && !isBaseline ? activeBaseline : undefined;
            const toggle = () => {
              if (this.expandedRanks.has(r.rank)) {
                this.expandedRanks.delete(r.rank);
              } else {
                this.expandedRanks.add(r.rank);
              }
            };
            const primaryTime = rankPrimaryTime(r);
            const delta =
              primaryTime > fastestTime ? primaryTime - fastestTime : 0n;
            const isStraggler = hasStraggler && r.rank === slowestRank.rank;
            const devName = deviceLabel(r, ranks.length);
            const vendor = detectAcceleratorVendor(
              `${r.deviceVendor ?? ''} ${r.deviceName ?? ''}`,
              apis,
            );
            const commPct =
              r.kernelTime > 0n
                ? (
                    (Number(r.collectiveKernelTime) / Number(r.kernelTime)) *
                    100
                  ).toFixed(1)
                : '0.0';

            const stepStats = computeDurationStats(
              r.steps.map((s) => s.duration),
            );
            const baseStepStats = compareBase
              ? computeDurationStats(compareBase.steps.map((s) => s.duration))
              : undefined;

            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-rank-row',
                {
                  key: `rank-${r.rank}`,
                  className: [
                    isExpanded ? 'pf-pytorch-session-row--expanded' : '',
                    isBaseline ? 'pf-pytorch-session-row--baseline' : '',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  onclick: toggle,
                },
                m(
                  'td.pf-pytorch-session-name.pf-pytorch-rank-row__name',
                  {'data-label': 'Rank'},
                  m(
                    '.pf-pytorch-rank-title',
                    renderNameWithTimelineLink({
                      trace,
                      name: `Rank ${r.rank}`,
                      detailTitle: `Inspect Rank ${r.rank} details`,
                      onOpenDetail: toggle,
                      sampleId: r.spanId,
                      sampleTs: r.activeStart,
                      sampleDuration: r.activeDuration,
                    }),
                    isStraggler &&
                      m(
                        'span.pf-pytorch-rank-badge.pf-pytorch-rank-badge--straggler',
                        {
                          title: `Slowest rank (+${Duration.humanise(delta)} vs Rank ${fastestRank.rank})`,
                        },
                        'Straggler',
                      ),
                  ),
                ),
                m(
                  'td.pf-pytorch-rank-row__device',
                  {'data-label': 'Accelerator'},
                  r.ugpu === null && r.deviceIndex === null && !r.deviceName
                    ? 'CPU'
                    : m(
                        '.pf-pytorch-accelerator-chip',
                        renderAcceleratorVendorIcon(vendor),
                        m('span.pf-pytorch-accelerator-chip__name', devName),
                      ),
                ),
                m(
                  'td',
                  {'data-label': hasSteps ? 'Step time' : 'Active time'},
                  m(
                    '.pf-pytorch-rank-step-time',
                    m('span', Duration.humanise(primaryTime)),
                    compareBase
                      ? renderRankDeltaBadge(
                          primaryTime,
                          rankPrimaryTime(compareBase),
                        )
                      : m(
                          'span.pf-pytorch-rank-delta',
                          delta > 0n
                            ? `+${Duration.humanise(delta)}`
                            : 'fastest',
                        ),
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Compute kernels'},
                  compareBase
                    ? m(
                        '.pf-pytorch-rank-step-time',
                        m('span', Duration.humanise(r.computeKernelTime)),
                        renderRankDeltaBadge(
                          r.computeKernelTime,
                          compareBase.computeKernelTime,
                        ),
                      )
                    : Duration.humanise(r.computeKernelTime),
                ),
                m(
                  'td',
                  {'data-label': 'Collective kernels'},
                  m(
                    '.pf-pytorch-rank-step-time',
                    m('span', Duration.humanise(r.collectiveKernelTime)),
                    compareBase
                      ? renderRankDeltaBadge(
                          r.collectiveKernelTime,
                          compareBase.collectiveKernelTime,
                        )
                      : r.kernelTime > 0n &&
                          m(
                            'span.pf-pytorch-rank-delta',
                            `${commPct}% of device`,
                          ),
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Device busy'},
                  shareBar(
                    r.deviceBusyTime,
                    spanDuration,
                    `${Duration.humanise(r.deviceBusyTime)} active in profile`,
                    compareBase?.deviceBusyTime,
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Activity window'},
                  renderActivityWindow(r.activeDuration, r.activityBins),
                ),
                m(
                  'td',
                  {'data-label': ''},
                  m(Button, {
                    'icon': isExpanded ? 'expand_less' : 'expand_more',
                    'aria-label': `${isExpanded ? 'Hide' : 'Show'} details for Rank ${r.rank}`,
                    'aria-expanded': String(isExpanded),
                    'title': `${isExpanded ? 'Hide' : 'Show'} details for Rank ${r.rank}`,
                    'compact': true,
                    'variant': ButtonVariant.Minimal,
                    'onclick': (e: MouseEvent) => {
                      e.stopPropagation();
                      toggle();
                    },
                  }),
                ),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-rank-expanded',
                      {key: `rank-${r.rank}:expanded`},
                      m(
                        'td',
                        {colSpan: columns.length},
                        m(
                          '.pf-pytorch-kernel-detail-toolbar',
                          m(Button, {
                            label: isBaseline
                              ? 'Clear baseline'
                              : 'Set as baseline',
                            icon: 'compare_arrows',
                            compact: true,
                            active: isBaseline,
                            variant: ButtonVariant.Outlined,
                            onclick: (e: MouseEvent) => {
                              e.stopPropagation();
                              setBaseline(isBaseline ? undefined : r);
                            },
                          }),
                          compareBase &&
                            m(
                              'span.pf-pytorch-workload__message.pf-pytorch-kernel-detail-toolbar__compare',
                              'Comparing metrics against baseline: ',
                              `Rank ${compareBase.rank}`,
                            ),
                        ),
                        m(
                          '.pf-pytorch-session-details',
                          sessionFact(
                            'Rank',
                            isStraggler
                              ? `Rank ${r.rank} · Straggler (+${Duration.humanise(delta)} vs Rank ${fastestRank.rank})`
                              : `Rank ${r.rank}`,
                          ),
                          sessionFact(
                            'Process',
                            r.pid !== null ? `PID ${r.pid}` : 'Not recorded',
                          ),
                          sessionFact('Accelerator', devName),
                          sessionFact(
                            'Profiled steps',
                            r.stepCount > 0
                              ? m(
                                  'span.pf-pytorch-metric-diff',
                                  `${r.stepCount.toLocaleString()} (${Duration.humanise(r.stepTime / BigInt(r.stepCount))} mean)`,
                                  compareBase &&
                                    compareBase.stepCount > 0 &&
                                    renderMetricDelta(
                                      formatRankDurationDelta(
                                        r.stepTime / BigInt(r.stepCount),
                                        compareBase.stepTime /
                                          BigInt(compareBase.stepCount),
                                      ),
                                      classifyMetricDelta(
                                        Number(
                                          r.stepTime / BigInt(r.stepCount),
                                        ),
                                        Number(
                                          compareBase.stepTime /
                                            BigInt(compareBase.stepCount),
                                        ),
                                        'lower_is_better',
                                      ),
                                      true,
                                    ),
                                )
                              : 'Unstepped',
                          ),
                          ...(stepStats && r.steps.length > 1
                            ? [
                                sessionFact(
                                  'Step median (P50)',
                                  renderDurationWithDelta(
                                    stepStats.p50,
                                    baseStepStats?.p50,
                                  ),
                                ),
                                sessionFact(
                                  'Step P90',
                                  renderDurationWithDelta(
                                    stepStats.p90,
                                    baseStepStats?.p90,
                                  ),
                                ),
                                sessionFact(
                                  'Step P95',
                                  renderDurationWithDelta(
                                    stepStats.p95,
                                    baseStepStats?.p95,
                                  ),
                                ),
                                sessionFact(
                                  'Step P99',
                                  renderDurationWithDelta(
                                    stepStats.p99,
                                    baseStepStats?.p99,
                                  ),
                                ),
                              ]
                            : []),
                          sessionFact(
                            hasSteps ? 'Total step time' : 'Active time',
                            compareBase
                              ? renderDurationWithDelta(
                                  primaryTime,
                                  rankPrimaryTime(compareBase),
                                )
                              : delta > 0n
                                ? `${Duration.humanise(primaryTime)} (+${Duration.humanise(delta)} vs Rank ${fastestRank.rank})`
                                : `${Duration.humanise(primaryTime)} (fastest)`,
                          ),
                          sessionFact(
                            'Compute kernel time',
                            renderDurationWithDelta(
                              r.computeKernelTime,
                              compareBase?.computeKernelTime,
                            ),
                          ),
                          sessionFact(
                            'Collective kernel time',
                            m(
                              'span.pf-pytorch-metric-diff',
                              `${Duration.humanise(r.collectiveKernelTime)} (${commPct}% of kernel time)`,
                              compareBase &&
                                renderMetricDelta(
                                  formatRankDurationDelta(
                                    r.collectiveKernelTime,
                                    compareBase.collectiveKernelTime,
                                  ),
                                  classifyMetricDelta(
                                    Number(r.collectiveKernelTime),
                                    Number(compareBase.collectiveKernelTime),
                                    'lower_is_better',
                                  ),
                                  true,
                                ),
                            ),
                          ),
                          sessionFact(
                            'Operator calls',
                            renderCountWithDelta(
                              r.operatorCalls,
                              compareBase?.operatorCalls,
                            ),
                          ),
                          sessionFact(
                            'Kernel launches',
                            renderCountWithDelta(
                              r.kernelCount,
                              compareBase?.kernelCount,
                            ),
                          ),
                        ),
                        this.renderStepTimeline(trace, r),
                      ),
                    ),
                  ]
                : []),
            ];
          }),
        ),
      ),
    );
  }
}

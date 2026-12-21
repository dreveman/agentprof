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
import {Duration, Time, type duration, type time} from '../../base/time';
import type {Trace} from '../../public/trace';
import {Button, ButtonVariant} from '../../widgets/button';
import {navigate} from './navigation';
import {
  loadCallInstances,
  loadRecordingWaterfall,
  loadSampleWaterfall,
  type CallInstanceRow,
  type FunctionSummary,
  type KernelSummary,
  type OperatorSummary,
  type ProfilerSpan,
  type RecordingWaterfallData,
  type WaterfallEvent,
} from './overview_data';

export function shareBar(
  numerator: bigint,
  denominator: bigint,
  title?: string,
  baselineNumerator?: bigint,
  baselineDenominator = denominator,
): m.Children {
  if (denominator <= 0n) return 'Not recorded';
  const ratio = (part: bigint, total: bigint) =>
    Math.min(1, Math.max(0, Number(part) / Number(total)));
  const share = ratio(numerator, denominator);
  const pct = `${(share * 100).toFixed(1)}%`;
  const baseShare =
    baselineNumerator !== undefined && baselineDenominator > 0n
      ? ratio(baselineNumerator, baselineDenominator)
      : undefined;
  const basePct =
    baseShare !== undefined ? `${(baseShare * 100).toFixed(1)}%` : undefined;
  const diffPct =
    baseShare !== undefined ? (share - baseShare) * 100 : undefined;
  const diffLabel =
    diffPct !== undefined
      ? ` (${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)} pp)`
      : '';
  return m(
    '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked',
    {
      title,
      'role': 'img',
      'aria-label':
        basePct === undefined
          ? pct
          : `Current ${pct}, baseline ${basePct}${diffLabel}`,
    },
    m(
      'span.pf-pytorch-cellbar__pct',
      pct,
      diffLabel && m('span.pf-pytorch-metric-diff__delta', diffLabel),
    ),
    m(
      '.pf-pytorch-cellbar__track',
      {title: basePct === undefined ? undefined : `Current: ${pct}`},
      m('.pf-pytorch-cellbar__fill', {style: {width: pct}}),
    ),
    basePct !== undefined &&
      m(
        '.pf-pytorch-cellbar__track',
        {title: `Baseline: ${basePct}`},
        m('.pf-pytorch-cellbar__fill.pf-pytorch-cellbar__fill--baseline', {
          style: {width: basePct},
        }),
      ),
  );
}

const COPY_ICON_PATHS = [
  'M14.238 4.333a.764.764 0 0 0-.762.762v6.095a3.047 3.047 0 0 1-3.048 3.048H6.62a.764.764 0 0 0-.762.762c0 .419.343.761.762.761h3.81a4.575 4.575 0 0 0 4.57-4.57V5.094a.764.764 0 0 0-.761-.762z',
  'M11.952 10.81V2.427A1.905 1.905 0 0 0 10.047.523H3.19a1.905 1.905 0 0 0-1.904 1.905v8.381c0 1.052.853 1.905 1.904 1.905h6.857a1.905 1.905 0 0 0 1.905-1.905zm-9.143 0V2.427c0-.213.168-.38.381-.38h6.857c.214 0 .381.167.381.38v8.381c0 .214-.167.381-.38.381H3.19a.377.377 0 0 1-.38-.38z',
  'M8.143 3.571H5.095a.764.764 0 0 0-.762.762c0 .419.343.762.762.762h3.048c.419 0 .762-.343.762-.762a.764.764 0 0 0-.762-.762zM6.619 6.619H5.095a.764.764 0 0 0-.762.762c0 .419.343.761.762.761H6.62c.419 0 .762-.342.762-.761a.764.764 0 0 0-.762-.762z',
] as const;

export function renderCopyableKernelName(name: string): m.Children {
  return m(
    '.pf-pytorch-copyable-name',
    m('code.pf-pytorch-copyable-name__text', {title: name}, name),
    m(
      'button.pf-pytorch-copy-btn',
      {
        'type': 'button',
        'aria-label': 'Copy kernel name',
        'title': 'Copy kernel name',
        'onclick': (event: MouseEvent) => {
          event.stopPropagation();
          void navigator.clipboard?.writeText(name);
        },
      },
      m(
        'svg',
        {
          'viewBox': '0 0 16 16',
          'fill': 'currentColor',
          'width': '12',
          'height': '12',
          'color': 'currentColor',
          'aria-hidden': 'true',
        },
        COPY_ICON_PATHS.map((d) => m('path', {d})),
      ),
    ),
  );
}

export function sessionFact(
  label: string,
  contents: m.Children,
  title?: string,
): m.Children {
  return m(
    '.pf-pytorch-session-fact',
    {title},
    m('.pf-pytorch-label', label),
    m('.pf-pytorch-session-fact__value', contents),
  );
}

export function renderAggregateNameButton(opts: {
  readonly name: string;
  readonly icon?: string;
  readonly detailTitle: string;
  readonly onOpenDetail: () => void;
}): m.Children {
  const {name, icon, detailTitle, onOpenDetail} = opts;
  return m(
    '.pf-pytorch-operator-name-group',
    m(Button, {
      label: name,
      icon,
      compact: true,
      shrink: true,
      variant: ButtonVariant.Minimal,
      className: 'pf-pytorch-prompt-link',
      title: detailTitle,
      onclick: (event: MouseEvent) => {
        event.stopPropagation();
        onOpenDetail();
      },
    }),
  );
}

export function renderNameWithTimelineLink(opts: {
  readonly trace: Trace;
  readonly name: string;
  readonly icon?: string;
  readonly detailTitle: string;
  readonly onOpenDetail: () => void;
  readonly sampleId: number;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly margin?: number;
}): m.Children {
  const {
    trace,
    name,
    icon,
    detailTitle,
    onOpenDetail,
    sampleId,
    sampleTs,
    sampleDuration,
    margin = 0.1,
  } = opts;
  return m(
    '.pf-pytorch-operator-name-group',
    m(Button, {
      label: name,
      icon,
      compact: true,
      shrink: true,
      variant: ButtonVariant.Minimal,
      className: 'pf-pytorch-prompt-link',
      title: detailTitle,
      onclick: (event: MouseEvent) => {
        event.stopPropagation();
        onOpenDetail();
      },
    }),
    m(Button, {
      'icon': 'open_in_new',
      'compact': true,
      'variant': ButtonVariant.Minimal,
      'className': 'pf-pytorch-timeline-link',
      'aria-label': 'Open ' + name + ' in timeline',
      'title': 'Open ' + name + ' in timeline',
      'onclick': (event: MouseEvent) => {
        event.stopPropagation();
        trace.timeline.panSpanIntoView(
          sampleTs,
          Time.add(sampleTs, sampleDuration),
          {align: 'zoom', margin},
        );
        trace.selection.selectSqlEvent('slice', sampleId, {
          scrollToSelection: true,
        });
        navigate(trace, '/viewer');
      },
    }),
  );
}

type CallInstanceSortColumn = 'index' | 'ts' | 'duration' | 'self' | 'kernels';

export interface CallInstancesSectionAttrs {
  readonly trace: Trace;
  readonly kind: 'kernel' | 'operator' | 'function' | 'graph';
  readonly spanId?: number;
  readonly name: string;
  readonly totalCount: number;
  readonly meanDuration?: duration;
  readonly sampleId: number;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly ugpu?: number;
  readonly instances?: ReadonlyArray<CallInstanceRow>;
  readonly defaultLimit?: number;
  readonly renderInstanceDetails?: (inst: CallInstanceRow) => m.Children;
}

const callInstancesCache = new WeakMap<
  Trace,
  Map<string, ReadonlyArray<CallInstanceRow>>
>();

export class CallInstancesSection implements m.ClassComponent<CallInstancesSectionAttrs> {
  private expanded = false;
  private showAll = false;
  private readonly expandedInstances = new Set<number>();
  private key?: string;
  private loaded?: ReadonlyArray<CallInstanceRow>;
  private sortColumn: CallInstanceSortColumn = 'index';
  private sortDirection: 'asc' | 'desc' = 'asc';

  private toggleSort(col: CallInstanceSortColumn) {
    if (this.sortColumn === col) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = col;
      this.sortDirection = col === 'index' || col === 'ts' ? 'asc' : 'desc';
    }
  }

  private ensureLoaded(attrs: CallInstancesSectionAttrs) {
    if (!this.expanded) return;
    if (attrs.instances !== undefined) {
      this.loaded = attrs.instances;
      return;
    }
    if (attrs.kind === 'graph') return;
    const nextKey = `${attrs.kind}:${attrs.spanId ?? ''}:${attrs.ugpu ?? ''}:${attrs.name}:${attrs.sampleTs}`;
    if (this.key === nextKey && this.loaded !== undefined) return;
    this.key = nextKey;
    let traceMap = callInstancesCache.get(attrs.trace);
    if (!traceMap) {
      traceMap = new Map<string, ReadonlyArray<CallInstanceRow>>();
      callInstancesCache.set(attrs.trace, traceMap);
    }
    const cached = traceMap.get(nextKey);
    if (cached) {
      this.loaded = cached;
      return;
    }
    const engine = attrs.trace.engine as {query?: unknown};
    if (typeof engine?.query !== 'function') return;
    void loadCallInstances(
      attrs.trace.engine,
      attrs.kind,
      attrs.name,
      attrs.spanId,
      attrs.ugpu,
    )
      .then((rows) => {
        if (rows.length > 0) {
          traceMap!.set(nextKey, rows);
          if (this.key === nextKey) {
            this.loaded = rows;
            m.redraw();
          }
        }
      })
      .catch(() => {});
  }

  view({attrs}: m.CVnode<CallInstancesSectionAttrs>) {
    const {
      trace,
      kind,
      name,
      totalCount,
      meanDuration,
      sampleId,
      sampleTs,
      sampleDuration,
      instances,
      defaultLimit = 10,
      renderInstanceDetails,
    } = attrs;
    const fallbackRows: ReadonlyArray<CallInstanceRow> = [
      {
        index: 1,
        id: sampleId,
        ts: sampleTs,
        duration: sampleDuration,
      },
    ];
    const rows =
      instances ??
      (this.loaded && this.loaded.length > 0 ? this.loaded : fallbackRows);
    const title =
      kind === 'kernel'
        ? 'Launch instances'
        : kind === 'graph'
          ? 'Replay instances'
          : 'Call instances';
    const singular =
      kind === 'kernel' ? 'launch' : kind === 'graph' ? 'replay' : 'call';
    const plural =
      kind === 'kernel' ? 'launches' : kind === 'graph' ? 'replays' : 'calls';
    const unitWord = totalCount === 1 ? singular : plural;

    const toggleExpanded = () => {
      this.expanded = !this.expanded;
      if (this.expanded) {
        this.ensureLoaded(attrs);
      }
    };

    const dir = this.sortDirection === 'asc' ? 1 : -1;
    const sorted = [...rows].sort((a, b) => {
      let cmp = 0;
      switch (this.sortColumn) {
        case 'index':
          cmp = a.index - b.index;
          break;
        case 'ts':
          cmp = a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0;
          break;
        case 'duration':
          cmp = a.duration < b.duration ? -1 : a.duration > b.duration ? 1 : 0;
          break;
        case 'self': {
          const sa = a.self ?? a.duration;
          const sb = b.self ?? b.duration;
          cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
          break;
        }
        case 'kernels':
          cmp = (a.kernelCount ?? 0) - (b.kernelCount ?? 0);
          break;
      }
      return cmp !== 0 ? cmp * dir : a.index - b.index;
    });

    const visible =
      defaultLimit !== undefined && !this.showAll
        ? sorted.slice(0, defaultLimit)
        : sorted;
    const firstTs = rows.reduce(
      (min, r) => (r.ts < min ? r.ts : min),
      rows[0]?.ts ?? sampleTs,
    );
    const maxDuration = rows.reduce(
      (max, r) => (r.duration > max ? r.duration : max),
      1n,
    );
    const hasSelf =
      kind === 'operator' && rows.some((r) => r.self !== undefined);
    const hasKernels =
      kind === 'graph' && rows.some((r) => r.kernelCount !== undefined);

    const resolvedMean =
      meanDuration ??
      (rows.length > 0
        ? rows.reduce((sum, r) => sum + r.duration, 0n) / BigInt(rows.length)
        : sampleDuration);
    const columns: Array<
      [CallInstanceSortColumn | 'share' | 'expand', string]
    > = [
      [
        'index',
        kind === 'graph' ? 'Replay' : kind === 'kernel' ? 'Launch' : 'Call',
      ],
      ['ts', 'Start offset'],
      ['duration', hasSelf ? 'Inclusive' : 'Duration'],
      ...(hasSelf
        ? ([['self', 'Self']] as Array<[CallInstanceSortColumn, string]>)
        : []),
      ...(hasKernels
        ? ([['kernels', 'Kernels']] as Array<[CallInstanceSortColumn, string]>)
        : []),
      ['share', 'Relative duration'],
      ['expand', ''],
    ];

    return m(
      '.pf-pytorch-call-instances',
      m(
        '.pf-pytorch-device-kernels-header.pf-pytorch-device-row',
        {
          onclick: toggleExpanded,
        },
        m(
          '.pf-pytorch-device-kernels-header__info',
          m('h3.pf-pytorch-subheading', title),
          m(
            'p.pf-pytorch-workload__message',
            this.expanded
              ? `Showing ${visible.length.toLocaleString()} of ${totalCount.toLocaleString()} recorded ${unitWord}.`
              : `Expand to inspect individual ${unitWord} in the timeline (${totalCount.toLocaleString()} recorded).`,
          ),
        ),
        m(Button, {
          'icon': this.expanded ? 'expand_less' : 'expand_more',
          'label': this.expanded
            ? `Hide ${plural}`
            : `Show ${totalCount.toLocaleString()} ${unitWord}`,
          'aria-expanded': String(this.expanded),
          'variant': ButtonVariant.Outlined,
          'compact': true,
          'onclick': (e: MouseEvent) => {
            e.stopPropagation();
            toggleExpanded();
          },
        }),
      ),
      this.expanded && [
        m(
          'table.pf-pytorch-session-table.pf-pytorch-session-table--subagents',
          m(
            'thead',
            m(
              'tr',
              columns.map(([key, label]) => {
                if (key === 'expand') {
                  return m('th', {'aria-label': 'Expand instance'});
                }
                if (key === 'share') {
                  return m('th', {'data-label': label}, label);
                }
                const active = this.sortColumn === key;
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
                    'onclick': () => this.toggleSort(key),
                    'onkeydown': (e: KeyboardEvent) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        this.toggleSort(key);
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
            visible.flatMap((inst) => {
              const offsetNs = inst.ts >= firstTs ? inst.ts - firstTs : 0n;
              const label = `#${inst.index}`;
              const isInstExpanded = this.expandedInstances.has(inst.index);
              const toggleInst = () => {
                if (this.expandedInstances.has(inst.index)) {
                  this.expandedInstances.delete(inst.index);
                } else {
                  this.expandedInstances.add(inst.index);
                }
              };
              const diffNs = inst.duration - resolvedMean;
              const absDiffNs = diffNs < 0n ? -diffNs : diffNs;
              const diffSign = diffNs > 0n ? '+' : diffNs < 0n ? '-' : '+';
              const pctDiff =
                resolvedMean > 0n
                  ? ((Number(diffNs) / Number(resolvedMean)) * 100).toFixed(1)
                  : '0.0';
              return [
                m(
                  'tr.pf-pytorch-session-row',
                  {
                    key: `${inst.index}:${inst.id}`,
                    'data-slice-id': inst.id,
                    className: isInstExpanded
                      ? 'pf-pytorch-session-row--expanded'
                      : undefined,
                    onclick: toggleInst,
                  },
                  m(
                    'td.pf-pytorch-session-name',
                    {'data-label': columns[0]![1]},
                    renderNameWithTimelineLink({
                      trace,
                      name: label,
                      detailTitle: `${isInstExpanded ? 'Hide' : 'Show'} details for ${name} ${label}`,
                      onOpenDetail: toggleInst,
                      sampleId: inst.id,
                      sampleTs: inst.ts,
                      sampleDuration: inst.duration,
                    }),
                  ),
                  m(
                    'td',
                    {'data-label': 'Start offset'},
                    `+${Duration.humanise(offsetNs)}`,
                  ),
                  m(
                    'td',
                    {'data-label': hasSelf ? 'Inclusive' : 'Duration'},
                    Duration.humanise(inst.duration),
                  ),
                  ...(hasSelf
                    ? [
                        m(
                          'td',
                          {'data-label': 'Self'},
                          Duration.humanise(inst.self ?? inst.duration),
                        ),
                      ]
                    : []),
                  ...(hasKernels
                    ? [
                        m(
                          'td',
                          {'data-label': 'Kernels'},
                          (inst.kernelCount ?? 0).toLocaleString(),
                        ),
                      ]
                    : []),
                  m(
                    'td',
                    {'data-label': 'Relative duration'},
                    shareBar(
                      inst.duration,
                      maxDuration,
                      'Duration relative to slowest instance',
                    ),
                  ),
                  m(
                    'td',
                    {'data-label': ''},
                    m(Button, {
                      'icon': isInstExpanded ? 'expand_less' : 'expand_more',
                      'aria-label': `${isInstExpanded ? 'Hide' : 'Show'} details for ${name} ${label}`,
                      'aria-expanded': String(isInstExpanded),
                      'title': `${isInstExpanded ? 'Hide' : 'Show'} details for ${name} ${label}`,
                      'compact': true,
                      'variant': ButtonVariant.Minimal,
                      'onclick': (e: MouseEvent) => {
                        e.stopPropagation();
                        toggleInst();
                      },
                    }),
                  ),
                ),
                ...(isInstExpanded
                  ? [
                      m(
                        'tr.pf-pytorch-session-expanded',
                        {key: `${inst.index}:${inst.id}:expanded`},
                        m(
                          'td',
                          {colSpan: columns.length},
                          m(
                            '.pf-pytorch-session-details',
                            sessionFact(columns[0]![1], m('code', label)),
                            sessionFact(
                              'Start offset',
                              `+${Duration.humanise(offsetNs)}`,
                            ),
                            sessionFact(
                              hasSelf ? 'Inclusive duration' : 'Duration',
                              Duration.humanise(inst.duration),
                            ),
                            ...(hasSelf
                              ? [
                                  sessionFact(
                                    'Self duration',
                                    Duration.humanise(
                                      inst.self ?? inst.duration,
                                    ),
                                  ),
                                ]
                              : []),
                            ...(hasKernels
                              ? [
                                  sessionFact(
                                    'Kernels launched',
                                    (inst.kernelCount ?? 0).toLocaleString(),
                                  ),
                                ]
                              : []),
                            sessionFact(
                              'Vs. mean',
                              `${diffSign}${Duration.humanise(absDiffNs)} (${diffNs >= 0n ? '+' : ''}${pctDiff}%)`,
                            ),
                            sessionFact(
                              'Share of slowest',
                              shareBar(
                                inst.duration,
                                maxDuration,
                                'Duration relative to slowest instance',
                              ),
                            ),
                          ),
                          inst.launchId !== undefined && m(Button, {
                            label: 'Open CPU launch in timeline',
                            variant: ButtonVariant.Minimal,
                            icon: 'open_in_new',
                            'aria-label': 'Open CPU launch in timeline',
                            onclick: () => {
                              if (inst.launchId === undefined) return;
                              trace.selection.selectSqlEvent('slice', inst.launchId, {scrollToSelection: true});
                              navigate(trace, '/viewer');
                            },
                          }),
                          renderInstanceDetails?.(inst),
                        ),
                      ),
                    ]
                  : []),
              ];
            }),
          ),
        ),
        defaultLimit !== undefined &&
          rows.length > defaultLimit &&
          m(
            '.pf-pytorch-function__more',
            m(Button, {
              label: this.showAll
                ? `Show top ${defaultLimit} ${plural}`
                : `Show all ${rows.length.toLocaleString()} ${plural}`,
              onclick: () => {
                this.showAll = !this.showAll;
              },
            }),
          ),
      ],
    );
  }
}

export interface SampleWaterfallAttrs {
  readonly trace: Trace;
  readonly kind: 'function' | 'operator' | 'kernel';
  readonly sampleId: number;
  readonly name: string;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly fallbackChildren?: ReadonlyArray<OperatorSummary>;
  readonly fallbackKernels?: ReadonlyArray<KernelSummary>;
  readonly onFocusFunction?: (name: string) => void;
  readonly onFocusOperator?: (name: string) => void;
  readonly onFocusKernel?: (name: string) => void;
}

interface ActivitySplit {
  readonly operatorsOnly: duration;
  readonly kernelsOnly: duration;
  readonly overlap: duration;
  readonly unattributed: duration;
}

export function intervalPosition(
  start: bigint,
  end: bigint,
  origin: bigint,
  limit: bigint,
): {left: number; width: number; point: boolean} {
  const span = limit > origin ? Number(limit - origin) : 1;
  const clampedStart = start < origin ? origin : start > limit ? limit : start;
  const clampedEnd =
    end < clampedStart ? clampedStart : end > limit ? limit : end;
  const left = (Number(clampedStart - origin) / span) * 100;
  const rawWidth = (Number(clampedEnd - clampedStart) / span) * 100;
  const point = clampedEnd <= clampedStart;
  return {
    left: Math.min(100, Math.max(0, left)),
    width: point ? 0 : Math.min(100 - left, Math.max(0.8, rawWidth)),
    point,
  };
}

export function computeActivitySplit(
  origin: bigint,
  limit: bigint,
  opIntervals: ReadonlyArray<readonly [bigint, bigint]>,
  kernelIntervals: ReadonlyArray<readonly [bigint, bigint]>,
): ActivitySplit {
  if (limit <= origin) {
    return {operatorsOnly: 0n, kernelsOnly: 0n, overlap: 0n, unattributed: 0n};
  }
  const points = new Set<bigint>([origin, limit]);
  for (const [s, e] of [...opIntervals, ...kernelIntervals]) {
    const cs = s < origin ? origin : s > limit ? limit : s;
    const ce = e < origin ? origin : e > limit ? limit : e;
    if (ce > cs) {
      points.add(cs);
      points.add(ce);
    }
  }
  const sorted = [...points].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let operatorsOnly = 0n;
  let kernelsOnly = 0n;
  let overlap = 0n;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const dur = b - a;
    if (dur <= 0n) continue;
    const hasOp = opIntervals.some(([s, e]) => s <= a && e >= b);
    const hasKernel = kernelIntervals.some(([s, e]) => s <= a && e >= b);
    if (hasOp && hasKernel) overlap += dur;
    else if (hasOp) operatorsOnly += dur;
    else if (hasKernel) kernelsOnly += dur;
  }
  const covered = operatorsOnly + kernelsOnly + overlap;
  const unattributed = limit - origin > covered ? limit - origin - covered : 0n;
  return {operatorsOnly, kernelsOnly, overlap, unattributed};
}

export class SampleWaterfall implements m.ClassComponent<SampleWaterfallAttrs> {
  private key?: string;
  private events?: ReadonlyArray<WaterfallEvent>;
  private totalEvents = 0;
  private readonly expandedOps = new Set<number>();

  oninit({attrs}: m.CVnode<SampleWaterfallAttrs>) {
    this.ensureLoaded(attrs);
  }

  onbeforeupdate({attrs}: m.CVnode<SampleWaterfallAttrs>) {
    this.ensureLoaded(attrs);
  }

  private ensureLoaded(attrs: SampleWaterfallAttrs) {
    const nextKey = `${attrs.kind}:${attrs.sampleId}:${attrs.sampleTs}:${attrs.sampleDuration}`;
    if (this.key === nextKey) return;
    this.key = nextKey;
    this.events = undefined;
    this.totalEvents = 0;
    this.expandedOps.clear();
    if (attrs.kind === 'kernel') return;
    const engine = attrs.trace.engine as {query?: unknown};
    if (typeof engine?.query !== 'function') return;
    void loadSampleWaterfall(
      attrs.trace.engine,
      attrs.kind,
      attrs.sampleId,
      attrs.name,
      attrs.sampleTs,
      attrs.sampleDuration,
    )
      .then((res) => {
        if (this.key !== nextKey) return;
        this.events = res.events;
        this.totalEvents = res.totalEvents;
        m.redraw();
      })
      .catch(() => {});
  }

  private fallbackEvents(attrs: SampleWaterfallAttrs): WaterfallEvent[] {
    if (attrs.kind === 'kernel') return [];
    const list: WaterfallEvent[] = [];
    for (const op of (attrs.fallbackChildren ?? []).slice(0, 8)) {
      if (op.sampleId === attrs.sampleId) continue;
      list.push({
        kind: 'operator',
        id: op.sampleId,
        name: op.name,
        ts: op.sampleTs,
        duration: op.sampleDuration,
        depth: 1,
      });
      for (const kernel of (op.kernels ?? []).slice(0, 5)) {
        list.push({
          kind: 'kernel',
          id: kernel.sampleId,
          name: kernel.name,
          ts: kernel.sampleTs,
          duration: kernel.sampleDuration,
          depth: 2,
          parentOpId: op.sampleId,
        });
      }
    }
    if (attrs.kind === 'operator') {
      for (const kernel of (attrs.fallbackKernels ?? []).slice(0, 8)) {
        list.push({
          kind: 'kernel',
          id: kernel.sampleId,
          name: kernel.name,
          ts: kernel.sampleTs,
          duration: kernel.sampleDuration,
          depth: 2,
        });
      }
    }
    return list.sort((a, b) =>
      a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id - b.id,
    );
  }

  view({attrs}: m.CVnode<SampleWaterfallAttrs>) {
    const {
      trace,
      kind,
      sampleId,
      name,
      sampleTs,
      sampleDuration,
      onFocusFunction,
      onFocusOperator,
      onFocusKernel,
    } = attrs;
    const rawChildren = this.events ?? this.fallbackEvents(attrs);
    const origin = BigInt(sampleTs);
    let limit = origin + BigInt(sampleDuration);
    for (const ev of rawChildren) {
      const end = BigInt(ev.ts) + BigInt(ev.duration);
      if (end > limit) limit = end;
    }
    const opIntervals: Array<readonly [bigint, bigint]> =
      kind === 'kernel'
        ? []
        : kind === 'operator'
          ? [[origin, origin + BigInt(sampleDuration)]]
          : rawChildren
              .filter((ev) => ev.kind === 'operator')
              .map((ev) => [
                BigInt(ev.ts),
                BigInt(ev.ts) + BigInt(ev.duration),
              ]);
    if (opIntervals.length === 0 && kind === 'function') {
      opIntervals.push([origin, origin + BigInt(sampleDuration)]);
    }
    const kernelIntervals: Array<readonly [bigint, bigint]> =
      kind === 'kernel'
        ? [[origin, origin + BigInt(sampleDuration)]]
        : rawChildren
            .filter((ev) => ev.kind === 'kernel')
            .map((ev) => [BigInt(ev.ts), BigInt(ev.ts) + BigInt(ev.duration)]);
    const split = computeActivitySplit(
      origin,
      limit,
      opIntervals,
      kernelIntervals,
    );
    const segments = [
      ['Operators only', split.operatorsOnly, 'operator'],
      ['Kernels only', split.kernelsOnly, 'kernel'],
      ['Operator + kernel overlap', split.overlap, 'overlap'],
      ['Unattributed', split.unattributed, 'gap'],
    ] as const;

    const kernelsByParentOp = new Map<number, WaterfallEvent[]>();
    if (kind === 'function') {
      for (const ev of rawChildren) {
        if (ev.kind === 'kernel' && ev.parentOpId !== undefined) {
          const list = kernelsByParentOp.get(ev.parentOpId) ?? [];
          list.push(ev);
          kernelsByParentOp.set(ev.parentOpId, list);
        }
      }
    }

    const visibleChildren: WaterfallEvent[] = [];
    for (const ev of rawChildren) {
      if (
        kind === 'function' &&
        ev.kind === 'kernel' &&
        ev.parentOpId !== undefined
      ) {
        continue;
      }
      visibleChildren.push(ev);
      if (kind === 'function' && ev.kind === 'operator') {
        const opKernels = kernelsByParentOp.get(ev.id) ?? [];
        if (opKernels.length > 0 && this.expandedOps.has(ev.id)) {
          visibleChildren.push(...opKernels);
        }
      }
    }

    const allRows: WaterfallEvent[] = [
      {
        kind,
        id: sampleId,
        name,
        ts: sampleTs,
        duration: sampleDuration,
        depth: 0,
      },
      ...visibleChildren,
    ];
    const hostCount = rawChildren.filter((ev) => ev.kind !== 'kernel').length;
    return m(
      '.pf-pytorch-waterfall',
      m(
        '.pf-pytorch-waterfall__header',
        m('h3.pf-pytorch-subheading', 'Call timeline'),
        m(
          'span.pf-pytorch-waterfall__window',
          Duration.humanise(limit - origin) + ' window',
        ),
      ),
      m(
        '.pf-pytorch-waterfall__activity',
        {
          'role': 'img',
          'aria-label': 'Call host operator and device kernel activity',
        },
        segments.map(([label, dur, cls]) => {
          const pos = intervalPosition(origin, origin + dur, origin, limit);
          return m('span', {
            className: 'pf-pytorch-waterfall__activity--' + cls,
            style: {width: pos.width + '%'},
            title: label + ': ' + Duration.humanise(dur),
          });
        }),
      ),
      m(
        '.pf-pytorch-waterfall__legend',
        segments
          .filter(
            ([, dur, cls]) =>
              dur > 0n ||
              (cls === 'operator' && kind !== 'kernel') ||
              (cls === 'kernel' && kernelIntervals.length > 0),
          )
          .map(([label, dur, cls]) =>
            m(
              'span',
              m('i', {className: 'pf-pytorch-waterfall__dot--' + cls}),
              label + ' ' + Duration.humanise(dur),
            ),
          ),
      ),
      m(
        '.pf-pytorch-waterfall__axis',
        m('span', '0'),
        m('span', Duration.humanise(limit - origin)),
      ),
      allRows.map((ev, index) => {
        const start = BigInt(ev.ts);
        const end = start + BigInt(ev.duration);
        const pos = intervalPosition(start, end, origin, limit);
        const icon =
          ev.kind === 'function'
            ? 'segment'
            : ev.kind === 'kernel'
              ? 'memory'
              : 'functions';
        const opKernels =
          kind === 'function' && ev.kind === 'operator'
            ? (kernelsByParentOp.get(ev.id) ?? [])
            : [];
        const opExpanded = opKernels.length > 0 && this.expandedOps.has(ev.id);
        const toggleOpKernels = () => {
          if (opExpanded) {
            this.expandedOps.delete(ev.id);
          } else {
            this.expandedOps.add(ev.id);
          }
        };
        const openDetail = () => {
          if (ev.kind === 'function') {
            if (onFocusFunction) onFocusFunction(ev.name);
            else navigate(trace, '/pytorch/functions');
          } else if (ev.kind === 'operator') {
            if (onFocusOperator) onFocusOperator(ev.name);
            else navigate(trace, '/pytorch/operators');
          } else {
            if (onFocusKernel) onFocusKernel(ev.name);
            else navigate(trace, '/pytorch/accelerator');
          }
        };
        return m(
          '.pf-pytorch-waterfall__row',
          {
            key: ev.kind + ':' + ev.id + ':' + index,
            className:
              opKernels.length > 0
                ? 'pf-pytorch-waterfall__row--expandable'
                : undefined,
            onclick: opKernels.length > 0 ? toggleOpKernels : undefined,
          },
          m(
            '.pf-pytorch-waterfall__label',
            {style: {paddingLeft: Math.min(ev.depth, 3) * 14 + 'px'}},
            opKernels.length > 0 &&
              m(Button, {
                'icon': opExpanded ? 'expand_more' : 'chevron_right',
                'compact': true,
                'variant': ButtonVariant.Minimal,
                'aria-label':
                  (opExpanded ? 'Collapse ' : 'Expand ') +
                  'kernels for ' +
                  ev.name,
                'aria-expanded': String(opExpanded),
                'title':
                  (opExpanded ? 'Hide ' : 'Show ') +
                  opKernels.length +
                  (opKernels.length === 1 ? ' kernel for ' : ' kernels for ') +
                  ev.name,
                'onclick': (event: MouseEvent) => {
                  event.stopPropagation();
                  toggleOpKernels();
                },
              }),
            renderNameWithTimelineLink({
              trace,
              name: ev.name,
              icon,
              detailTitle:
                'Inspect ' +
                ev.kind +
                ' details: ' +
                ev.name +
                ' (' +
                Duration.humanise(ev.duration) +
                ')',
              onOpenDetail: openDetail,
              sampleId: ev.id,
              sampleTs: ev.ts,
              sampleDuration: ev.duration,
            }),
          ),
          m(
            '.pf-pytorch-waterfall__track',
            {
              'role': 'img',
              'aria-label': ev.name + ': ' + Duration.humanise(ev.duration),
              'title': ev.name + ': ' + Duration.humanise(ev.duration),
            },
            m('.pf-pytorch-waterfall__bar', {
              className:
                'pf-pytorch-waterfall__bar--' +
                ev.kind +
                (pos.point ? ' pf-pytorch-waterfall__bar--point' : ''),
              style: {left: pos.left + '%', width: pos.width + '%'},
            }),
          ),
          m(
            'span.pf-pytorch-waterfall__duration',
            Duration.humanise(ev.duration),
          ),
        );
      }),
      this.totalEvents > hostCount &&
        m(
          'p.pf-pytorch-waterfall__note',
          'Showing ' +
            hostCount.toLocaleString() +
            ' of ' +
            this.totalEvents.toLocaleString() +
            ' operations in this call. Open the timeline for the full trace.',
        ),
    );
  }
}

export interface RecordingWaterfallAttrs {
  readonly trace: Trace;
  readonly span: ProfilerSpan;
  readonly functions: ReadonlyArray<FunctionSummary>;
  readonly deviceBusyTime?: duration;
  readonly onFocusFunction?: (name: string) => void;
}

function coalesceTrackPositions(
  intervals: ReadonlyArray<readonly [time, duration]>,
  origin: bigint,
  limit: bigint,
): Array<{left: number; width: number; point: boolean}> {
  const raw = intervals.map(([ts, dur]) => {
    const start = BigInt(ts);
    const end = start + BigInt(dur);
    return intervalPosition(start, end, origin, limit);
  });
  if (raw.length <= 128) return raw;
  const merged: Array<{left: number; width: number; point: boolean}> = [];
  for (const pos of raw) {
    const prev = merged.length > 0 ? merged[merged.length - 1] : undefined;
    if (
      prev !== undefined &&
      !prev.point &&
      !pos.point &&
      pos.left <= prev.left + prev.width + 0.25
    ) {
      const right = Math.max(prev.left + prev.width, pos.left + pos.width);
      prev.width = Math.min(100 - prev.left, right - prev.left);
    } else {
      merged.push({...pos});
    }
  }
  return merged;
}
const recordingWaterfallCache = new WeakMap<
  Trace,
  Map<number, RecordingWaterfallData>
>();

export class RecordingWaterfall implements m.ClassComponent<RecordingWaterfallAttrs> {
  private expanded = false;
  private key?: string;
  private loaded?: RecordingWaterfallData;

  oninit({attrs}: m.CVnode<RecordingWaterfallAttrs>) {
    this.ensureLoaded(attrs);
  }

  onbeforeupdate({attrs}: m.CVnode<RecordingWaterfallAttrs>) {
    this.ensureLoaded(attrs);
  }

  private ensureLoaded({trace, span}: RecordingWaterfallAttrs) {
    const primary = span.members?.[0] ?? span;
    const nextKey = `${span.id}:${primary.upid}:${primary.ts}:${primary.duration}`;
    if (this.key === nextKey) return;
    this.key = nextKey;
    let traceMap = recordingWaterfallCache.get(trace);
    if (!traceMap) {
      traceMap = new Map<number, RecordingWaterfallData>();
      recordingWaterfallCache.set(trace, traceMap);
    }
    const cached = traceMap.get(span.id);
    if (cached) {
      this.loaded = cached;
      return;
    }
    this.loaded = undefined;
    const engine = trace.engine as {query?: unknown};
    if (typeof engine?.query !== 'function') return;
    void loadRecordingWaterfall(trace.engine, span)
      .then((res) => {
        traceMap!.set(span.id, res);
        if (this.key !== nextKey) return;
        this.loaded = res;
        m.redraw();
      })
      .catch(() => {});
  }

  view({
    attrs: {trace, span, functions, deviceBusyTime = 0n, onFocusFunction},
  }: m.CVnode<RecordingWaterfallAttrs>) {
    if (functions.length === 0) return null;
    const primary = span.members?.[0] ?? span;
    const origin = BigInt(primary.ts);
    const limit = origin + BigInt(primary.duration);
    const windowDur = limit > origin ? limit - origin : 1n;

    const loaded = this.loaded;
    const topFunctions = [...functions].slice(0, 8).sort((a, b) => {
      const ta = loaded?.firstTsByFunction.get(a.name) ?? a.sampleTs;
      const tb = loaded?.firstTsByFunction.get(b.name) ?? b.sampleTs;
      return ta < tb ? -1 : ta > tb ? 1 : a.name.localeCompare(b.name);
    });

    let functionsOnly: duration;
    let kernelsOnly: duration;
    let overlap: duration;
    if (loaded) {
      functionsOnly = loaded.functionsOnly;
      kernelsOnly = loaded.kernelsOnly;
      overlap = loaded.overlap;
    } else {
      const fnIntervals: Array<readonly [bigint, bigint]> = topFunctions.map(
        (fn) => [
          BigInt(fn.sampleTs),
          BigInt(fn.sampleTs) + BigInt(fn.sampleDuration),
        ],
      );
      const kernelEnd =
        deviceBusyTime > 0n
          ? origin + (deviceBusyTime > windowDur ? windowDur : deviceBusyTime)
          : origin;
      const kernelIntervals: Array<readonly [bigint, bigint]> =
        kernelEnd > origin ? [[origin, kernelEnd]] : [];
      const split = computeActivitySplit(
        origin,
        limit,
        fnIntervals,
        kernelIntervals,
      );
      functionsOnly = split.operatorsOnly;
      kernelsOnly = split.kernelsOnly;
      overlap = split.overlap;
    }
    const covered = functionsOnly + kernelsOnly + overlap;
    const unattributed = windowDur > covered ? windowDur - covered : 0n;
    const segments = [
      ['Functions only', functionsOnly, 'operator'],
      ['Kernels only', kernelsOnly, 'kernel'],
      ['Function + kernel overlap', overlap, 'overlap'],
      ['Unattributed', unattributed, 'gap'],
    ] as const;

    const toggleExpanded = () => {
      this.expanded = !this.expanded;
    };
    const fnWord = topFunctions.length === 1 ? 'function' : 'functions';

    return m(
      '.pf-pytorch-waterfall.pf-pytorch-recording-waterfall',
      m(
        '.pf-pytorch-waterfall__header.pf-pytorch-recording-waterfall__header',
        {
          onclick: toggleExpanded,
        },
        m('h3.pf-pytorch-subheading', 'Recording timeline'),
        m(
          '.pf-pytorch-recording-waterfall__controls',
          m(
            'span.pf-pytorch-waterfall__window',
            Duration.humanise(windowDur) + ' window',
          ),
          m(Button, {
            'icon': this.expanded ? 'expand_less' : 'expand_more',
            'label': this.expanded
              ? 'Hide functions'
              : `Show ${topFunctions.length.toLocaleString()} ${fnWord}`,
            'aria-expanded': String(this.expanded),
            'variant': ButtonVariant.Outlined,
            'compact': true,
            'onclick': (e: MouseEvent) => {
              e.stopPropagation();
              toggleExpanded();
            },
          }),
        ),
      ),
      m(
        '.pf-pytorch-waterfall__activity',
        {
          'role': 'img',
          'aria-label': 'Recording function and device kernel activity',
        },
        segments.map(([label, dur, cls]) => {
          const pos = intervalPosition(origin, origin + dur, origin, limit);
          return m('span', {
            className: 'pf-pytorch-waterfall__activity--' + cls,
            style: {width: pos.width + '%'},
            title: label + ': ' + Duration.humanise(dur),
          });
        }),
      ),
      m(
        '.pf-pytorch-waterfall__legend',
        segments
          .filter(
            ([, dur, cls]) =>
              dur > 0n ||
              cls === 'operator' ||
              (cls === 'kernel' && (kernelsOnly > 0n || overlap > 0n)),
          )
          .map(([label, dur, cls]) =>
            m(
              'span',
              m('i', {className: 'pf-pytorch-waterfall__dot--' + cls}),
              label + ' ' + Duration.humanise(dur),
            ),
          ),
      ),
      this.expanded && [
        m(
          '.pf-pytorch-waterfall__axis',
          m('span', '0'),
          m('span', Duration.humanise(windowDur)),
        ),
        [
          m(
            '.pf-pytorch-waterfall__row',
            {key: `span:${primary.id}`},
            m(
              '.pf-pytorch-waterfall__label',
              {style: {paddingLeft: '0px'}},
              renderNameWithTimelineLink({
                trace,
                name: span.name,
                icon: 'segment',
                detailTitle: `${span.name} (${Duration.humanise(primary.duration)})`,
                onOpenDetail: () => navigate(trace, '/pytorch/functions'),
                sampleId: primary.id,
                sampleTs: primary.ts,
                sampleDuration: primary.duration,
              }),
            ),
            m(
              '.pf-pytorch-waterfall__track',
              {
                'role': 'img',
                'aria-label': `${span.name}: ${Duration.humanise(primary.duration)}`,
                'title': `${span.name}: ${Duration.humanise(primary.duration)}`,
              },
              m(
                '.pf-pytorch-waterfall__bar.pf-pytorch-waterfall__bar--function',
                {
                  style: {left: '0%', width: '100%'},
                },
              ),
            ),
            m(
              'span.pf-pytorch-waterfall__duration',
              Duration.humanise(primary.duration),
            ),
          ),
          ...topFunctions.map((fn, index) => {
            const rawIntervals = loaded?.intervalsByFunction.get(fn.name) ?? [
              [fn.sampleTs, fn.sampleDuration] as const,
            ];
            const depth = loaded?.depthByFunction.get(fn.name) ?? 1;
            return m(
              '.pf-pytorch-waterfall__row',
              {key: `fn:${fn.name}:${index}`},
              m(
                '.pf-pytorch-waterfall__label',
                {style: {paddingLeft: Math.min(depth, 3) * 14 + 'px'}},
                renderAggregateNameButton({
                  name: fn.name,
                  icon: 'segment',
                  detailTitle: `Inspect function details: ${fn.name} (${Duration.humanise(fn.total)})`,
                  onOpenDetail: () => {
                    if (onFocusFunction) onFocusFunction(fn.name);
                    else navigate(trace, '/pytorch/functions');
                  },
                }),
              ),
              m(
                '.pf-pytorch-waterfall__track',
                {
                  'role': 'img',
                  'aria-label': `${fn.name}: ${Duration.humanise(fn.total)} (${fn.count.toLocaleString()} ${fn.count === 1 ? 'call' : 'calls'})`,
                  'title': `${fn.name}: ${Duration.humanise(fn.total)} (${fn.count.toLocaleString()} ${fn.count === 1 ? 'call' : 'calls'})`,
                },
                coalesceTrackPositions(rawIntervals, origin, limit).map(
                  (pos, i) =>
                    m('.pf-pytorch-waterfall__bar', {
                      key: i,
                      className:
                        'pf-pytorch-waterfall__bar--operator' +
                        (pos.point ? ' pf-pytorch-waterfall__bar--point' : ''),
                      style: {left: pos.left + '%', width: pos.width + '%'},
                    }),
                ),
              ),
              m(
                'span.pf-pytorch-waterfall__duration',
                Duration.humanise(fn.total),
              ),
            );
          }),
        ],
        functions.length > topFunctions.length &&
          m(
            'p.pf-pytorch-waterfall__note',
            'Showing ' +
              topFunctions.length.toLocaleString() +
              ' of ' +
              functions.length.toLocaleString() +
              ' functions in this recording. Explore functions or open the timeline for the full trace.',
          ),
      ],
    );
  }
}

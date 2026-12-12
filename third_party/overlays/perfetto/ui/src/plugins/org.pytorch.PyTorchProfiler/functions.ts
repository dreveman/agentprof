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
import {KernelTable} from './kernels';
import {navigate} from './navigation';
import {OperatorTable} from './operators';
import type {FunctionSummary} from './overview_data';
import {
  CallInstancesSection,
  renderAggregateNameButton,
  SampleWaterfall,
  sessionFact,
  shareBar,
} from './waterfall';

type FunctionSortColumn =
  | 'name'
  | 'share'
  | 'total'
  | 'mean'
  | 'p90'
  | 'p99'
  | 'calls'
  | 'operators'
  | 'kernels';

export interface FunctionListAttrs {
  readonly trace: Trace;
  readonly functions: ReadonlyArray<FunctionSummary>;
  readonly spanDuration?: duration;
  readonly limit?: number;
  readonly defaultLimit?: number;
  readonly maxOperators?: number;
  readonly expanded?: Set<string>;
  readonly focusedFunction?: string;
  readonly onInspect?: (name: string) => void;
  readonly onFocusFunction?: (name: string) => void;
  readonly onInspectOperator?: (name: string) => void;
  readonly onInspectKernel?: (name: string) => void;
}

export class FunctionList implements m.ClassComponent<FunctionListAttrs> {
  private readonly localExpanded = new Set<string>();
  private readonly expandedAllOperators = new Set<string>();
  private readonly expandedAllKernels = new Set<string>();
  private showAll = false;
  private sortColumn: FunctionSortColumn = 'total';
  private sortDirection: 'asc' | 'desc' = 'desc';
  private lastScrolledFunction?: string;

  oncreate({dom, attrs}: m.CVnodeDOM<FunctionListAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  onupdate({dom, attrs}: m.CVnodeDOM<FunctionListAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  private scrollToFocused(dom: Element, {focusedFunction}: FunctionListAttrs) {
    if (!focusedFunction || this.lastScrolledFunction === focusedFunction) {
      return;
    }
    this.lastScrolledFunction = focusedFunction;
    const row = [...dom.querySelectorAll<HTMLElement>('[data-function]')].find(
      (el) => el.getAttribute('data-function') === focusedFunction,
    );
    row?.scrollIntoView?.({block: 'center'});
  }

  private toggleSort(column: FunctionSortColumn) {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection = column === 'name' ? 'asc' : 'desc';
    }
  }

  private sortFunctions(
    functions: ReadonlyArray<FunctionSummary>,
  ): FunctionSummary[] {
    const dir = this.sortDirection === 'asc' ? 1 : -1;
    return [...functions].sort((a, b) => {
      let cmp = 0;
      switch (this.sortColumn) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'share':
        case 'total':
          cmp = a.total < b.total ? -1 : a.total > b.total ? 1 : 0;
          break;
        case 'mean': {
          const ma = a.total / BigInt(a.count);
          const mb = b.total / BigInt(b.count);
          cmp = ma < mb ? -1 : ma > mb ? 1 : 0;
          break;
        }
        case 'p90': {
          const pa = a.p90Duration ?? a.total / BigInt(a.count);
          const pb = b.p90Duration ?? b.total / BigInt(b.count);
          cmp = pa < pb ? -1 : pa > pb ? 1 : 0;
          break;
        }
        case 'p99': {
          const pa =
            a.p99Duration ?? a.maxDuration ?? a.total / BigInt(a.count);
          const pb =
            b.p99Duration ?? b.maxDuration ?? b.total / BigInt(b.count);
          cmp = pa < pb ? -1 : pa > pb ? 1 : 0;
          break;
        }
        case 'calls':
          cmp = a.count - b.count;
          break;
        case 'operators':
          cmp = a.operatorCalls - b.operatorCalls;
          break;
        case 'kernels':
          cmp = (a.kernelCount ?? 0) - (b.kernelCount ?? 0);
          break;
      }
      return cmp !== 0 ? cmp * dir : a.name.localeCompare(b.name);
    });
  }

  view({
    attrs: {
      trace,
      functions,
      spanDuration,
      limit,
      defaultLimit,
      maxOperators,
      expanded,
      focusedFunction,
      onInspect,
      onFocusFunction,
      onInspectOperator,
      onInspectKernel,
    },
  }: m.CVnode<FunctionListAttrs>) {
    if (functions.length === 0) {
      return m(
        'p.pf-pytorch-workload__message',
        'No record_function regions were recorded in this profiler span.',
      );
    }
    const expandedSet = expanded ?? this.localExpanded;
    const totalWindow =
      spanDuration ??
      functions.reduce((max, fn) => (fn.total > max ? fn.total : max), 0n);
    const hasKernels = functions.some((fn) => (fn.kernelCount ?? 0) > 0);
    const columns: Array<[string, string]> = [
      ['name', 'Function'],
      ['share', 'Span share'],
      ['total', 'Total elapsed'],
      ['mean', 'Mean call'],
      ['p90', 'P90'],
      ['p99', 'P99'],
      ['calls', 'Calls'],
      ['operators', 'Operators'],
      ...(hasKernels
        ? ([['kernels', 'Kernels']] as Array<[string, string]>)
        : []),
      ['expand', ''],
    ];
    const sorted = this.sortFunctions(functions);
    const focusedOutsideDefault =
      defaultLimit !== undefined &&
      focusedFunction !== undefined &&
      sorted.findIndex((fn) => fn.name === focusedFunction) >= defaultLimit;
    const isShowingAll = this.showAll || focusedOutsideDefault;
    const visibleFunctions =
      limit !== undefined
        ? sorted.slice(0, limit)
        : defaultLimit !== undefined && !isShowingAll
          ? sorted.slice(0, defaultLimit)
          : sorted;
    return m(
      '.pf-pytorch-functions',
      m(
        'table.pf-pytorch-session-table',
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              if (key === 'expand') {
                return m('th', {
                  'aria-label': onInspect
                    ? 'Inspect function'
                    : 'Expand function',
                });
              }
              const col = key as FunctionSortColumn;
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
          visibleFunctions.flatMap((fn) => {
            const isExpanded = !onInspect && expandedSet.has(fn.name);
            const isFocused = focusedFunction === fn.name;
            const showAllOps = this.expandedAllOperators.has(fn.name);
            const showAllKernels = this.expandedAllKernels.has(fn.name);
            const operators =
              maxOperators !== undefined && !showAllOps
                ? fn.operators.slice(0, maxOperators)
                : fn.operators;
            const fnKernels = fn.kernels ?? [];
            const kernels =
              maxOperators !== undefined && !showAllKernels
                ? fnKernels.slice(0, maxOperators)
                : fnKernels;
            const meanCall = fn.total / BigInt(fn.count);
            const p50Call = fn.p50Duration ?? meanCall;
            const p90Call = fn.p90Duration ?? meanCall;
            const p95Call = fn.p95Duration ?? p90Call;
            const p99Call = fn.p99Duration ?? fn.maxDuration ?? p95Call;
            const minCall = fn.minDuration ?? fn.sampleDuration;
            const maxCall = fn.maxDuration ?? fn.sampleDuration;
            const activateRow = () => {
              if (onInspect) {
                onInspect(fn.name);
                return;
              }
              if (expandedSet.has(fn.name)) {
                expandedSet.delete(fn.name);
              } else {
                expandedSet.add(fn.name);
              }
            };
            const openFunctionDetail = () => {
              if (onInspect) {
                onInspect(fn.name);
              } else if (onFocusFunction) {
                onFocusFunction(fn.name);
              } else {
                expandedSet.add(fn.name);
                navigate(trace, '/pytorch/functions');
              }
            };
            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-function-row',
                {
                  'key': fn.name,
                  'data-function': fn.name,
                  'className': [
                    isExpanded ? 'pf-pytorch-session-row--expanded' : '',
                    isFocused ? 'pf-pytorch-session-row--focused' : '',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  'onclick': activateRow,
                },
                m(
                  'td.pf-pytorch-session-name.pf-pytorch-function-row__name',
                  {'data-label': 'Function'},
                  renderAggregateNameButton({
                    name: fn.name,
                    detailTitle: 'Inspect function details: ' + fn.name,
                    onOpenDetail: openFunctionDetail,
                  }),
                ),
                m(
                  'td',
                  {'data-label': 'Span share'},
                  shareBar(
                    fn.total,
                    totalWindow,
                    'Share of the selected profiler span duration',
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Total elapsed'},
                  Duration.humanise(fn.total),
                ),
                m(
                  'td',
                  {'data-label': 'Mean call'},
                  Duration.humanise(meanCall),
                ),
                m('td', {'data-label': 'P90'}, Duration.humanise(p90Call)),
                m('td', {'data-label': 'P99'}, Duration.humanise(p99Call)),
                m('td', {'data-label': 'Calls'}, fn.count.toLocaleString()),
                m(
                  'td',
                  {'data-label': 'Operators'},
                  fn.operatorCalls.toLocaleString(),
                ),
                ...(hasKernels
                  ? [
                      m(
                        'td',
                        {'data-label': 'Kernels'},
                        (fn.kernelCount ?? 0).toLocaleString(),
                      ),
                    ]
                  : []),
                m(
                  'td',
                  {'data-label': ''},
                  m(Button, {
                    'icon': onInspect
                      ? 'arrow_forward'
                      : isExpanded
                        ? 'expand_less'
                        : 'expand_more',
                    'aria-label': onInspect
                      ? 'Inspect ' + fn.name
                      : (isExpanded ? 'Hide' : 'Show') +
                        ' details for ' +
                        fn.name,
                    'aria-expanded': onInspect ? undefined : String(isExpanded),
                    'title': onInspect
                      ? 'Inspect ' + fn.name + ' in Functions'
                      : (isExpanded ? 'Hide' : 'Show') +
                        ' details for ' +
                        fn.name,
                    'compact': true,
                    'variant': ButtonVariant.Minimal,
                    'onclick': (event: MouseEvent) => {
                      event.stopPropagation();
                      activateRow();
                    },
                  }),
                ),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-function-expanded',
                      {key: fn.name + ':expanded'},
                      m(
                        'td',
                        {colSpan: columns.length},
                        m(
                          '.pf-pytorch-session-details',
                          sessionFact('Function', m('code', fn.name)),
                          sessionFact('Calls', fn.count.toLocaleString()),
                          sessionFact(
                            'Total elapsed',
                            Duration.humanise(fn.total),
                          ),
                          sessionFact('Mean call', Duration.humanise(meanCall)),
                          sessionFact(
                            'Median (P50)',
                            Duration.humanise(p50Call),
                          ),
                          sessionFact('P90', Duration.humanise(p90Call)),
                          sessionFact('P95', Duration.humanise(p95Call)),
                          sessionFact('P99', Duration.humanise(p99Call)),
                          sessionFact(
                            'Min / max call',
                            `${Duration.humanise(minCall)} / ${Duration.humanise(maxCall)}`,
                          ),
                          sessionFact(
                            'Span share',
                            shareBar(
                              fn.total,
                              totalWindow,
                              'Share of the selected profiler span duration',
                            ),
                          ),
                          sessionFact(
                            'Operator calls',
                            fn.operatorCalls.toLocaleString(),
                          ),
                          sessionFact(
                            'Operator types',
                            fn.operators.length.toLocaleString(),
                          ),
                          sessionFact(
                            'Kernel launches',
                            (fn.kernelCount ?? 0).toLocaleString(),
                          ),
                        ),
                        m(CallInstancesSection, {
                          trace,
                          kind: 'function',
                          spanId: fn.spanId,
                          name: fn.name,
                          totalCount: fn.count,
                          meanDuration: meanCall,
                          sampleId: fn.sampleId,
                          sampleTs: fn.sampleTs,
                          sampleDuration: fn.sampleDuration,
                          renderInstanceDetails: (inst) =>
                            m(SampleWaterfall, {
                              trace,
                              kind: 'function',
                              sampleId: inst.id,
                              name: fn.name,
                              sampleTs: inst.ts,
                              sampleDuration: inst.duration,
                              fallbackChildren: fn.operators,
                              fallbackKernels: fnKernels,
                              onFocusFunction,
                              onFocusOperator: onInspectOperator,
                              onFocusKernel: onInspectKernel,
                            }),
                        }),
                        m('h3.pf-pytorch-subheading', 'Operators used'),
                        fn.operators.length === 0
                          ? m(
                              'p.pf-pytorch-function__empty',
                              'No operator calls were recorded within this function.',
                            )
                          : [
                              m(OperatorTable, {
                                trace,
                                operators,
                                onFocusOperator: onInspectOperator,
                                onFocusKernel: onInspectKernel,
                                nested: true,
                              }),
                              maxOperators !== undefined &&
                                fn.operators.length > maxOperators &&
                                m(
                                  '.pf-pytorch-function__more',
                                  m(Button, {
                                    label: showAllOps
                                      ? 'Show top ' +
                                        maxOperators +
                                        ' operators'
                                      : 'Show all ' +
                                        fn.operators.length.toLocaleString() +
                                        ' operators',
                                    onclick: () => {
                                      if (showAllOps) {
                                        this.expandedAllOperators.delete(
                                          fn.name,
                                        );
                                      } else {
                                        this.expandedAllOperators.add(fn.name);
                                      }
                                    },
                                  }),
                                ),
                            ],
                        fn.operators.length === 0 &&
                          fnKernels.length > 0 && [
                            m(
                              'h3.pf-pytorch-subheading',
                              'Device kernels launched',
                            ),
                            m(KernelTable, {
                              trace,
                              kernels,
                              onFocusKernel: onInspectKernel,
                              nested: true,
                            }),
                            maxOperators !== undefined &&
                              fnKernels.length > maxOperators &&
                              m(
                                '.pf-pytorch-function__more',
                                m(Button, {
                                  label: showAllKernels
                                    ? 'Show top ' + maxOperators + ' kernels'
                                    : 'Show all ' +
                                      fnKernels.length.toLocaleString() +
                                      ' kernels',
                                  onclick: () => {
                                    if (showAllKernels) {
                                      this.expandedAllKernels.delete(fn.name);
                                    } else {
                                      this.expandedAllKernels.add(fn.name);
                                    }
                                  },
                                }),
                              ),
                          ],
                      ),
                    ),
                  ]
                : []),
            ];
          }),
        ),
      ),
      limit === undefined &&
        defaultLimit !== undefined &&
        sorted.length > defaultLimit &&
        m(
          '.pf-pytorch-function__more',
          m(Button, {
            label: isShowingAll
              ? `Show top ${defaultLimit} functions`
              : `Show all ${sorted.length.toLocaleString()} functions`,
            onclick: () => {
              this.showAll = !isShowingAll;
            },
          }),
        ),
    );
  }
}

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
import {
  actionRow,
  disclosureRow,
} from '../../core/embedder/agentprof_disclosure';
import {Duration, type duration} from '../../base/time';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {
  unsavedState,
  type SavedSet,
  type ViewState,
  TableState,
} from '../../core/embedder/agentprof_view_state';
import {Button} from '../../widgets/button';
import {KernelTable} from './kernels';
import type {OperatorSummary} from './overview_data';
import {
  CallInstancesSection,
  renderAggregateNameButton,
  SampleWaterfall,
  sessionFact,
  shareBar,
} from './waterfall';

type OperatorSortColumn =
  | 'name'
  | 'self_share'
  | 'self'
  | 'inclusive'
  | 'mean'
  | 'p90'
  | 'p99'
  | 'calls'
  | 'kernels';

export interface OperatorTableAttrs {
  readonly host: ViewHost;
  readonly operators: ReadonlyArray<OperatorSummary>;
  readonly totalSelf?: duration;
  readonly limit?: number;
  readonly defaultLimit?: number;
  /** Keeps open rows and sorting. Without it, they last as long as the table. */
  readonly state?: ViewState;
  readonly focusedOperator?: string;
  readonly onInspect?: (name: string) => void;
  readonly onFocusOperator?: (name: string) => void;
  readonly onFocusKernel?: (name: string) => void;
  readonly nested?: boolean;
}

export class OperatorTable implements m.ClassComponent<OperatorTableAttrs> {
  private state!: ViewState;
  private table!: TableState<OperatorSortColumn>;

  oninit({attrs}: m.CVnode<OperatorTableAttrs>) {
    this.state = attrs.state ?? unsavedState();
    this.table = new TableState(this.state, 'self');
    this.expandedAllKernels = this.state.names('allKernels');
  }

  private expandedAllKernels!: SavedSet<string>;
  private lastScrolledOperator?: string;

  oncreate({dom, attrs}: m.CVnodeDOM<OperatorTableAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  onupdate({dom, attrs}: m.CVnodeDOM<OperatorTableAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  private scrollToFocused(
    dom: Element,
    {focusedOperator, nested}: OperatorTableAttrs,
  ) {
    if (
      nested ||
      !focusedOperator ||
      this.lastScrolledOperator === focusedOperator
    ) {
      return;
    }
    this.lastScrolledOperator = focusedOperator;
    const row = [...dom.querySelectorAll<HTMLElement>('[data-operator]')].find(
      (el) => el.getAttribute('data-operator') === focusedOperator,
    );
    row?.scrollIntoView?.({block: 'center'});
  }

  private toggleSort(column: OperatorSortColumn) {
    this.table.sortBy(column, column === 'name' ? 'asc' : 'desc');
  }

  private sortOperators(
    operators: ReadonlyArray<OperatorSummary>,
  ): OperatorSummary[] {
    const dir = this.table.sortDirection === 'asc' ? 1 : -1;
    const kernelCount = (op: OperatorSummary) =>
      (op.kernels ?? []).reduce((sum, k) => sum + k.count, 0);
    return [...operators].sort((a, b) => {
      let cmp = 0;
      switch (this.table.sortColumn) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'self_share':
        case 'self':
          cmp = a.self < b.self ? -1 : a.self > b.self ? 1 : 0;
          break;
        case 'inclusive':
          cmp =
            a.inclusive < b.inclusive ? -1 : a.inclusive > b.inclusive ? 1 : 0;
          break;
        case 'mean': {
          const ma = a.inclusive / BigInt(a.count);
          const mb = b.inclusive / BigInt(b.count);
          cmp = ma < mb ? -1 : ma > mb ? 1 : 0;
          break;
        }
        case 'p90': {
          const pa = a.p90Duration ?? a.inclusive / BigInt(a.count);
          const pb = b.p90Duration ?? b.inclusive / BigInt(b.count);
          cmp = pa < pb ? -1 : pa > pb ? 1 : 0;
          break;
        }
        case 'p99': {
          const pa =
            a.p99Duration ?? a.maxDuration ?? a.inclusive / BigInt(a.count);
          const pb =
            b.p99Duration ?? b.maxDuration ?? b.inclusive / BigInt(b.count);
          cmp = pa < pb ? -1 : pa > pb ? 1 : 0;
          break;
        }
        case 'calls':
          cmp = a.count - b.count;
          break;
        case 'kernels':
          cmp = kernelCount(a) - kernelCount(b);
          break;
      }
      return cmp !== 0 ? cmp * dir : a.name.localeCompare(b.name);
    });
  }

  view({
    attrs: {
      host,
      operators,
      totalSelf,
      limit,
      defaultLimit,
      focusedOperator,
      onInspect,
      onFocusOperator,
      onFocusKernel,
      nested,
    },
  }: m.CVnode<OperatorTableAttrs>) {
    if (operators.length === 0) {
      return m(
        'p.pf-pytorch-workload__message',
        'No operator calls were recorded in this profile.',
      );
    }
    const expandedSet = this.table.open;
    const sumSelf =
      totalSelf ?? operators.reduce((sum, op) => sum + op.self, 0n);
    const hasKernels = operators.some((op) => (op.kernels?.length ?? 0) > 0);
    const columns: Array<[string, string]> = [
      ['name', 'Operator'],
      ['self_share', 'Self share'],
      ['self', 'Self elapsed'],
      ['inclusive', 'Inclusive elapsed'],
      ['mean', 'Mean call'],
      ['p90', 'P90'],
      ['p99', 'P99'],
      ['calls', 'Calls'],
      ...(hasKernels
        ? ([['kernels', 'Kernels']] as Array<[string, string]>)
        : []),
    ];
    const sorted = this.sortOperators(operators);
    const focusedOutsideDefault =
      !nested &&
      defaultLimit !== undefined &&
      focusedOperator !== undefined &&
      sorted.findIndex((op) => op.name === focusedOperator) >= defaultLimit;
    const isShowingAll = this.table.showAll || focusedOutsideDefault;
    const visibleOperators =
      limit !== undefined
        ? sorted.slice(0, limit)
        : defaultLimit !== undefined && !isShowingAll
          ? sorted.slice(0, defaultLimit)
          : sorted;
    return m(
      '.pf-pytorch-operators',
      m(
        'table.pf-pytorch-session-table',
        {
          className: nested ? 'pf-pytorch-session-table--subagents' : undefined,
        },
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              const col = key as OperatorSortColumn;
              const active = this.table.sortColumn === col;
              return m(
                'th.pf-pytorch-sortable',
                {
                  'data-label': label,
                  'className': active
                    ? 'pf-pytorch-sortable--active'
                    : undefined,
                  'aria-sort': active
                    ? this.table.sortDirection === 'asc'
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
          visibleOperators.flatMap((op) => {
            const opKernels = op.kernels ?? [];
            const canExpand = !onInspect && (!nested || opKernels.length > 0);
            const isExpanded = canExpand && expandedSet.has(op.name);
            const isFocused = !nested && focusedOperator === op.name;
            const showAllKernels = this.expandedAllKernels.has(op.name);
            const visibleKernels = showAllKernels
              ? opKernels
              : opKernels.slice(0, 10);
            const kernelCount = opKernels.reduce((sum, k) => sum + k.count, 0);
            const meanCall = op.inclusive / BigInt(op.count);
            const p50Call = op.p50Duration ?? meanCall;
            const p90Call = op.p90Duration ?? meanCall;
            const p95Call = op.p95Duration ?? p90Call;
            const p99Call = op.p99Duration ?? op.maxDuration ?? p95Call;
            const minCall = op.minDuration ?? op.sampleDuration;
            const maxCall = op.maxDuration ?? op.sampleDuration;
            const activateRow = () => {
              if (onInspect) {
                onInspect(op.name);
                return;
              }
              if (!canExpand) return;
              expandedSet.toggle(op.name);
            };
            const openOperatorDetail = () => {
              if (onInspect) {
                onInspect(op.name);
              } else if (onFocusOperator) {
                onFocusOperator(op.name);
              } else {
                expandedSet.add(op.name);
                host.openPage('/pytorch/operators');
              }
            };
            const state = this.state.part(op.name);
            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-operator-row',
                {
                  'key': op.name,
                  'data-operator': nested ? undefined : op.name,
                  'className': [
                    isExpanded ? 'pf-pytorch-session-row--expanded' : '',
                    isFocused ? 'pf-pytorch-session-row--focused' : '',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  ...(canExpand
                    ? disclosureRow(isExpanded, activateRow)
                    : actionRow('navigate', openOperatorDetail)),
                },
                m(
                  'td.pf-pytorch-session-name.pf-pytorch-operator-row__name',
                  {'data-label': 'Operator'},
                  renderAggregateNameButton({
                    name: op.name,
                    detailTitle: canExpand
                      ? (isExpanded ? 'Hide' : 'Show') +
                        ' details for ' +
                        op.name
                      : 'Inspect ' + op.name + ' in Operators',
                    expanded: canExpand ? isExpanded : undefined,
                    onOpenDetail: canExpand ? activateRow : openOperatorDetail,
                    inspect:
                      nested && canExpand ? openOperatorDetail : undefined,
                    inspectTitle: 'Inspect ' + op.name + ' in Operators',
                  }),
                ),
                m(
                  'td',
                  {'data-label': 'Self share'},
                  shareBar(
                    op.self,
                    sumSelf,
                    'Share of total operator self elapsed time',
                  ),
                ),
                m(
                  'td',
                  {
                    'data-label': 'Self elapsed',
                    'title':
                      op.invalidSelf > 0
                        ? 'Some invalid self durations were clamped to zero'
                        : undefined,
                  },
                  Duration.humanise(op.self),
                  op.invalidSelf > 0 ? ' *' : '',
                ),
                m(
                  'td',
                  {'data-label': 'Inclusive elapsed'},
                  Duration.humanise(op.inclusive),
                ),
                m(
                  'td',
                  {'data-label': 'Mean call'},
                  Duration.humanise(meanCall),
                ),
                m('td', {'data-label': 'P90'}, Duration.humanise(p90Call)),
                m('td', {'data-label': 'P99'}, Duration.humanise(p99Call)),
                m('td', {'data-label': 'Calls'}, op.count.toLocaleString()),
                ...(hasKernels
                  ? [
                      m(
                        'td',
                        {'data-label': 'Kernels'},
                        kernelCount.toLocaleString(),
                      ),
                    ]
                  : []),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-operator-expanded',
                      {key: op.name + ':expanded'},
                      m(
                        'td',
                        {colSpan: columns.length},
                        !nested &&
                          m(
                            '.pf-pytorch-session-details',
                            sessionFact('Operator', m('code', op.name)),
                            sessionFact('Calls', op.count.toLocaleString()),
                            sessionFact(
                              'Self elapsed',
                              Duration.humanise(op.self),
                            ),
                            sessionFact(
                              'Inclusive elapsed',
                              Duration.humanise(op.inclusive),
                            ),
                            sessionFact(
                              'Mean call',
                              Duration.humanise(meanCall),
                            ),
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
                              'Self share',
                              shareBar(
                                op.self,
                                sumSelf,
                                'Share of total operator self elapsed time',
                              ),
                            ),
                            sessionFact(
                              'Kernel launches',
                              kernelCount.toLocaleString(),
                            ),
                            sessionFact(
                              'Kernel types',
                              opKernels.length.toLocaleString(),
                            ),
                          ),
                        m(CallInstancesSection, {
                          host,
                          state: state.part('calls'),
                          kind: 'operator',
                          spanId: op.spanId,
                          name: op.name,
                          totalCount: op.count,
                          meanDuration: meanCall,
                          sampleId: op.sampleId,
                          sampleTs: op.sampleTs,
                          sampleDuration: op.sampleDuration,
                          renderInstanceDetails: (inst) =>
                            m(SampleWaterfall, {
                              host,
                              state: state.part('calls').part(inst.id),
                              kind: 'operator',
                              sampleId: inst.id,
                              name: op.name,
                              sampleTs: inst.ts,
                              sampleDuration: inst.duration,
                              fallbackKernels: opKernels,
                              onFocusOperator,
                              onFocusKernel,
                            }),
                        }),
                        opKernels.length > 0 && [
                          m(
                            'h3.pf-pytorch-subheading',
                            'Device kernels launched',
                          ),
                          m(KernelTable, {
                            host,
                            state: state.part('kernels'),
                            kernels: visibleKernels,
                            onFocusKernel,
                            nested: true,
                          }),
                          opKernels.length > 10 &&
                            m(
                              '.pf-pytorch-function__more',
                              m(Button, {
                                label: showAllKernels
                                  ? 'Show top 10 kernels'
                                  : 'Show all ' +
                                    opKernels.length.toLocaleString() +
                                    ' kernels',
                                onclick: () => {
                                  this.expandedAllKernels.toggle(op.name);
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
              ? `Show top ${defaultLimit} operators`
              : `Show all ${sorted.length.toLocaleString()} operators`,
            onclick: () => {
              this.table.showAll = !isShowingAll;
            },
          }),
        ),
    );
  }
}

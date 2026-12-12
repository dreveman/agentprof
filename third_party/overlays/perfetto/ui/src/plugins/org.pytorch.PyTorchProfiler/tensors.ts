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
import {Button, ButtonVariant} from '../../widgets/button';
import type {TensorInputSummary} from './overview_data';
import {sessionFact, shareBar} from './waterfall';

function dimensions(values: ReadonlyArray<string | undefined> | null): string {
  return values === null
    ? 'Not recorded'
    : '[' + Array.from(values, (value) => value ?? '?').join(', ') + ']';
}

function elementCount(
  dims: ReadonlyArray<string | undefined> | null,
): bigint | null {
  if (dims === null) return null;
  if (dims.length === 0) return 1n;
  let product = 1n;
  for (const dim of dims) {
    if (dim === undefined || !/^\d+$/.test(dim)) return null;
    product *= BigInt(dim);
  }
  return product;
}

function dtypeByteWidth(dtype: string | null): number | null {
  if (!dtype) return null;
  const upper = dtype.toUpperCase();
  if (upper.includes('COMPLEXDOUBLE') || upper.includes('COMPLEX128')) {
    return 16;
  }
  if (
    upper.includes('DOUBLE') ||
    upper.includes('FLOAT64') ||
    upper.includes('LONG') ||
    upper.includes('INT64') ||
    upper.includes('COMPLEXFLOAT') ||
    upper.includes('COMPLEX64')
  ) {
    return 8;
  }
  if (upper.includes('FLOAT') || upper.includes('INT32') || upper === 'INT') {
    return 4;
  }
  if (
    upper.includes('HALF') ||
    upper.includes('BFLOAT16') ||
    upper.includes('FLOAT16') ||
    upper.includes('SHORT') ||
    upper.includes('INT16')
  ) {
    return 2;
  }
  if (
    upper.includes('BYTE') ||
    upper.includes('CHAR') ||
    upper.includes('BOOL') ||
    upper.includes('INT8') ||
    upper.includes('UINT8') ||
    upper.includes('QINT8') ||
    upper.includes('QUINT8') ||
    upper.includes('FLOAT8')
  ) {
    return 1;
  }
  return null;
}

function formatByteSize(bytes: bigint | null): string {
  if (bytes === null) return 'Not recorded';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let size = Number(bytes);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return (
    size.toLocaleString(undefined, {maximumFractionDigits: 2}) +
    ' ' +
    units[unit]
  );
}

function layoutDescription(
  dims: ReadonlyArray<string | undefined> | null,
  strides: ReadonlyArray<string | undefined> | null,
): string {
  if (dims === null || strides === null || dims.length !== strides.length) {
    return 'Not recorded';
  }
  if (dims.length <= 1) return 'Contiguous';
  const dimNums: bigint[] = [];
  const strideNums: bigint[] = [];
  for (let i = 0; i < dims.length; i++) {
    const d = dims[i];
    const s = strides[i];
    if (
      d === undefined ||
      s === undefined ||
      !/^\d+$/.test(d) ||
      !/^\d+$/.test(s)
    ) {
      return 'Custom strides';
    }
    dimNums.push(BigInt(d));
    strideNums.push(BigInt(s));
  }
  if (strideNums.some((s, i) => s === 0n && (dimNums[i] ?? 0n) > 1n)) {
    return 'Broadcast (stride 0)';
  }
  let expected = 1n;
  let contiguous = true;
  for (let i = dimNums.length - 1; i >= 0; i--) {
    const dim = dimNums[i] ?? 0n;
    if (dim > 1n && strideNums[i] !== expected) {
      contiguous = false;
      break;
    }
    expected *= dim > 0n ? dim : 1n;
  }
  if (contiguous) return 'Contiguous (row-major)';
  if (
    dimNums.length === 4 &&
    strideNums[1] === 1n &&
    strideNums[3] === dimNums[1]
  ) {
    return 'Channels-last (NHWC)';
  }
  return 'Non-contiguous / strided';
}

type TensorSortColumn =
  'operator' | 'input' | 'shape' | 'dtype' | 'strides' | 'share' | 'calls';

export interface TensorInputTableAttrs {
  readonly inputs: ReadonlyArray<TensorInputSummary>;
  readonly defaultLimit?: number;
  readonly onFocusOperator?: (name: string) => void;
}

export class TensorInputTable implements m.ClassComponent<TensorInputTableAttrs> {
  private readonly expanded = new Set<string>();
  private showAll = false;
  private sortColumn: TensorSortColumn = 'calls';
  private sortDirection: 'asc' | 'desc' = 'desc';

  private toggleSort(column: TensorSortColumn) {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection =
        column === 'operator' || column === 'input' || column === 'dtype'
          ? 'asc'
          : 'desc';
    }
  }

  private sortInputs(
    inputs: ReadonlyArray<TensorInputSummary>,
  ): TensorInputSummary[] {
    const dir = this.sortDirection === 'asc' ? 1 : -1;
    return [...inputs].sort((a, b) => {
      let cmp = 0;
      switch (this.sortColumn) {
        case 'operator':
          cmp = a.operator.localeCompare(b.operator);
          break;
        case 'input':
          cmp = a.input.localeCompare(b.input, undefined, {numeric: true});
          break;
        case 'shape': {
          const ea = elementCount(a.dims) ?? -1n;
          const eb = elementCount(b.dims) ?? -1n;
          cmp =
            ea < eb
              ? -1
              : ea > eb
                ? 1
                : dimensions(a.dims).localeCompare(dimensions(b.dims));
          break;
        }
        case 'dtype':
          cmp = (a.dtype ?? '').localeCompare(b.dtype ?? '');
          break;
        case 'strides':
          cmp = dimensions(a.strides).localeCompare(dimensions(b.strides));
          break;
        case 'share':
        case 'calls':
          cmp = a.count - b.count;
          break;
      }
      return cmp !== 0
        ? cmp * dir
        : a.operator.localeCompare(b.operator) ||
            a.input.localeCompare(b.input, undefined, {numeric: true});
    });
  }

  view({
    attrs: {inputs, defaultLimit, onFocusOperator},
  }: m.CVnode<TensorInputTableAttrs>) {
    if (inputs.length === 0) {
      return m(
        'p.pf-pytorch-workload__message',
        'No tensor input metadata was recorded in this profiler span.',
      );
    }
    const totalCalls = BigInt(
      inputs.reduce((sum, item) => sum + item.count, 0),
    );
    const columns: Array<[string, string]> = [
      ['operator', 'Operator'],
      ['input', 'Input'],
      ['shape', 'Shape'],
      ['dtype', 'Dtype'],
      ['strides', 'Strides'],
      ['share', 'Call share'],
      ['calls', 'Calls'],
      ['expand', ''],
    ];
    const sorted = this.sortInputs(inputs);
    const visibleInputs =
      defaultLimit !== undefined && !this.showAll
        ? sorted.slice(0, defaultLimit)
        : sorted;
    return m(
      '.pf-pytorch-tensors',
      m(
        'table.pf-pytorch-session-table',
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              if (key === 'expand') {
                return m('th', {'aria-label': 'Expand tensor input'});
              }
              const col = key as TensorSortColumn;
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
          visibleInputs.flatMap((input) => {
            const rowKey = `${input.operator}:${input.input}:${dimensions(input.dims)}:${input.dtype ?? ''}:${dimensions(input.strides)}`;
            const isExpanded = this.expanded.has(rowKey);
            const toggle = () => {
              if (isExpanded) {
                this.expanded.delete(rowKey);
              } else {
                this.expanded.add(rowKey);
              }
            };
            const elems = elementCount(input.dims);
            const width = dtypeByteWidth(input.dtype);
            const bytes =
              elems !== null && width !== null ? elems * BigInt(width) : null;
            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-tensor-row',
                {
                  key: rowKey,
                  className: isExpanded
                    ? 'pf-pytorch-session-row--expanded'
                    : undefined,
                  onclick: toggle,
                },
                m(
                  'td.pf-pytorch-session-name',
                  {'data-label': 'Operator'},
                  onFocusOperator
                    ? m(Button, {
                        label: input.operator,
                        compact: true,
                        shrink: true,
                        variant: ButtonVariant.Minimal,
                        className: 'pf-pytorch-prompt-link',
                        title: 'Inspect operator details: ' + input.operator,
                        onclick: (event: MouseEvent) => {
                          event.stopPropagation();
                          onFocusOperator(input.operator);
                        },
                      })
                    : input.operator,
                ),
                m('td', {'data-label': 'Input'}, input.input),
                m('td', {'data-label': 'Shape'}, dimensions(input.dims)),
                m('td', {'data-label': 'Dtype'}, input.dtype ?? 'Not recorded'),
                m('td', {'data-label': 'Strides'}, dimensions(input.strides)),
                m(
                  'td',
                  {'data-label': 'Call share'},
                  shareBar(
                    BigInt(input.count),
                    totalCalls,
                    'Share of observed tensor input records',
                  ),
                ),
                m('td', {'data-label': 'Calls'}, input.count.toLocaleString()),
                m(
                  'td',
                  {'data-label': ''},
                  m(Button, {
                    'icon': isExpanded ? 'expand_less' : 'expand_more',
                    'aria-label':
                      (isExpanded ? 'Hide' : 'Show') +
                      ' details for ' +
                      input.operator +
                      ' input ' +
                      input.input,
                    'aria-expanded': String(isExpanded),
                    'title':
                      (isExpanded ? 'Hide' : 'Show') + ' tensor input details',
                    'compact': true,
                    'variant': ButtonVariant.Minimal,
                    'onclick': (event: MouseEvent) => {
                      event.stopPropagation();
                      toggle();
                    },
                  }),
                ),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-tensor-expanded',
                      {key: rowKey + ':expanded'},
                      m(
                        'td',
                        {colSpan: columns.length},
                        m(
                          '.pf-pytorch-session-details',
                          sessionFact('Operator', m('code', input.operator)),
                          sessionFact('Input slot', 'Input ' + input.input),
                          sessionFact(
                            'Shape',
                            m('code', dimensions(input.dims)),
                          ),
                          sessionFact(
                            'Data type',
                            input.dtype ?? 'Not recorded',
                          ),
                          sessionFact(
                            'Strides',
                            m('code', dimensions(input.strides)),
                          ),
                          sessionFact(
                            'Rank',
                            input.dims === null
                              ? 'Not recorded'
                              : `${input.dims.length}D`,
                          ),
                          sessionFact(
                            'Elements per tensor',
                            elems !== null
                              ? elems.toLocaleString()
                              : 'Not recorded',
                          ),
                          sessionFact(
                            'Estimated tensor size',
                            formatByteSize(bytes),
                          ),
                          sessionFact(
                            'Memory layout',
                            layoutDescription(input.dims, input.strides),
                          ),
                          sessionFact(
                            'Observed calls',
                            input.count.toLocaleString(),
                          ),
                          sessionFact(
                            'Call share',
                            shareBar(
                              BigInt(input.count),
                              totalCalls,
                              'Share of observed tensor input records',
                            ),
                          ),
                        ),
                      ),
                    ),
                  ]
                : []),
            ];
          }),
        ),
      ),
      defaultLimit !== undefined &&
        sorted.length > defaultLimit &&
        m(
          '.pf-pytorch-function__more',
          m(Button, {
            label: this.showAll
              ? `Show top ${defaultLimit} tensor inputs`
              : `Show all ${sorted.length.toLocaleString()} tensor inputs`,
            onclick: () => {
              this.showAll = !this.showAll;
            },
          }),
        ),
    );
  }
}

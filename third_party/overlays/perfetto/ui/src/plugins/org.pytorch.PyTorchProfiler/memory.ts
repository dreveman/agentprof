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
import {navigate} from './navigation';
import type {
  MemoryTimelinePoint,
  ProfilerSpanData,
  TensorMemory,
} from './overview_data';
import {sessionFact} from './waterfall';

export function formatBytes(value: bigint | null): string {
  if (value === null) return 'Not recorded';
  const negative = value < 0n;
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let size = Number(negative ? -value : value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  const formatted =
    size.toLocaleString(undefined, {maximumFractionDigits: 2}) +
    ' ' +
    units[unit];
  return negative ? '-' + formatted : formatted;
}

type MemorySortColumn = 'device' | 'events' | 'allocated' | 'reserved';
type AllocationChangeSortColumn =
  'source' | 'change' | 'allocated' | 'reserved' | 'time';

export class MemoryTable implements m.ClassComponent<{
  trace?: Trace;
  data: ProfilerSpanData;
  onFocusOperator?: (name: string) => void;
}> {
  private selectedDeviceKey?: string;
  private selectedPointId?: number;
  private showAllChanges = false;
  private readonly expandedDevices = new Set<string>();
  private sortColumn: MemorySortColumn = 'allocated';
  private sortDirection: 'asc' | 'desc' = 'desc';
  private changeSortColumn: AllocationChangeSortColumn = 'change';
  private changeSortDirection: 'asc' | 'desc' = 'desc';

  private deviceKey(m: {deviceType: number; deviceId: number}): string {
    return `${m.deviceType}:${m.deviceId}`;
  }

  private deviceLabel(data: ProfilerSpanData, memory: TensorMemory): string {
    if (memory.deviceType === 0) return 'CPU';
    const matching = data.acceleratorDevices.filter(
      (device) => device.index === memory.deviceId,
    );
    const name = matching.length === 1 ? matching[0]?.name : undefined;
    return name
      ? name + ' (device ' + memory.deviceId + ')'
      : 'Device ' + memory.deviceId + ' (type ' + memory.deviceType + ')';
  }

  private toggleSort(column: MemorySortColumn) {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection = column === 'device' ? 'asc' : 'desc';
    }
  }

  private toggleChangeSort(column: AllocationChangeSortColumn) {
    if (this.changeSortColumn === column) {
      this.changeSortDirection =
        this.changeSortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.changeSortColumn = column;
      this.changeSortDirection =
        column === 'source' || column === 'time' ? 'asc' : 'desc';
    }
  }

  private sortAllocationChanges(
    points: ReadonlyArray<MemoryTimelinePoint>,
  ): MemoryTimelinePoint[] {
    const dir = this.changeSortDirection === 'asc' ? 1 : -1;
    return [...points]
      .filter((pt) => pt.deltaBytes !== 0n)
      .sort((a, b) => {
        let cmp = 0;
        switch (this.changeSortColumn) {
          case 'source':
            cmp = (a.operator ?? '[memory]').localeCompare(
              b.operator ?? '[memory]',
            );
            break;
          case 'change': {
            const aa = a.deltaBytes < 0n ? -a.deltaBytes : a.deltaBytes;
            const ab = b.deltaBytes < 0n ? -b.deltaBytes : b.deltaBytes;
            cmp = aa < ab ? -1 : aa > ab ? 1 : 0;
            if (cmp === 0) {
              cmp =
                a.deltaBytes < b.deltaBytes
                  ? -1
                  : a.deltaBytes > b.deltaBytes
                    ? 1
                    : 0;
            }
            break;
          }
          case 'allocated':
            cmp =
              a.allocatedBytes < b.allocatedBytes
                ? -1
                : a.allocatedBytes > b.allocatedBytes
                  ? 1
                  : 0;
            break;
          case 'reserved':
            cmp =
              a.reservedBytes < b.reservedBytes
                ? -1
                : a.reservedBytes > b.reservedBytes
                  ? 1
                  : 0;
            break;
          case 'time':
            cmp = a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0;
            break;
        }
        if (cmp !== 0) return cmp * dir;
        return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id - b.id;
      });
  }

  private sortMemories(
    data: ProfilerSpanData,
    memories: ReadonlyArray<TensorMemory>,
  ): TensorMemory[] {
    const dir = this.sortDirection === 'asc' ? 1 : -1;
    return [...memories].sort((a, b) => {
      let cmp = 0;
      switch (this.sortColumn) {
        case 'device':
          cmp = this.deviceLabel(data, a).localeCompare(
            this.deviceLabel(data, b),
          );
          break;
        case 'events':
          cmp = a.events - b.events;
          break;
        case 'allocated': {
          const pa = a.peakAllocated ?? -1n;
          const pb = b.peakAllocated ?? -1n;
          cmp = pa < pb ? -1 : pa > pb ? 1 : 0;
          break;
        }
        case 'reserved': {
          const ra = a.deviceType === 0 ? -1n : (a.peakReserved ?? -1n);
          const rb = b.deviceType === 0 ? -1n : (b.peakReserved ?? -1n);
          cmp = ra < rb ? -1 : ra > rb ? 1 : 0;
          break;
        }
      }
      return cmp !== 0
        ? cmp * dir
        : this.deviceLabel(data, a).localeCompare(this.deviceLabel(data, b));
    });
  }

  private renderChart(
    trace: Trace | undefined,
    data: ProfilerSpanData,
    deviceMemory: TensorMemory,
    points: ReadonlyArray<MemoryTimelinePoint>,
    onFocusOperator?: (name: string) => void,
  ): m.Children {
    const start = Number(data.span.ts);
    const end = Math.max(
      start + Number(data.span.duration),
      ...points.map((p) => Number(p.ts)),
    );
    const peakAlloc = Number(
      deviceMemory.peakAllocated ??
        points.reduce(
          (max, p) => (p.allocatedBytes > max ? p.allocatedBytes : max),
          0n,
        ),
    );
    const peakRes =
      deviceMemory.deviceType === 0
        ? 0
        : Number(
            deviceMemory.peakReserved ??
              points.reduce(
                (max, p) => (p.reservedBytes > max ? p.reservedBytes : max),
                0n,
              ),
          );
    const peak = Math.max(1, peakAlloc, peakRes);
    const max = peak * 1.15;
    const x = (ts: bigint | number) =>
      end > start ? 40 + ((Number(ts) - start) / (end - start)) * 920 : 500;
    const y = (bytes: bigint | number) =>
      175 - (Math.max(0, Number(bytes)) / max) * 155;

    const stepPoints = (
      getter: (pt: MemoryTimelinePoint) => bigint,
    ): string => {
      if (points.length === 0) return '';
      const coords: string[] = [];
      for (let i = 0; i < points.length; i++) {
        const pt = points[i]!;
        const left = points.length === 1 ? 40 : x(pt.ts);
        const nextPt = points[i + 1];
        const right =
          points.length === 1 ? 960 : nextPt !== undefined ? x(nextPt.ts) : 960;
        const py = y(getter(pt));
        coords.push(`${left.toFixed(1)},${py.toFixed(1)}`);
        coords.push(`${right.toFixed(1)},${py.toFixed(1)}`);
      }
      return coords.join(' ');
    };

    const allocLine = stepPoints((pt) => pt.allocatedBytes);
    const allocArea = allocLine ? `40,175 ${allocLine} 960,175` : '';
    const reservedLine =
      peakRes > 0 ? stepPoints((pt) => pt.reservedBytes) : '';
    const selected =
      points.find((pt) => pt.id === this.selectedPointId) ??
      points.reduce<MemoryTimelinePoint | undefined>(
        (best, pt) =>
          !best || pt.allocatedBytes >= best.allocatedBytes ? pt : best,
        undefined,
      );
    const allChanges = this.sortAllocationChanges(points);
    const largestChanges = this.showAllChanges
      ? allChanges
      : allChanges.slice(0, 10);
    const changeColumns: Array<[AllocationChangeSortColumn, string]> = [
      ['source', 'Source'],
      ['change', 'Change'],
      ['allocated', 'Total allocated'],
      ...(peakRes > 0
        ? ([['reserved', 'Total reserved']] as Array<
            [AllocationChangeSortColumn, string]
          >)
        : []),
      ['time', 'Time'],
    ];

    return m(
      '.pf-pytorch-memory__timeline',
      m(
        '.pf-pytorch-memory__controls',
        m('h3.pf-pytorch-subheading', 'Memory usage over time'),
        data.memory.length > 1 &&
          m(
            'label.pf-pytorch-memory__device-picker',
            'Device ',
            m(
              'select',
              {
                'aria-label': 'Memory device',
                'value': this.deviceKey(deviceMemory),
                'onchange': (e: Event) => {
                  this.selectedDeviceKey = (
                    e.target as HTMLSelectElement
                  ).value;
                  this.selectedPointId = undefined;
                },
              },
              data.memory.map((mem) =>
                m(
                  'option',
                  {value: this.deviceKey(mem)},
                  this.deviceLabel(data, mem),
                ),
              ),
            ),
          ),
      ),
      m(
        'svg.pf-pytorch-memory__chart',
        {
          'viewBox': '0 0 1000 210',
          'role': 'img',
          'aria-label':
            'Tensor memory usage over time for ' +
            this.deviceLabel(data, deviceMemory),
        },
        m('line', {
          x1: 40,
          x2: 960,
          y1: 175,
          y2: 175,
          stroke: 'currentColor',
          opacity: 0.2,
        }),
        allocArea &&
          m('polygon', {
            points: allocArea,
            fill: 'var(--pf-color-primary)',
            opacity: 0.22,
          }),
        reservedLine &&
          m('polyline', {
            'points': reservedLine,
            'fill': 'none',
            'stroke': 'currentColor',
            'stroke-width': 1.5,
            'stroke-dasharray': '5 4',
            'opacity': 0.55,
          }),
        allocLine &&
          m('polyline', {
            'points': allocLine,
            'fill': 'none',
            'stroke': 'var(--pf-color-primary)',
            'stroke-width': 2,
          }),
        points.map((pt) =>
          m(
            'g',
            {
              'role': 'button',
              'tabindex': 0,
              'aria-label': `Inspect memory at +${Duration.humanise(pt.ts - data.span.ts)}: ${formatBytes(pt.allocatedBytes)} allocated`,
              'onclick': () => {
                this.selectedPointId = pt.id;
              },
              'onkeydown': (e: KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  this.selectedPointId = pt.id;
                }
              },
            },
            m('circle', {
              cx: x(pt.ts),
              cy: y(pt.allocatedBytes),
              r: selected?.id === pt.id ? 5 : 2.5,
              fill:
                selected?.id === pt.id
                  ? 'currentColor'
                  : 'var(--pf-color-primary)',
            }),
            m(
              'circle',
              {
                cx: x(pt.ts),
                cy: y(pt.allocatedBytes),
                r: 10,
                fill: 'transparent',
              },
              m(
                'title',
                `${formatBytes(pt.allocatedBytes)} allocated (${pt.deltaBytes >= 0n ? '+' : ''}${formatBytes(pt.deltaBytes)}) at +${Duration.humanise(pt.ts - data.span.ts)}`,
              ),
            ),
          ),
        ),
        m('text', {x: 40, y: 200, fill: 'currentColor'}, '0 s'),
        m(
          'text',
          {'x': 960, 'y': 200, 'text-anchor': 'end', 'fill': 'currentColor'},
          Duration.humanise(BigInt(Math.max(0, end - start))),
        ),
        m(
          'text',
          {x: 40, y: 14, fill: 'currentColor'},
          `Peak: ${formatBytes(BigInt(Math.round(peak)))}`,
        ),
      ),
      m(
        'p.pf-pytorch-workload__message',
        'Solid line and shaded area: total allocated tensor memory. ',
        peakRes > 0 ? 'Dashed line: caching allocator reserved memory. ' : '',
        'Select a point on the curve to inspect that allocation event.',
      ),
      selected &&
        m(
          '.pf-pytorch-memory__selected',
          m(
            'strong',
            `${formatBytes(selected.allocatedBytes)} allocated (${selected.deltaBytes >= 0n ? '+' : ''}${formatBytes(selected.deltaBytes)}) at +${Duration.humanise(selected.ts - data.span.ts)}`,
          ),
          selected.operator &&
            m('span.pf-pytorch-workload__message', ` · ${selected.operator}`),
          trace &&
            m(Button, {
              'icon': 'open_in_new',
              'compact': true,
              'variant': ButtonVariant.Minimal,
              'className': 'pf-pytorch-timeline-link',
              'aria-label': 'Open memory event in timeline',
              'title': 'Open memory event in timeline',
              'onclick': () => {
                trace.timeline.panSpanIntoView(
                  selected.ts,
                  Time.add(selected.ts, 1_000n),
                  {align: 'zoom', margin: 0.1},
                );
                trace.selection.selectSqlEvent('slice', selected.id, {
                  scrollToSelection: true,
                });
                navigate(trace, '/viewer');
              },
            }),
        ),
      largestChanges.length > 0 && [
        m('h3.pf-pytorch-subheading', 'Largest allocation changes'),
        m(
          'table.pf-pytorch-session-table.pf-pytorch-memory-changes-table',
          m(
            'thead',
            m(
              'tr',
              changeColumns.map(([col, label]) => {
                const active = this.changeSortColumn === col;
                return m(
                  'th.pf-pytorch-sortable',
                  {
                    'data-label': label,
                    'className': active
                      ? 'pf-pytorch-sortable--active'
                      : undefined,
                    'aria-sort': active
                      ? this.changeSortDirection === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : 'none',
                    'tabindex': 0,
                    'title': 'Sort by ' + label.toLowerCase(),
                    'onclick': () => this.toggleChangeSort(col),
                    'onkeydown': (e: KeyboardEvent) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        this.toggleChangeSort(col);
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
            largestChanges.map((pt) =>
              m(
                'tr.pf-pytorch-session-row',
                {
                  key: pt.id,
                  onclick: () => {
                    this.selectedPointId = pt.id;
                  },
                },
                m(
                  'td.pf-pytorch-session-name',
                  {'data-label': 'Source'},
                  m(
                    '.pf-pytorch-operator-name-group',
                    pt.operator && onFocusOperator
                      ? m(Button, {
                          label: pt.operator,
                          compact: true,
                          shrink: true,
                          variant: ButtonVariant.Minimal,
                          className: 'pf-pytorch-prompt-link',
                          title: 'Inspect operator: ' + pt.operator,
                          onclick: (e: MouseEvent) => {
                            e.stopPropagation();
                            if (pt.operator) onFocusOperator(pt.operator);
                          },
                        })
                      : m('span', pt.operator ?? '[memory]'),
                    trace &&
                      m(Button, {
                        'icon': 'open_in_new',
                        'compact': true,
                        'variant': ButtonVariant.Minimal,
                        'className': 'pf-pytorch-timeline-link',
                        'aria-label': 'Open memory event in timeline',
                        'title': 'Open memory event in timeline',
                        'onclick': (e: MouseEvent) => {
                          e.stopPropagation();
                          trace.timeline.panSpanIntoView(
                            pt.ts,
                            Time.add(pt.ts, 1_000n),
                            {align: 'zoom', margin: 0.1},
                          );
                          trace.selection.selectSqlEvent('slice', pt.id, {
                            scrollToSelection: true,
                          });
                          navigate(trace, '/viewer');
                        },
                      }),
                  ),
                ),
                m(
                  'td',
                  {'data-label': 'Change'},
                  (pt.deltaBytes >= 0n ? '+' : '') + formatBytes(pt.deltaBytes),
                ),
                m(
                  'td',
                  {'data-label': 'Total allocated'},
                  formatBytes(pt.allocatedBytes),
                ),
                peakRes > 0 &&
                  m(
                    'td',
                    {'data-label': 'Total reserved'},
                    formatBytes(pt.reservedBytes),
                  ),
                m(
                  'td',
                  {'data-label': 'Time'},
                  '+' + Duration.humanise(pt.ts - data.span.ts),
                ),
              ),
            ),
          ),
        ),
        allChanges.length > 10 &&
          m(
            '.pf-pytorch-function__more',
            m(Button, {
              label: this.showAllChanges
                ? 'Show top 10 allocation changes'
                : `Show all ${allChanges.length.toLocaleString()} allocation changes`,
              onclick: () => {
                this.showAllChanges = !this.showAllChanges;
              },
            }),
          ),
      ],
    );
  }

  view({
    attrs: {trace, data, onFocusOperator},
  }: m.CVnode<{
    trace?: Trace;
    data: ProfilerSpanData;
    onFocusOperator?: (name: string) => void;
  }>) {
    if (data.memory.length === 0) {
      return m(
        'p.pf-pytorch-workload__message',
        'No tensor memory events were recorded in this profiler span.',
      );
    }
    const sortedMemories = this.sortMemories(data, data.memory);
    const defaultDevice =
      sortedMemories.find((m) => m.deviceType !== 0) ?? sortedMemories[0];
    const activeDevice =
      data.memory.find((m) => this.deviceKey(m) === this.selectedDeviceKey) ??
      defaultDevice;
    if (activeDevice === undefined) return null;
    const allPoints = data.memoryPoints ?? [];
    const devicePoints = allPoints.filter(
      (pt) =>
        pt.deviceType === activeDevice.deviceType &&
        pt.deviceId === activeDevice.deviceId,
    );
    const synthPoints: MemoryTimelinePoint[] =
      devicePoints.length > 0
        ? devicePoints
        : [
            {
              id: 0,
              ts: data.span.ts,
              deviceType: activeDevice.deviceType,
              deviceId: activeDevice.deviceId,
              deltaBytes: activeDevice.peakAllocated ?? 0n,
              allocatedBytes: activeDevice.peakAllocated ?? 0n,
              reservedBytes: activeDevice.peakReserved ?? 0n,
              operator: null,
            },
          ];

    const columns: Array<[string, string]> = [
      ['device', 'Tensor device'],
      ['events', 'Allocation events'],
      ['allocated', 'Peak allocated'],
      ['reserved', 'Peak reserved'],
      ['expand', ''],
    ];

    return m(
      '.pf-pytorch-memory',
      this.renderChart(trace, data, activeDevice, synthPoints, onFocusOperator),
      m('h3.pf-pytorch-subheading', 'Peak usage by device'),
      m(
        'table.pf-pytorch-session-table',
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              if (key === 'expand') {
                return m('th', {'aria-label': 'Expand memory device'});
              }
              const col = key as MemorySortColumn;
              const active = this.sortColumn === col;
              return m(
                'th.pf-pytorch-sortable',
                {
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
          sortedMemories.flatMap((memory) => {
            const key = this.deviceKey(memory);
            const label = this.deviceLabel(data, memory);
            const isExpanded = this.expandedDevices.has(key);
            const toggle = () => {
              this.selectedDeviceKey = key;
              if (isExpanded) {
                this.expandedDevices.delete(key);
              } else {
                this.expandedDevices.add(key);
              }
            };
            return [
              m(
                'tr.pf-pytorch-session-row',
                {
                  key,
                  className: isExpanded
                    ? 'pf-pytorch-session-row--expanded'
                    : undefined,
                  onclick: toggle,
                },
                m(
                  'td.pf-pytorch-session-name',
                  {'data-label': 'Tensor device'},
                  label,
                ),
                m(
                  'td',
                  {'data-label': 'Allocation events'},
                  memory.events.toLocaleString(),
                ),
                m(
                  'td',
                  {'data-label': 'Peak allocated'},
                  formatBytes(memory.peakAllocated),
                ),
                m(
                  'td',
                  {'data-label': 'Peak reserved'},
                  memory.deviceType === 0
                    ? 'Not applicable'
                    : formatBytes(memory.peakReserved),
                ),
                m(
                  'td',
                  {'data-label': ''},
                  m(Button, {
                    'icon': isExpanded ? 'expand_less' : 'expand_more',
                    'aria-label':
                      (isExpanded ? 'Hide' : 'Show') + ' details for ' + label,
                    'aria-expanded': String(isExpanded),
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
                      'tr.pf-pytorch-session-expanded',
                      {key: key + ':expanded'},
                      m(
                        'td',
                        {colSpan: columns.length},
                        m(
                          '.pf-pytorch-session-details',
                          sessionFact('Tensor device', label),
                          sessionFact(
                            'Allocation events',
                            memory.events.toLocaleString(),
                          ),
                          sessionFact(
                            'Peak allocated',
                            formatBytes(memory.peakAllocated),
                          ),
                          sessionFact(
                            'Peak reserved',
                            memory.deviceType === 0
                              ? 'Not applicable'
                              : formatBytes(memory.peakReserved),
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
    );
  }
}

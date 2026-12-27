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
  disclosureRow,
  keepDisclosureKeysLocal,
} from '../../core/embedder/agentprof_disclosure';
import {Duration, type duration} from '../../base/time';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {
  isString,
  unsavedState,
  type SavedSet,
  type SavedValue,
  type ViewState,
  TableState,
} from '../../core/embedder/agentprof_view_state';
import {Accordion, AccordionSection} from '../../widgets/accordion';
import {Button, ButtonVariant} from '../../widgets/button';
import {
  loadKernelInstanceMetrics,
  type CallInstanceRow,
  type KernelSummary,
} from './overview_data';
import {
  classifyMetricDelta,
  renderCountWithDelta,
  renderDurationWithDelta,
  renderMetricDelta,
  type MetricPolarity,
} from './workload';
import {
  CallInstancesSection,
  renderAggregateNameButton,
  renderCopyableKernelName,
  sessionFact,
  shareBar,
} from './waterfall';

type KernelSortColumn =
  'name' | 'share' | 'total' | 'mean' | 'p90' | 'p99' | 'calls';

interface KernelMetricItem {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly value: number | string;
  readonly polarity?: MetricPolarity;
}

interface KernelMetricSection {
  readonly title: string;
  readonly description: string;
  readonly rows: ReadonlyArray<KernelMetricItem>;
}

function formatNum(val: number, decimals = 2): string {
  if (!Number.isFinite(val)) return String(val);
  if (Number.isInteger(val)) return val.toLocaleString();
  return val.toFixed(decimals);
}

function renderPercentBar(value: number, baseline?: number): m.Children {
  const clamp = (x: number) => Math.max(0, Math.min(100, x));
  const curLabel = `${formatNum(value, 2)}%`;
  if (baseline !== undefined && Number.isFinite(baseline)) {
    const diff = value - baseline;
    const sign = diff >= 0 ? '+' : '';
    const diffLabel = `${sign}${formatNum(diff, 2)}`;
    const pctDiffLabel =
      baseline === 0
        ? diff === 0
          ? '+0%'
          : `${sign}inf%`
        : `${diff >= 0 ? '+' : ''}${formatNum((diff / baseline) * 100, 2)}%`;
    const overlay = `${curLabel} (${diffLabel}) (${pctDiffLabel})`;
    return m(
      '.pf-pytorch-pct-bar.pf-pytorch-pct-bar--dual',
      m(
        '.pf-pytorch-pct-bar__track',
        m('.pf-pytorch-pct-bar__fill', {
          style: {width: `${clamp(value)}%`},
        }),
      ),
      m(
        '.pf-pytorch-pct-bar__track',
        m('.pf-pytorch-pct-bar__fill--baseline', {
          style: {width: `${clamp(baseline)}%`},
        }),
      ),
      m('.pf-pytorch-pct-bar__label', overlay),
    );
  }
  return m(
    '.pf-pytorch-pct-bar',
    m(
      '.pf-pytorch-pct-bar__track',
      m('.pf-pytorch-pct-bar__fill', {style: {width: `${clamp(value)}%`}}),
    ),
    m('.pf-pytorch-pct-bar__label', curLabel),
  );
}

function renderMetricValue(
  item: KernelMetricItem,
  baselineItem?: KernelMetricItem,
): m.Children {
  const val = item.value;
  const baseVal = baselineItem?.value;
  if (item.unit === '%' && typeof val === 'number') {
    return renderPercentBar(
      val,
      typeof baseVal === 'number' ? baseVal : undefined,
    );
  }
  const formatted =
    typeof val === 'number'
      ? item.unit === 'ns'
        ? Duration.humanise(BigInt(Math.round(val)))
        : formatNum(val)
      : String(val);
  if (baseVal === undefined) return formatted;
  if (typeof val === 'number' && typeof baseVal === 'number') {
    const diff = val - baseVal;
    const sign = diff >= 0 ? '+' : '';
    const diffFormatted =
      item.unit === 'ns'
        ? sign +
          (diff < 0
            ? '-' + Duration.humanise(BigInt(Math.round(-diff)))
            : Duration.humanise(BigInt(Math.round(diff))))
        : sign + formatNum(diff, 2);
    const pctStr =
      baseVal === 0
        ? diff === 0
          ? '+0%'
          : `${sign}inf%`
        : `${diff >= 0 ? '+' : ''}${formatNum((diff / baseVal) * 100, 2)}%`;
    const polarity =
      item.polarity ?? (item.unit === 'ns' ? 'lower_is_better' : 'neutral');
    return m(
      'span.pf-pytorch-metric-diff',
      formatted,
      renderMetricDelta(
        `(${diffFormatted}) (${pctStr})`,
        classifyMetricDelta(val, baseVal, polarity),
        true,
      ),
    );
  }
  if (String(val) !== String(baseVal)) {
    return m(
      'span.pf-pytorch-metric-diff',
      formatted,
      m('span.pf-pytorch-metric-diff__delta', ` → ${baseVal}`),
    );
  }
  return formatted;
}

function buildKernelAggregateMetricSections(
  kernel: KernelSummary,
): KernelMetricSection[] {
  const meanNs = Number(kernel.total) / Math.max(1, kernel.count);
  const minNs = Number(kernel.minDuration ?? kernel.sampleDuration);
  const p50Ns = Number(kernel.p50Duration ?? Math.round(meanNs));
  const p90Ns = Number(kernel.p90Duration ?? Math.round(meanNs));
  const p95Ns = Number(kernel.p95Duration ?? Math.round(p90Ns));
  const p99Ns = Number(
    kernel.p99Duration ?? kernel.maxDuration ?? Math.round(p95Ns),
  );
  const maxNs = Number(kernel.maxDuration ?? kernel.sampleDuration);

  return [
    {
      title: 'Execution & Timing',
      description:
        'Aggregated execution timing across all launches of this kernel in the selected profile.',
      rows: [
        {id: 'exec.calls', label: 'Launches', unit: '', value: kernel.count},
        {
          id: 'exec.total_ns',
          label: 'Total Duration',
          unit: 'ns',
          value: Number(kernel.total),
        },
        {
          id: 'exec.mean_ns',
          label: 'Mean Duration',
          unit: 'ns',
          value: meanNs,
        },
        {
          id: 'exec.p50_ns',
          label: 'Median (P50) Duration',
          unit: 'ns',
          value: p50Ns,
        },
        {
          id: 'exec.p90_ns',
          label: 'P90 Duration',
          unit: 'ns',
          value: p90Ns,
        },
        {
          id: 'exec.p95_ns',
          label: 'P95 Duration',
          unit: 'ns',
          value: p95Ns,
        },
        {
          id: 'exec.p99_ns',
          label: 'P99 Duration',
          unit: 'ns',
          value: p99Ns,
        },
        {id: 'exec.min_ns', label: 'Min Duration', unit: 'ns', value: minNs},
        {id: 'exec.max_ns', label: 'Max Duration', unit: 'ns', value: maxNs},
      ],
    },
  ];
}

function buildKernelInstanceMetricSections(
  m: Readonly<Record<string, number | string>>,
): KernelMetricSection[] {
  const sections: KernelMetricSection[] = [];

  const occupancyDefs: Array<[string, string, string]> = [
    ['sm__maximum_warps_per_active_cycle_pct', 'Theoretical Occupancy', '%'],
    [
      'sm__maximum_warps_avg_per_active_cycle',
      'Theoretical Active Warps per SM',
      'warp',
    ],
    ['occupancy_limit_blocks', 'Block Limit SM', 'block'],
    ['occupancy_limit_registers', 'Block Limit Registers', 'block'],
    ['occupancy_limit_shared_mem', 'Block Limit Shared Memory', 'block'],
    ['occupancy_limit_warps', 'Block Limit Warps', 'block'],
    ['occupancy_limit_barriers', 'Block Limit Barriers', 'block'],
  ];
  const occupancyRows: KernelMetricItem[] = [];
  for (const [id, label, unit] of occupancyDefs) {
    if (m[id] !== undefined) {
      occupancyRows.push({id, label, unit, value: m[id]});
    }
  }
  if (occupancyRows.length > 0) {
    sections.push({
      title: 'Occupancy',
      description:
        'Ratio of active warps per multiprocessor to the maximum supported by the hardware, along with per-resource block limits.',
      rows: occupancyRows,
    });
  }

  const launchRows: KernelMetricItem[] = [];
  if (m['workgroup_size'] !== undefined) {
    launchRows.push({
      id: 'workgroup_size',
      label: 'Block Size',
      unit: '',
      value: m['workgroup_size'],
    });
  }
  if (
    m['launch.workgroup_size.x'] !== undefined &&
    m['launch.workgroup_size.y'] !== undefined &&
    m['launch.workgroup_size.z'] !== undefined
  ) {
    launchRows.push({
      id: 'launch.block_dims',
      label: 'Block Dimensions',
      unit: '',
      value: `(${m['launch.workgroup_size.x']}, ${m['launch.workgroup_size.y']}, ${m['launch.workgroup_size.z']})`,
    });
  }
  if (m['grid_size'] !== undefined) {
    launchRows.push({
      id: 'grid_size',
      label: 'Grid Size',
      unit: '',
      value: m['grid_size'],
    });
  }
  if (
    m['launch.grid_size.x'] !== undefined &&
    m['launch.grid_size.y'] !== undefined &&
    m['launch.grid_size.z'] !== undefined
  ) {
    launchRows.push({
      id: 'launch.grid_dims',
      label: 'Grid Dimensions',
      unit: '',
      value: `(${m['launch.grid_size.x']}, ${m['launch.grid_size.y']}, ${m['launch.grid_size.z']})`,
    });
  }
  if (m['launch__pe_tile_size'] !== undefined) {
    launchRows.push({
      id: 'launch__pe_tile_size',
      label: 'PE Tile Size',
      unit: 'PEs',
      value: m['launch__pe_tile_size'],
    });
  }
  if (
    m['launch__pe_tile_x'] !== undefined &&
    m['launch__pe_tile_y'] !== undefined
  ) {
    launchRows.push({
      id: 'launch__pe_tile_dims',
      label: 'PE Tile Dimensions',
      unit: '',
      value: `(${m['launch__pe_tile_x']}, ${m['launch__pe_tile_y']})`,
    });
  }
  const extraLaunchDefs: Array<[string, string, string]> = [
    ['launch__ls_per_pe', 'LS Per PE', 'KiB'],
    ['launch__layer_count', 'Layers Per Job', ''],
    ['job_name', 'Parent Job', ''],
    ['executable_id', 'Executable ID', ''],
    ['layer_id', 'Layer ID', ''],
    ['thread_count', 'Threads', 'thread'],
    ['registers_per_thread', 'Registers Per Thread', 'register/thread'],
    [
      'allocatedRegistersPerBlock',
      'Allocated Registers Per Block',
      'register/block',
    ],
    ['shared_mem_dynamic', 'Dynamic Shared Memory Per Block', 'byte/block'],
    ['shared_mem_static', 'Static Shared Memory Per Block', 'byte/block'],
    [
      'allocatedSharedMemPerBlock',
      'Allocated Shared Memory Per Block',
      'byte/block',
    ],
    ['waves_per_multiprocessor', 'Waves Per SM', ''],
    ['blocks per SM', 'Blocks Per SM', ''],
    ['barriers_per_block', 'Barriers Per Block', ''],
    ['func_cache_config', 'Function Cache Configuration', ''],
    ['stream', 'Stream', ''],
  ];
  for (const [id, label, unit] of extraLaunchDefs) {
    if (m[id] !== undefined) {
      launchRows.push({id, label, unit, value: m[id]});
    }
  }
  if (launchRows.length > 0) {
    sections.push({
      title: 'Launch Statistics',
      description:
        'Configuration used to launch the kernel, defining grid/block dimensions and per-unit resources.',
      rows: launchRows,
    });
  }

  const memoryDefs: Array<[string, string, string]> = [
    [
      'mem__throughput.avg.pct_of_peak_sustained_elapsed',
      'Memory Throughput',
      '%',
    ],
    [
      'llc__throughput.avg.pct_of_peak_sustained_elapsed',
      'LLC Throughput',
      '%',
    ],
    [
      'hbm__throughput.avg.pct_of_peak_sustained_elapsed',
      'HBM Throughput',
      '%',
    ],
    ['llc__read_hit_rate.pct', 'LLC Read Hit Rate', '%'],
    ['llc__write_hit_rate.pct', 'LLC Write Hit Rate', '%'],
    ['llc__evictions.sum', 'LLC Evictions', 'lines'],
    ['llc__bytes.sum', 'LLC Bytes', 'byte'],
    ['hbm__bytes.sum', 'HBM Bytes', 'byte'],
    ['hbm__partial_write_rate.pct', 'HBM Partial Writes', '%'],
  ];
  const memoryRows: KernelMetricItem[] = [];
  for (const [id, label, unit] of memoryDefs) {
    if (m[id] !== undefined) {
      memoryRows.push({id, label, unit, value: m[id]});
    }
  }
  if (memoryRows.length > 0) {
    sections.push({
      title: 'Memory Workload Analysis',
      description:
        'Last level cache (LLC) and off-chip HBM throughput (% of theoretical peak), byte traffic, and cache hit rates.',
      rows: memoryRows,
    });
  }
  return sections;
}

function renderKernelMetricSections(
  sections: ReadonlyArray<KernelMetricSection>,
  baselineSections: ReadonlyArray<KernelMetricSection> | undefined,
  open: SavedSet<string>,
): m.Children {
  if (sections.length === 0) return null;
  const baselineMap = new Map<string, KernelMetricItem>();
  if (baselineSections) {
    for (const sec of baselineSections) {
      for (const row of sec.rows) {
        baselineMap.set(row.id, row);
      }
    }
  }
  return m(
    '.pf-pytorch-kernel-sections',
    {
      onkeydown: keepDisclosureKeysLocal,
      // The accordion keeps to itself what is open. Toggle events don't bubble.
      oncreate: ({dom}: m.VnodeDOM) =>
        dom.addEventListener(
          'toggle',
          ({target}) => {
            if (!(target instanceof HTMLDetailsElement)) return;
            const title = target.querySelector(
              '.pf-accordion__header-content',
            )?.textContent;
            if (!title) return;
            if (target.open) open.add(title);
            else open.delete(title);
          },
          true,
        ),
    },
    m(
      Accordion,
      {multi: true},
      sections.map((sec) => {
        const half = Math.ceil(sec.rows.length / 2);
        const pairs: Array<[KernelMetricItem, KernelMetricItem?]> = [];
        for (let i = 0; i < half; i++) {
          const left = sec.rows[i];
          if (left !== undefined) {
            pairs.push([left, sec.rows[half + i]]);
          }
        }
        return m(
          AccordionSection,
          {
            key: sec.title,
            summary: sec.title,
            defaultOpen: open.has(sec.title),
          },
          m(
            'table.pf-pytorch-kernel-metric-table',
            m('caption', sec.description),
            m(
              'tbody',
              pairs.map(([left, right]) => {
                const leftLabel =
                  left.unit && left.unit !== 'ns'
                    ? `${left.label} [${left.unit}]`
                    : left.label;
                const rightLabel =
                  right && right.unit && right.unit !== 'ns'
                    ? `${right.label} [${right.unit}]`
                    : (right?.label ?? '');
                return m(
                  'tr',
                  m('td.pf-pytorch-kernel-metric-table__label', leftLabel),
                  m(
                    'td.pf-pytorch-kernel-metric-table__value',
                    renderMetricValue(left, baselineMap.get(left.id)),
                  ),
                  m(
                    'td.pf-pytorch-kernel-metric-table__label.pf-pytorch-kernel-metric-table__label--right',
                    rightLabel,
                  ),
                  m(
                    'td.pf-pytorch-kernel-metric-table__value',
                    right
                      ? renderMetricValue(right, baselineMap.get(right.id))
                      : '',
                  ),
                );
              }),
            ),
          ),
        );
      }),
    ),
  );
}

const instanceMetricsCache = new WeakMap<
  ViewHost,
  Map<number, Readonly<Record<string, number | string>>>
>();

class KernelInstanceDetails implements m.ClassComponent<{
  readonly host: ViewHost;
  readonly state: ViewState;
  readonly kernel: KernelSummary;
  readonly baseline?: KernelSummary;
  readonly instance: CallInstanceRow;
}> {
  private loadedId?: number;
  private loadedMetrics?: Readonly<Record<string, number | string>>;

  oninit({
    attrs,
  }: m.CVnode<{
    readonly host: ViewHost;
    readonly state: ViewState;
    readonly kernel: KernelSummary;
    readonly baseline?: KernelSummary;
    readonly instance: CallInstanceRow;
  }>) {
    this.ensureLoaded(attrs.host, attrs.instance.id);
  }

  onbeforeupdate({
    attrs,
  }: m.CVnode<{
    readonly host: ViewHost;
    readonly state: ViewState;
    readonly kernel: KernelSummary;
    readonly baseline?: KernelSummary;
    readonly instance: CallInstanceRow;
  }>) {
    this.ensureLoaded(attrs.host, attrs.instance.id);
  }

  private ensureLoaded(host: ViewHost, sliceId: number) {
    if (this.loadedId === sliceId && this.loadedMetrics !== undefined) return;
    this.loadedId = sliceId;
    let map = instanceMetricsCache.get(host);
    if (!map) {
      map = new Map<number, Readonly<Record<string, number | string>>>();
      instanceMetricsCache.set(host, map);
    }
    const cached = map.get(sliceId);
    if (cached) {
      this.loadedMetrics = cached;
      return;
    }
    const engine = host.engine as {query?: unknown};
    if (typeof engine?.query !== 'function') return;
    void loadKernelInstanceMetrics(host.engine, sliceId)
      .then((metrics) => {
        if (Object.keys(metrics).length > 0) {
          map!.set(sliceId, metrics);
          if (this.loadedId === sliceId) {
            this.loadedMetrics = metrics;
            m.redraw();
          }
        }
      })
      .catch(() => {});
  }

  view({
    attrs: {kernel, baseline, state},
  }: m.CVnode<{
    readonly host: ViewHost;
    readonly state: ViewState;
    readonly kernel: KernelSummary;
    readonly baseline?: KernelSummary;
    readonly instance: CallInstanceRow;
  }>) {
    const metrics = this.loadedMetrics ?? kernel.metrics ?? {};
    const sections = buildKernelInstanceMetricSections(metrics);
    const baselineSections = baseline?.metrics
      ? buildKernelInstanceMetricSections(baseline.metrics)
      : undefined;
    return renderKernelMetricSections(
      sections,
      baselineSections,
      state.names('metrics'),
    );
  }
}

export interface KernelTableAttrs {
  // When embedded in a step, never fetch same-name launches from the entire profile.
  readonly instancesByName?: ReadonlyMap<
    string,
    ReadonlyArray<CallInstanceRow>
  >;
  readonly host: ViewHost;
  readonly kernels: ReadonlyArray<KernelSummary>;
  readonly totalKernelTime?: duration;
  readonly limit?: number;
  readonly defaultLimit?: number;
  /** Keeps open rows and sorting. Without it, they last as long as the table. */
  readonly state?: ViewState;
  readonly focusedKernel?: string;
  readonly baselineKernel?: KernelSummary;
  readonly onSetBaseline?: (kernel: KernelSummary | undefined) => void;
  readonly onFocusKernel?: (name: string) => void;
  readonly nested?: boolean;
  // Kernels of a baseline run by name: each row shows its change from the
  // baseline kernel of the same name.
  readonly baselineKernels?: ReadonlyMap<string, KernelSummary>;
  readonly baselineTotalKernelTime?: duration;
}

// Mean, P90 and P99 duration of a kernel, falling back as the table does.
function kernelTimes(kernel: KernelSummary) {
  const mean = kernel.total / BigInt(kernel.count);
  const p90 = kernel.p90Duration ?? mean;
  const p95 = kernel.p95Duration ?? p90;
  const p99 = kernel.p99Duration ?? kernel.maxDuration ?? p95;
  return {mean, p90, p99};
}

export class KernelTable implements m.ClassComponent<KernelTableAttrs> {
  private state!: ViewState;
  private table!: TableState<KernelSortColumn>;

  oninit({attrs}: m.CVnode<KernelTableAttrs>) {
    this.state = attrs.state ?? unsavedState();
    this.table = new TableState(this.state, 'total');
    this.localBaseline = this.state.optional('baseline', isString);
  }

  private localBaseline!: SavedValue<string | undefined>;
  private lastScrolledKernel?: string;

  oncreate({dom, attrs}: m.CVnodeDOM<KernelTableAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  onupdate({dom, attrs}: m.CVnodeDOM<KernelTableAttrs>) {
    this.scrollToFocused(dom, attrs);
  }

  private scrollToFocused(
    dom: Element,
    {focusedKernel, nested}: KernelTableAttrs,
  ) {
    if (nested || !focusedKernel || this.lastScrolledKernel === focusedKernel) {
      return;
    }
    this.lastScrolledKernel = focusedKernel;
    const row = [...dom.querySelectorAll<HTMLElement>('[data-kernel]')].find(
      (el) => el.getAttribute('data-kernel') === focusedKernel,
    );
    row?.scrollIntoView?.({block: 'center'});
  }

  private toggleSort(column: KernelSortColumn) {
    this.table.sortBy(column, column === 'name' ? 'asc' : 'desc');
  }

  private sortKernels(kernels: ReadonlyArray<KernelSummary>): KernelSummary[] {
    const dir = this.table.sortDirection === 'asc' ? 1 : -1;
    return [...kernels].sort((a, b) => {
      let cmp = 0;
      switch (this.table.sortColumn) {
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
      }
      return cmp !== 0 ? cmp * dir : a.name.localeCompare(b.name);
    });
  }

  private renderMetricSections(
    kernel: KernelSummary,
    baseline: KernelSummary | undefined,
    state: ViewState,
  ): m.Children {
    return renderKernelMetricSections(
      buildKernelAggregateMetricSections(kernel),
      baseline ? buildKernelAggregateMetricSections(baseline) : undefined,
      state.names('metrics'),
    );
  }

  view({
    attrs: {
      host,
      kernels,
      instancesByName,
      totalKernelTime,
      limit,
      defaultLimit,
      focusedKernel,
      baselineKernel,
      onSetBaseline,
      onFocusKernel,
      nested,
      baselineKernels,
      baselineTotalKernelTime,
    },
  }: m.CVnode<KernelTableAttrs>) {
    if (kernels.length === 0) {
      return m(
        'p.pf-pytorch-workload__message',
        'No device kernels recorded for this profile.',
      );
    }
    const expandedSet = this.table.open;
    const activeBaseline =
      baselineKernel ??
      kernels.find((kernel) => kernel.name === this.localBaseline.get());
    const setBaseline = (next: KernelSummary | undefined) => {
      if (onSetBaseline) {
        onSetBaseline(next);
      } else {
        this.localBaseline.set(next?.name);
      }
    };
    const sumTotal =
      totalKernelTime ?? kernels.reduce((sum, k) => sum + k.total, 0n);
    const columns: Array<[string, string]> = [
      ['name', 'Kernel'],
      ['share', 'Compute share'],
      ['total', 'Total time'],
      ['mean', 'Mean time'],
      ['p90', 'P90'],
      ['p99', 'P99'],
      ['calls', 'Calls'],
    ];
    const sorted = this.sortKernels(kernels);
    const focusedOutsideDefault =
      !nested &&
      defaultLimit !== undefined &&
      focusedKernel !== undefined &&
      sorted.findIndex((k) => k.name === focusedKernel) >= defaultLimit;
    const isShowingAll = this.table.showAll || focusedOutsideDefault;
    const visibleKernels =
      limit !== undefined
        ? sorted.slice(0, limit)
        : defaultLimit !== undefined && !isShowingAll
          ? sorted.slice(0, defaultLimit)
          : sorted;
    return m(
      '.pf-pytorch-kernels',
      activeBaseline &&
        m(
          '.pf-pytorch-baseline-banner',
          m('span.pf-pytorch-baseline-banner__swatch'),
          m(
            'span.pf-pytorch-baseline-banner__text',
            'Baseline kernel: ',
            m('code', activeBaseline.name),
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
        'table.pf-pytorch-session-table',
        {
          className: nested ? 'pf-pytorch-session-table--subagents' : undefined,
        },
        m(
          'thead',
          m(
            'tr',
            columns.map(([key, label]) => {
              const col = key as KernelSortColumn;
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
          visibleKernels.flatMap((kernel) => {
            const isExpanded = expandedSet.has(kernel.name);
            const isFocused = !nested && focusedKernel === kernel.name;
            const isBaseline = activeBaseline?.name === kernel.name;
            const base = baselineKernels?.get(kernel.name);
            const baseTimes = base ? kernelTimes(base) : undefined;
            const renderComputeShare = () =>
              shareBar(
                kernel.total,
                sumTotal,
                'Share of cumulative device kernel time',
                baselineTotalKernelTime === undefined ? undefined : base?.total,
                baselineTotalKernelTime,
              );
            const meanTime = kernel.total / BigInt(kernel.count);
            const p50Time = kernel.p50Duration ?? meanTime;
            const p90Time = kernel.p90Duration ?? meanTime;
            const p95Time = kernel.p95Duration ?? p90Time;
            const p99Time = kernel.p99Duration ?? kernel.maxDuration ?? p95Time;
            const toggle = () => {
              expandedSet.toggle(kernel.name);
            };
            const inspect =
              nested && !instancesByName
                ? () =>
                    onFocusKernel
                      ? onFocusKernel(kernel.name)
                      : host.openPage('/pytorch/accelerator')
                : undefined;
            const state = this.state.part(kernel.name);
            return [
              m(
                'tr.pf-pytorch-session-row.pf-pytorch-kernel-row',
                {
                  'key': kernel.name,
                  'data-kernel': nested ? undefined : kernel.name,
                  'className': [
                    isExpanded ? 'pf-pytorch-session-row--expanded' : '',
                    isFocused ? 'pf-pytorch-session-row--focused' : '',
                    isBaseline ? 'pf-pytorch-session-row--baseline' : '',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  ...disclosureRow(isExpanded, toggle),
                },
                m(
                  'td.pf-pytorch-session-name.pf-pytorch-kernels__name',
                  {'data-label': 'Kernel'},
                  renderAggregateNameButton({
                    name: kernel.name,
                    detailTitle:
                      (isExpanded ? 'Hide' : 'Show') +
                      ' details for ' +
                      kernel.name,
                    expanded: isExpanded,
                    onOpenDetail: toggle,
                    inspect,
                    inspectTitle: 'Inspect ' + kernel.name + ' in Accelerator',
                  }),
                ),
                m('td', {'data-label': 'Compute share'}, renderComputeShare()),
                m(
                  'td',
                  {'data-label': 'Total time'},
                  baselineKernels
                    ? renderDurationWithDelta(
                        Number(kernel.total),
                        base && Number(base.total),
                      )
                    : Duration.humanise(kernel.total),
                ),
                m(
                  'td',
                  {'data-label': 'Mean time'},
                  baselineKernels
                    ? renderDurationWithDelta(
                        Number(meanTime),
                        baseTimes && Number(baseTimes.mean),
                      )
                    : Duration.humanise(meanTime),
                ),
                m(
                  'td',
                  {'data-label': 'P90'},
                  baselineKernels
                    ? renderDurationWithDelta(
                        Number(p90Time),
                        baseTimes && Number(baseTimes.p90),
                      )
                    : Duration.humanise(p90Time),
                ),
                m(
                  'td',
                  {'data-label': 'P99'},
                  baselineKernels
                    ? renderDurationWithDelta(
                        Number(p99Time),
                        baseTimes && Number(baseTimes.p99),
                      )
                    : Duration.humanise(p99Time),
                ),
                m(
                  'td',
                  {'data-label': 'Calls'},
                  baselineKernels
                    ? renderCountWithDelta(kernel.count, base?.count)
                    : kernel.count.toLocaleString(),
                ),
              ),
              ...(isExpanded
                ? [
                    m(
                      'tr.pf-pytorch-session-expanded.pf-pytorch-kernel-expanded',
                      {key: kernel.name + ':expanded'},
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
                              setBaseline(isBaseline ? undefined : kernel);
                            },
                          }),
                          activeBaseline &&
                            !isBaseline &&
                            m(
                              'span.pf-pytorch-workload__message.pf-pytorch-kernel-detail-toolbar__compare',
                              {title: activeBaseline.name},
                              'Comparing metrics against baseline: ',
                              m('code', activeBaseline.name),
                            ),
                        ),
                        m(
                          '.pf-pytorch-session-details',
                          sessionFact(
                            'Kernel name',
                            renderCopyableKernelName(kernel.name),
                            kernel.name,
                          ),
                          sessionFact('Calls', kernel.count.toLocaleString()),
                          sessionFact(
                            'Total time',
                            Duration.humanise(kernel.total),
                          ),
                          sessionFact('Mean time', Duration.humanise(meanTime)),
                          sessionFact(
                            'Median (P50)',
                            Duration.humanise(p50Time),
                          ),
                          sessionFact('P90', Duration.humanise(p90Time)),
                          sessionFact('P95', Duration.humanise(p95Time)),
                          sessionFact('P99', Duration.humanise(p99Time)),
                          sessionFact('Compute share', renderComputeShare()),
                        ),
                        this.renderMetricSections(
                          kernel,
                          activeBaseline,
                          state,
                        ),
                        m(CallInstancesSection, {
                          host,
                          state: state.part('calls'),
                          kind: 'kernel',
                          instances: instancesByName?.get(kernel.name),
                          spanId: kernel.spanId,
                          name: kernel.name,
                          totalCount: kernel.count,
                          meanDuration: meanTime,
                          sampleId: kernel.sampleId,
                          sampleTs: kernel.sampleTs,
                          sampleDuration: kernel.sampleDuration,
                          ugpu: kernel.ugpu,
                          renderInstanceDetails: (inst) =>
                            m(KernelInstanceDetails, {
                              host,
                              state: state.part('calls').part(inst.id),
                              kernel,
                              baseline: activeBaseline,
                              instance: inst,
                            }),
                        }),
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
              ? `Show top ${defaultLimit} kernels`
              : `Show all ${sorted.length.toLocaleString()} kernels`,
            onclick: () => {
              this.table.showAll = !isShowingAll;
            },
          }),
        ),
    );
  }
}

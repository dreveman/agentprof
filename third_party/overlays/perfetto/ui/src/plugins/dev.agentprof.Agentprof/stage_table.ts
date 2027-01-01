// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {disclosureLabel, disclosureRow} from '../../core/embedder/agentprof_disclosure';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {isFlag, type ViewState} from '../../core/embedder/agentprof_view_state';
import {Button} from '../../widgets/button';
import {Duration, Time} from '../../base/time';
import type {SqlValue} from '../../trace_processor/query_result';
import {
  KernelTable, kernelShareBar, type KernelSummary, type CallInstanceRow,
} from '../org.pytorch.PyTorchProfiler/views';

type Row = Record<string, SqlValue>;
interface Attrs {host: ViewHost; rows: Row[]}
interface StageAttrs extends Attrs {state: ViewState}
interface NodeAttrs {rows: Row[]; state: ViewState}

export interface StepStageSegment {
  readonly stage: string;
  readonly gpuNs: number;
  readonly firstTs?: bigint;
}

const labels = new Map(Object.entries({
  attention: 'Attention', dense_ffn: 'Dense FFN', lm_head: 'LM head', sampling: 'Sampling',
  embedding: 'Embedding', expert_ffn: 'Expert FFN', moe_routing: 'MoE routing', moe_finalize: 'MoE finalize',
}));

const stageColors = new Map(Object.entries({
  embedding: '#56a67d',
  attention: '#3979e8',
  dense_ffn: '#18a389',
  moe_routing: '#cd77af',
  expert_ffn: '#2b908f',
  moe_finalize: '#9274ce',
  lm_head: '#d89535',
  sampling: '#bf7959',
  Unattributed: 'var(--pf-color-border)',
}));
const fallbackColors = ['#639bdb', '#9a9d60', '#748bcc', '#76959d', '#8c879f'];

export function stageName(key: string) {
  return labels.get(key) ?? key;
}

export function stageColor(key: string): string {
  const known = stageColors.get(key);
  if (known !== undefined) return known;
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return fallbackColors[Math.abs(hash) % fallbackColors.length]!;
}

export function toBigInt(value: SqlValue | undefined): bigint | undefined {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
  return undefined;
}

export function compareExecutionOrder(
  a: {key: string; first?: bigint; work: bigint},
  b: {key: string; first?: bigint; work: bigint},
  pinUnattributed: boolean,
  dir = 1,
): number {
  if (pinUnattributed) {
    const au = a.key === 'Unattributed' || a.key === '';
    const bu = b.key === 'Unattributed' || b.key === '';
    if (au !== bu) return au ? 1 : -1;
  }
  if (a.first !== undefined && b.first !== undefined) {
    if (a.first !== b.first) return a.first < b.first ? -dir : dir;
  } else if (a.first !== undefined || b.first !== undefined) {
    return a.first !== undefined ? -1 : 1;
  }
  if (a.work !== b.work) return a.work > b.work ? -1 : 1;
  return a.key.localeCompare(b.key);
}

/** Summarizes measured stage GPU work in execution order from step_evidence rows. */
export function stepStageSegments(evidenceRows: readonly Row[]): {segments: StepStageSegment[]; totalGpuNs: number} {
  const byStage = new Map<string, {gpuNs: number; firstTs?: bigint}>();
  for (const row of evidenceRows) {
    if (row.graph_key != null) continue;
    const stage = String(row.stage ?? 'Unattributed');
    const entry = byStage.get(stage) ?? {gpuNs: 0};
    if (typeof row.gpu_ns === 'bigint' || typeof row.gpu_ns === 'number') {
      entry.gpuNs += Number(row.gpu_ns);
    }
    const ts = toBigInt(row.ts);
    if (ts !== undefined && (entry.firstTs === undefined || ts < entry.firstTs)) {
      entry.firstTs = ts;
    }
    byStage.set(stage, entry);
  }
  const segments: StepStageSegment[] = [...byStage.entries()]
    .filter(([, v]) => v.gpuNs > 0)
    .map(([stage, v]) => ({stage, gpuNs: v.gpuNs, firstTs: stage === 'Unattributed' ? undefined : v.firstTs}))
    .sort((a, b) => compareExecutionOrder(
      {key: a.stage, first: a.firstTs, work: BigInt(Math.round(a.gpuNs))},
      {key: b.stage, first: b.firstTs, work: BigInt(Math.round(b.gpuNs))},
      true,
    ));
  const totalGpuNs = segments.reduce((acc, seg) => acc + seg.gpuNs, 0);
  return {segments, totalGpuNs};
}

function formatOffset(ns: bigint): string {
  if (ns <= 0n) return '+0.0 ms';
  const num = Number(ns);
  if (num < 1e6) return `+${Duration.humanise(ns)}`;
  const ms = num / 1e6;
  return `+${ms >= 100 ? ms.toFixed(1) : ms.toFixed(2)} ms`;
}

function group(rows: Row[], column: string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = String(row[column] ?? '');
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function sum(rows: Row[], column: string): bigint | undefined {
  let total: bigint | undefined;
  for (const row of rows) {
    const value = row[column];
    if (typeof value === 'bigint' || typeof value === 'number') {
      total = (total ?? 0n) + BigInt(value);
    }
  }
  return total;
}

function minBigInt(rows: Row[], column: string): bigint | undefined {
  let earliest: bigint | undefined;
  for (const row of rows) {
    const value = toBigInt(row[column]);
    if (value !== undefined && (earliest === undefined || value < earliest)) {
      earliest = value;
    }
  }
  return earliest;
}

// Provide the Accelerator table with both aggregates and the exact launch
// set. Its normal profile-wide name lookup would mix in other steps.
class StepKernels implements m.ClassComponent<StageAttrs> {
  private readonly instances = new Map<string, CallInstanceRow[]>();
  private readonly kernels: KernelSummary[] = [];

  oninit({attrs}: m.CVnode<StageAttrs>) {
    const timed = attrs.rows.filter(row => row.kernel_id != null && row.gpu_ns != null);
    for (const [name, rows] of group(timed, 'kernel_name')) {
      const instances = rows.sort((a, b) => Number(BigInt(String(a.ts)) - BigInt(String(b.ts))))
        .map((row, i) => ({index: i + 1, id: Number(row.kernel_id), launchId: Number(row.launch_id),
          layer: row.layer_id == null ? undefined : Number(row.layer_id),
          ts: Time.fromRaw(BigInt(String(row.ts))), duration: BigInt(String(row.gpu_ns))}));
      const first = instances[0];
      if (!first) continue;
      this.instances.set(name, instances);
      const times = instances.map(i => i.duration).sort((a, b) => Number(a - b));
      const percentile = (p: number) => times[Math.ceil(times.length * p) - 1];
      this.kernels.push({name, count: times.length, total: sum(rows, 'gpu_ns') ?? 0n,
        minDuration: times[0], p50Duration: percentile(.5), p90Duration: percentile(.9),
        p95Duration: percentile(.95), p99Duration: percentile(.99), maxDuration: percentile(1),
        sampleId: first.id, sampleTs: first.ts, sampleDuration: first.duration});
    }
  }

  view({attrs}: m.CVnode<StageAttrs>) {
    return m(KernelTable, {host: attrs.host, state: attrs.state, kernels: this.kernels,
      instancesByName: this.instances, nested: true, defaultLimit: 10});
  }
}

const NODE_LIMIT = 10;

// Kernel nodes of a graph definition. They have no timings to aggregate.
class GraphNodes implements m.ClassComponent<NodeAttrs> {
  view({attrs: {rows, state}}: m.CVnode<NodeAttrs>) {
    const showAll = state.value('showAll', isFlag, false);
    const hasLayer = rows.some(row => row.layer_id != null);
    const sorted = [...rows].sort((a, b) => Number(a.idx ?? 0) - Number(b.idx ?? 0));
    const visible = showAll.get() ? sorted : sorted.slice(0, NODE_LIMIT);
    return m('.pf-pytorch-workload-table-wrap',
      m('p.ap-muted', 'Kernel nodes in the graph definition. Capture indices are not CUDA node IDs; this recording cannot link them to timed launches.'),
      m('table.pf-pytorch-session-table.pf-pytorch-session-table--subagents',
        m('thead', m('tr', m('th', 'Node type'), hasLayer && m('th', 'Layer'), m('th', 'Segment'),
          m('th', 'Capture index'), m('th', 'GPU index'))),
        m('tbody', visible.map(row => m('tr.pf-pytorch-session-row.ap-stage-line',
          m('td', 'Kernel'), hasLayer && m('td', String(row.layer_id ?? '—')), m('td', String(row.segment ?? '—')),
          m('td', String(row.idx ?? '—')), m('td', String(row.gpu_idx ?? '—'))))),
      ),
      rows.length > NODE_LIMIT && m('.pf-pytorch-function__more', m(Button, {
        label: showAll.get() ? `Show first ${NODE_LIMIT} nodes` : `Show all ${rows.length.toLocaleString()} nodes`,
        onclick: () => {showAll.set(!showAll.get());},
      })),
    );
  }
}

// Kernels are aggregated over layers, which mostly repeat the same work.
// Launches and graph nodes say which layer they belong to.
const dimensions = ['stage', 'gap', 'op'] as const;
const headings = ['Stage', 'Attribution gap', 'Operation'];
const gaps = new Map([
  ['missing_stage_scope', 'No enclosing stage or operation'],
  ['missing_stage_label', 'Missing stage label'],
  ['unresolved_graph_node', 'Unresolved graph node mapping'],
  ['graph_launch', 'Launch of a whole graph'],
  ['unverified_correlation', 'Unverified launch correlation'],
  ['unverified_process', 'Unverified GPU process'],
]);

function nameFor(column: string, key: string) {
  if (column === 'stage') return stageName(key);
  if (column === 'gap') return gaps.get(key) ?? 'Unknown reason';
  return key || 'Unattributed';
}

function isUnattributedKey(column: string, key: string): boolean {
  return (column === 'stage' && key === 'Unattributed') || (column === 'op' && key === '');
}

type StageSortKey = 'name' | 'first' | 'share' | 'work' | 'cpu' | 'kernels';
type SortDirection = 'asc' | 'desc';
interface StageSort {column: StageSortKey; direction: SortDirection;}

const isStageSort = (value: unknown): value is StageSort => {
  const {column, direction} = (value ?? {}) as Partial<StageSort>;
  return (column === 'name' || column === 'first' || column === 'share' || column === 'work' ||
    column === 'cpu' || column === 'kernels') && (direction === 'asc' || direction === 'desc');
};

export class StageTable implements m.ClassComponent<StageAttrs> {
  private table({host, state}: StageAttrs, rows: Row[], graph: string, level = 0, path: string[] = []): m.Children {
    // Skip unrecorded dimensions rather than inventing intermediate stages.
    while (level < dimensions.length) {
      const column = dimensions[level]!;
      if (rows.some(r => r[column] != null)) break;
      level++;
    }
    const column = dimensions[level];
    const tableKey = JSON.stringify([graph, ...path]);
    if (!column) {
      const own = state.part(tableKey);
      return graph ? m(GraphNodes, {rows, state: own}) : m(StepKernels, {host, rows, state: own});
    }
    const expanded = state.names('open');
    const measure = graph ? 'kernels' : 'gpu_ns';
    const orderColumn = column === 'stage' || column === 'op';
    const orderField = graph ? 'idx' : 'ts';
    const pinUnattributed = orderColumn;
    const defaultSort: StageSort = orderColumn ? {column: 'first', direction: 'asc'} : {column: 'work', direction: 'desc'};
    const sortState = state.part(tableKey).value('sort', isStageSort, defaultSort);
    const activeSort = sortState.get();
    const total = sum(rows, measure) ?? 0n;
    const rawGroups = Array.from(group(rows, column), ([key, items]) => {
      const isUnattributed = isUnattributedKey(column, key);
      return {
        key,
        name: nameFor(column, key),
        items,
        work: sum(items, measure) ?? 0n,
        hasGpu: sum(items, 'gpu_ns') !== undefined,
        cpu: sum(items, 'cpu_ns'),
        kernels: sum(items, 'kernels') ?? 0n,
        first: isUnattributed ? undefined : minBigInt(items, orderField),
      };
    });
    const origin = rawGroups.reduce<bigint | undefined>(
      (acc, g) => g.first !== undefined && (acc === undefined || g.first < acc) ? g.first : acc,
      undefined,
    );
    const dir = activeSort.direction === 'asc' ? 1 : -1;
    const groups = [...rawGroups].sort((a, b) => {
      if (activeSort.column === 'first') {
        return compareExecutionOrder(a, b, pinUnattributed, dir);
      }
      if (activeSort.column === 'name') {
        const cmp = a.name.localeCompare(b.name) * dir;
        return cmp !== 0 ? cmp : compareExecutionOrder(a, b, pinUnattributed);
      }
      if (activeSort.column === 'cpu') {
        if (a.cpu !== undefined && b.cpu !== undefined && a.cpu !== b.cpu) {
          return (a.cpu < b.cpu ? -1 : 1) * dir;
        }
        if (a.cpu !== undefined || b.cpu !== undefined) return a.cpu !== undefined ? -1 : 1;
        return compareExecutionOrder(a, b, pinUnattributed);
      }
      if (activeSort.column === 'kernels') {
        if (a.kernels !== b.kernels) return (a.kernels < b.kernels ? -1 : 1) * dir;
        return compareExecutionOrder(a, b, pinUnattributed);
      }
      // work (GPU share / Summed GPU work / Node share)
      if (a.work !== b.work) return (a.work < b.work ? -1 : 1) * dir;
      return compareExecutionOrder(a, b, pinUnattributed);
    });
    const toggleSort = (col: StageSortKey) => {
      const nextDir: SortDirection = activeSort.column === col
        ? (activeSort.direction === 'asc' ? 'desc' : 'asc')
        : (col === 'first' || col === 'name' ? 'asc' : 'desc');
      sortState.set({column: col, direction: nextDir});
    };
    const sortableTh = (col: StageSortKey, label: string, title?: string) => {
      const active = activeSort.column === col;
      return m('th.ap-sortable', {
        className: active ? 'ap-sortable--active' : undefined,
        role: 'columnheader',
        tabindex: 0,
        title,
        'aria-sort': active ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : 'none',
        onclick: () => toggleSort(col),
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); toggleSort(col);}
        },
      }, m('span.ap-sortable__label', label));
    };
    const colCount = (graph ? 3 : 5) + (orderColumn ? 1 : 0);
    return m('.pf-pytorch-workload-table-wrap',
      m('table.pf-pytorch-session-table', {className: level ? 'pf-pytorch-session-table--subagents' : ''},
        m('thead', m('tr',
          sortableTh('name', headings[level]!),
          orderColumn && sortableTh(
            'first',
            graph ? 'First index' : 'First seen',
            graph
              ? 'Earliest capture index in the graph definition (execution order)'
              : 'Time offset from the earliest attributed work in this scope (execution order)',
          ),
          sortableTh('share', graph ? 'Node share' : 'GPU share'),
          !graph && [
            sortableTh('work', 'Summed GPU work'),
            sortableTh('cpu', 'CPU annotation'),
          ],
          sortableTh('kernels', graph ? 'Nodes' : 'Kernels'),
        )),
        m('tbody', groups.map(({key, name, items, work, hasGpu, cpu, kernels, first}) => {
          const next = [...path, key];
          const id = JSON.stringify([graph, ...next]);
          const expandable = items.some(row => row.idx != null || row.gpu_ns != null ||
            dimensions.slice(level + 1).some(d => row[d] != null));
          const open = expanded.has(id);
          const toggle = () => expanded.toggle(id);
          const firstCell = first === undefined
            ? m('td.ap-muted', {
              title: isUnattributedKey(column, key)
                ? 'Unattributed work may occur at multiple points in this scope'
                : undefined,
            }, '—')
            : m('td', graph ? `#${first.toString()}` : (origin !== undefined ? formatOffset(first - origin) : '—'));
          return m.fragment({key: id}, [
            m('tr.pf-pytorch-session-row.ap-stage-line', {
              className: open ? 'pf-pytorch-session-row--expanded' : '',
              ...(expandable ? disclosureRow(open, toggle) : {}),
            },
            m('td.pf-pytorch-session-name', expandable
              ? disclosureLabel(open, name, toggle, name)
              : name),
            orderColumn && firstCell,
            m('td', total ? kernelShareBar(work, total, graph ? 'Share of graph kernel nodes' : 'Share of summed GPU work') : '—'),
            !graph && [m('td', !hasGpu ? '—' : Duration.humanise(work)),
              m('td', cpu === undefined ? '—' : Duration.humanise(cpu))],
            m('td', String(kernels)),
            ),
            open && m('tr.pf-pytorch-session-expanded', m('td', {colspan: colCount},
              this.table({host, state, rows}, items, graph, level + 1, next))),
          ]);
        })),
      ),
    );
  }

  view({attrs}: m.CVnode<StageAttrs>) {
    const {rows} = attrs;
    const groups = group(rows, 'graph_key');
    const measured = groups.get('') ?? [];
    const replay = sum(measured.filter(r => Number(r.replay) === 1), 'kernels');
    const unresolved = sum(measured.filter(r => r.gap === 'unresolved_graph_node'), 'kernels') ?? 0n;
    const total = sum(measured, 'gpu_ns') ?? 0n;
    const attributed = sum(measured.filter(r => r.stage !== 'Unattributed'), 'gpu_ns') ?? 0n;
    const coverage = total > 0n ? 100 * Number(attributed) / Number(total) : 0;
    // A small unlabelled tail should not round up to complete attribution.
    const coverageLabel = attributed < total && coverage >= 99.95 ? '>99.9' : coverage.toFixed(1);
    groups.delete('');
    return [
      m('.ap-stage-section', m('strong', 'Measured batch work'),
        m('p.ap-muted',
          total > 0n && `Stage labels cover ${coverageLabel}% of summed GPU work. `,
          'GPU durations may overlap. CPU annotations count nested work once.'),
        replay !== undefined && replay > 0n && m('p.ap-muted', `${replay} of ${sum(measured, 'kernels')} linked kernels ran in graph replays. `,
          unresolved > 0n && `The recording doesn't say which graph nodes ${unresolved} of them are, so they have no stage. Expand Unattributed to inspect them.`),
        this.table(attrs, measured, '')),
      Array.from(groups, ([key, nodes]) => m('.ap-stage-section.ap-stage-graph',
        m('strong', {title: key}, `Graph definition · ${sum(nodes, 'kernels')} kernel nodes`),
        m('p.ap-muted', 'These are node counts, not timings. Expand stages to inspect operations and captured kernel nodes.'),
        this.table(attrs, nodes, key))),
    ];
  }
}

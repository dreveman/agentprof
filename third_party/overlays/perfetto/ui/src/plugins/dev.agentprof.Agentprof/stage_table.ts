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
const labels = new Map(Object.entries({
  attention: 'Attention', dense_ffn: 'Dense FFN', lm_head: 'LM head', sampling: 'Sampling',
  embedding: 'Embedding', expert_ffn: 'Expert FFN', moe_routing: 'MoE routing', moe_finalize: 'MoE finalize',
}));

export function stageName(key: string) {
  return labels.get(key) ?? key;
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
  ['unverified_correlation', 'Unverified launch correlation'],
  ['unverified_process', 'Unverified GPU process'],
]);

function nameFor(column: string, key: string) {
  if (column === 'stage') return stageName(key);
  if (column === 'gap') return gaps.get(key) ?? 'Unknown reason';
  return key || 'No operation label';
}

export class StageTable implements m.ClassComponent<StageAttrs> {
  private table({host, state}: StageAttrs, rows: Row[], graph: string, level = 0, path: string[] = []): m.Children {
    // Skip unrecorded dimensions rather than inventing intermediate stages.
    while (level < dimensions.length) {
      const column = dimensions[level]!;
      if (rows.some(r => r[column] != null)) break;
      level++;
    }
    const column = dimensions[level];
    if (!column) {
      const own = state.part(JSON.stringify([graph, ...path]));
      return graph ? m(GraphNodes, {rows, state: own}) : m(StepKernels, {host, rows, state: own});
    }
    const expanded = state.names('open');
    const measure = graph ? 'kernels' : 'gpu_ns';
    const total = sum(rows, measure) ?? 0n;
    const groups = Array.from(group(rows, column), ([key, items]) => ({
      key, items, work: sum(items, measure) ?? 0n,
    })).sort((a, b) => Number(b.work - a.work));
    return m('.pf-pytorch-workload-table-wrap',
      m('table.pf-pytorch-session-table', {className: level ? 'pf-pytorch-session-table--subagents' : ''},
        m('thead', m('tr', m('th', headings[level]), m('th', graph ? 'Node share' : 'GPU share'),
          !graph && [m('th', 'Summed GPU work'), m('th', 'CPU annotation')],
          m('th', graph ? 'Nodes' : 'Kernels'))),
        m('tbody', groups.map(({key, items, work}) => {
          const name = nameFor(column, key);
          const next = [...path, key];
          const id = JSON.stringify([graph, ...next]);
          const expandable = items.some(row => row.idx != null || row.gpu_ns != null ||
            dimensions.slice(level + 1).some(d => row[d] != null));
          const open = expanded.has(id);
          const toggle = () => expanded.toggle(id);
          const cpu = sum(items, 'cpu_ns');
          return m.fragment({key: id}, [
            m('tr.pf-pytorch-session-row.ap-stage-line', {
              className: open ? 'pf-pytorch-session-row--expanded' : '',
              ...(expandable ? disclosureRow(open, toggle) : {}),
            },
            m('td.pf-pytorch-session-name', expandable
              ? disclosureLabel(open, name, toggle, name)
              : name),
            m('td', total ? kernelShareBar(work, total, graph ? 'Share of graph kernel nodes' : 'Share of summed GPU work') : '—'),
            !graph && [m('td', sum(items, 'gpu_ns') === undefined ? '—' : Duration.humanise(work)),
              m('td', cpu === undefined ? '—' : Duration.humanise(cpu))],
            m('td', String(sum(items, 'kernels') ?? 0n)),
            ),
            open && m('tr.pf-pytorch-session-expanded', m('td', {colspan: graph ? 3 : 5},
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
          'The trace records their durations but does not link CUDA node IDs to stage labels. Expand Unattributed to inspect them.'),
        this.table(attrs, measured, '')),
      Array.from(groups, ([key, nodes]) => m('.ap-stage-section.ap-stage-graph',
        m('strong', {title: key}, `Graph definition · ${sum(nodes, 'kernels')} kernel nodes`),
        m('p.ap-muted', 'These are node counts, not timings. Expand stages to inspect operations and captured kernel nodes.'),
        this.table(attrs, nodes, key))),
    ];
  }
}

// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {INFERENCE_PAGE_SIZE, inferenceKernelsQuery, inferenceStagesQuery, inferenceStepsQuery} from './overview_queries';

type Row = Record<string, SqlValue>;
interface Attrs {
  read: (sql: string) => Promise<Row[]>;
  select: (id: number) => void;
  target: {messageId: number} | {stageStepId: number} | {stepId: number; count: number};
}

function metric(label: string, value: SqlValue | undefined) {
  return m('.ap-inference-metric', m('.ap-label', label), m('strong', String(value ?? '—')));
}

function link(label: string, id: SqlValue | undefined, select: Attrs['select']) {
  if (id === null || id === undefined) return undefined;
  return m(Button, {
    label, 'aria-label': label, icon: 'open_in_new', variant: ButtonVariant.Minimal,
    onclick: () => select(Number(id)),
  });
}

function groupRows(rows: Row[], column: string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = String(row[column] ?? '');
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function stageDuration(rows: Row[], column: string) {
  const values = rows.map(row => row[column]).filter(v => v !== null && v !== undefined);
  if (!values.length) return '—';
  const ns = values.reduce<number>((sum, value) => sum + Number(value), 0);
  return ns >= 1e6 ? `${(ns / 1e6).toFixed(3)} ms` : `${(ns / 1e3).toFixed(2)} µs`;
}

const stageNames = new Map(Object.entries({
  attention: 'Attention', dense_ffn: 'Dense FFN', lm_head: 'LM head', sampling: 'Sampling',
  embedding: 'Embedding', expert_ffn: 'Expert FFN', moe_routing: 'MoE routing', moe_finalize: 'MoE finalize',
}));

function stageBreakdown(rows: Row[]): m.Children {
  const groups = groupRows(rows, 'graph_key');
  const sections: m.Children[] = [];
  for (const [graph, entries] of groups) {
    const count = (items: Row[]) => items.reduce((n, row) => n + Number(row.kernels), 0);
    const total = count(entries);
    const replayKernels = Number(entries[0]?.replay_kernels ?? 0);
    const line = (name: string, items: Row[]) => m('.ap-stage-line',
      m('span', name),
      graph ? m('.ap-inference-meter', m('div', {style: {width: `${100 * count(items) / Math.max(1, total)}%`}})) : [
        m('span', stageDuration(items, 'cpu_ns')),
        m('span', stageDuration(items, 'gpu_ns')),
      ],
      m('span', String(count(items))),
    );
    const detail = (name: string, items: Row[], column: 'op' | 'layer_id'): m.Children => {
      if (!items.some(row => row[column] !== null && row[column] !== undefined)) {
        return column === 'op' ? detail(name, items, 'layer_id') : line(name, items);
      }
      return m('details.ap-stage-detail', m('summary', line(name, items)),
        m('.ap-stage-children', Array.from(groupRows(items, column), ([key, group]) =>
          column === 'op' ? detail(key || 'No operation label', group, 'layer_id')
            : line(key ? `Layer ${key}` : 'No layer label', group))),
      );
    };
    const stages = [...groupRows(entries, 'stage')].sort(([a], [b]) =>
      Number(a === 'Unattributed') - Number(b === 'Unattributed'));
    const section = m('.ap-stage-section',
      m('strong', {title: graph || undefined}, graph ? `Graph definition · ${total} kernel nodes` : 'Measured batch work'),
      m('p.ap-muted', graph
        ? 'Labels describe the captured graph, not measured time. Node IDs cannot be verified against replayed kernels.'
        : 'Nested CPU annotations count once. GPU durations may overlap; their sum is not elapsed time. A dash means no measurement.'),
      replayKernels > 0 && m('p.ap-muted',
        `${replayKernels} of ${total} linked kernels ran in graph replays. Their individual stage timings are unavailable.`),
      m('.ap-stage-scroll', m('.ap-stage-grid', {className: graph ? 'ap-stage-grid--graph' : ''},
        m('.ap-stage-line.ap-label', m('span', 'Stage'),
          graph ? m('span', 'Share of nodes') : [m('span', 'CPU annotation'), m('span', 'Summed GPU work')],
          m('span', graph ? 'Nodes' : 'Kernels')),
        stages.map(([name, items]) => detail(stageNames.get(name) ?? name, items, 'op')),
      )),
    );
    if (graph) sections.push(section);
    else sections.unshift(section);
  }
  return sections.length ? sections : 'No stage evidence recorded for this step.';
}

// Each disclosure belongs to one message or step. Only read the visible page,
// and never let a failed inference query replace the turn's model/tool rows.
export class InferenceView implements m.ClassComponent<Attrs> {
  private open = false;
  private offset = 0;
  private rows?: Row[];
  private failed = false;
  private loading = false;
  private disposed = false;

  onremove() {
    this.disposed = true;
  }

  private async load({read, target}: Attrs, offset: number) {
    if (this.loading) return;
    this.loading = true;
    this.offset = offset;
    this.rows = undefined;
    this.failed = false;
    try {
      this.rows = await read('messageId' in target
        ? inferenceStepsQuery(target.messageId, offset)
        : 'stageStepId' in target ? inferenceStagesQuery(target.stageStepId)
        : inferenceKernelsQuery(target.stepId, offset));
    } catch {
      this.failed = true;
    }
    this.loading = false;
    if (!this.disposed) m.redraw();
  }

  private steps(rows: Row[], {read, select}: Attrs) {
    const first = rows[0];
    if (!first || first.match_status === 'unmatched') {
      return 'No matching SGLang request was recorded for this response.';
    }
    if (first.match_status === 'ambiguous') {
      return 'Multiple possible request matches. No inference work attributed.';
    }
    return [
      m('.ap-inference-summary',
        m('strong', 'SGLang inference'),
        m('span.ap-muted', `Matched by ${first.match_status === 'request_id' ? 'request' : 'response'} ID`),
      ),
      m('.ap-inference-metrics',
        metric('Prompt tokens', first.prompt_tokens),
        metric('Completion tokens', first.completion_tokens),
        metric('Recorded steps', first.total),
      ),
      m('p.ap-muted', 'Only captured steps are shown. Kernel work belongs to the whole batch, not exclusively to this request.'),
      rows.filter(row => row.forward_id !== null && row.forward_id !== undefined).map(row =>
        m('.ap-inference-step', {key: `${row.forward_id}:${row.step_id}`},
          m('.ap-inference-summary',
            m('strong', `${row.stage ?? 'Step'} #${row.forward_id}`),
            m('span', `Batch size ${row.batch_size ?? '—'}`),
            m('span', `Query tokens ${row.query_tokens ?? '—'}`),
            m('span', `KV tokens ${row.kv_tokens ?? '—'}`),
            link('CPU step', row.step_id, select) ?? 'Step slice unavailable',
          ),
          row.step_id !== null && row.step_id !== undefined &&
            m(InferenceView, {read, select, target: {stageStepId: Number(row.step_id)}}),
          row.step_id !== null && row.step_id !== undefined && (Number(row.kernels) > 0
            ? m(InferenceView, {read, select, target: {stepId: Number(row.step_id), count: Number(row.kernels)}})
            : m('span.ap-muted', 'No GPU kernels linked')),
        ),
      ),
    ];
  }

  private kernels(rows: Row[], select: Attrs['select']) {
    return [
      m('.ap-inference-summary', m('strong', 'Kernel launch instances'),
        m('span.ap-muted', 'Longest duration first · bars relative to the longest kernel in this step')),
      rows.map(row => m('.ap-inference-kernel', {key: Number(row.kernel_id)},
        m('span.ap-muted', `#${row.kernel_id}`),
        m('span.ap-inference-name', {title: String(row.kernel_name)}, String(row.kernel_name)),
        m('.ap-inference-meter', m('div', {
          style: {width: `${100 * Math.max(0, Number(row.dur)) / Math.max(1, Number(row.longest))}%`},
        })),
        m('span', Number(row.dur) < 0 ? 'Incomplete' : `${(Number(row.dur) / 1000).toFixed(2)} µs`),
        link('Launch', row.launch_id, select), link('Kernel', row.kernel_id, select),
      )),
    ];
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    const {target, select} = attrs;
    const message = 'messageId' in target;
    const stages = 'stageStepId' in target;
    const label = message ? 'Inference' : stages ? 'Stage breakdown' : `${target.count} linked kernels`;
    const total = Number(this.rows?.[0]?.total ?? 0);
    return m('.ap-inference',
      m(Button, {
        label, 'aria-label': label,
        icon: this.open ? 'expand_less' : 'expand_more',
        'aria-expanded': String(this.open),
        variant: ButtonVariant.Minimal,
        onclick: () => {
          this.open = !this.open;
          if (this.open && !this.rows && !this.failed) void this.load(attrs, this.offset);
        },
      }),
      this.open && m('.ap-inference-body',
        this.failed ? m('span', {role: 'alert'}, 'Could not read inference data. ',
          m(Button, {label: 'Retry', onclick: () => void this.load(attrs, this.offset)}))
          : !this.rows ? m('span', {role: 'status'}, 'Reading inference data…')
          : message ? this.steps(this.rows, attrs)
          : stages ? stageBreakdown(this.rows) : this.kernels(this.rows, select),
        total > INFERENCE_PAGE_SIZE && m('.ap-inference-summary',
          m(Button, {label: 'Previous', disabled: this.offset === 0,
            onclick: () => void this.load(attrs, this.offset - INFERENCE_PAGE_SIZE)}),
          m('span', `${this.offset + 1}–${Math.min(total, this.offset + INFERENCE_PAGE_SIZE)} of ${total}`),
          m(Button, {label: 'Next', disabled: this.offset + INFERENCE_PAGE_SIZE >= total,
            onclick: () => void this.load(attrs, this.offset + INFERENCE_PAGE_SIZE)}),
        ),
      ),
    );
  }
}

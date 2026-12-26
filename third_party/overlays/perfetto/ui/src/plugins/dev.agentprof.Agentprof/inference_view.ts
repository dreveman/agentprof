// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {StageTable} from './stage_table';
import {eventLinkIcon, type ViewHost} from '../../core/embedder/agentprof_view_host';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {INFERENCE_PAGE_SIZE, inferenceStagesQuery, inferenceStepsQuery} from './overview_queries';

type Row = Record<string, SqlValue>;
interface Attrs {
  host: ViewHost;
  read: (sql: string) => Promise<Row[]>;
  select: (id: number) => void;
  target: {messageId: number} | {stageStepId: number};
  explore?: () => void;
}

function metric(label: string, value: SqlValue | undefined) {
  return m('.ap-inference-metric', m('.ap-label', label), m('strong', String(value ?? '—')));
}

function link(host: ViewHost, label: string, id: SqlValue | undefined, select: Attrs['select']) {
  if (id === null || id === undefined) return undefined;
  return m(Button, {
    label, 'aria-label': label, icon: eventLinkIcon(host), variant: ButtonVariant.Minimal,
    onclick: () => select(Number(id)),
  });
}

export function stepMode(mode: SqlValue | undefined) {
  return mode === 'EXTEND' ? 'Prefill (EXTEND)' : String(mode ?? 'Step');
}

export function inferenceStep(row: Row, expandedSteps: Set<number>, {host, read, select}: Omit<Attrs, 'target'>) {
  const label = `${stepMode(row.stage)} #${row.forward_id}`;
  const id = Number(row.step_id);
  const open = row.step_id != null && expandedSteps.has(id);
  const toggle = () => {
    if (open) expandedSteps.delete(id);
    else expandedSteps.add(id);
  };
  return m('.ap-inference-step', {key: `${row.forward_id}:${row.step_id}`},
    m('.ap-inference-summary', row.step_id == null ? {} : disclosureRow(open, toggle),
      row.step_id == null ? m('strong', label) : disclosureToggle(open, label, toggle, {label}),
      m('span', `Batch size ${row.batch_size ?? '—'}`),
      m('span', `Query tokens ${row.query_tokens ?? '—'}`),
      m('span', `KV tokens ${row.kv_tokens ?? '—'}`),
      link(host, 'CPU step', row.step_id, select) ?? 'Step slice unavailable',
    ),
    open && m(InferenceView, {host, read, select, target: {stageStepId: id}}),
  );
}

// Each disclosure belongs to one message or step. Only read the visible page,
// and never let a failed inference query replace the turn's model/tool rows.
export class InferenceView implements m.ClassComponent<Attrs> {
  private readonly expandedSteps = new Set<number>();

  private offset = 0;
  private rows?: Row[];
  private failed = false;
  private loading = false;
  private disposed = false;

  oninit({attrs}: m.CVnode<Attrs>) {
    void this.load(attrs, 0);
  }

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
        : inferenceStagesQuery(target.stageStepId));
    } catch {
      this.failed = true;
    }
    this.loading = false;
    if (!this.disposed) m.redraw();
  }

  private steps(rows: Row[], attrs: Attrs) {
    const first = rows[0];
    if (!first || first.match_status === 'unmatched') {
      return 'No matching SGLang request was recorded for this response.';
    }
    if (first.match_status === 'ambiguous') {
      return 'Multiple possible request matches. No inference work attributed.';
    }
    return [
      m('.ap-inference-metrics',
        metric('Server prompt tokens', first.prompt_tokens),
        metric('Server completion tokens', first.completion_tokens),
        metric('Matched by', first.match_status === 'request_id' ? 'Request ID' : 'Response ID'),
      ),
      m('p.ap-muted', 'Only captured steps are shown. Kernel work belongs to the whole batch, not exclusively to this request.'),
      rows.filter(row => row.forward_id != null).map(row => inferenceStep(row, this.expandedSteps, attrs)),
      attrs.explore && m(Button, {
        label: 'Explore inference', rightIcon: 'arrow_forward', variant: ButtonVariant.Minimal,
        'aria-label': 'Explore inference for this response', onclick: attrs.explore,
      }),
    ];
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    const total = Number(this.rows?.[0]?.total ?? 0);
    return m('.ap-inference', {className: 'stageStepId' in attrs.target ? 'ap-inference-body' : ''},
        this.failed ? m('span', {role: 'alert'}, 'Could not read inference data. ',
          m(Button, {label: 'Retry', onclick: () => void this.load(attrs, this.offset)}))
          : !this.rows ? m('span', {role: 'status'}, 'Reading inference data…')
          : 'messageId' in attrs.target ? this.steps(this.rows, attrs)
          : m(StageTable, {rows: this.rows, host: attrs.host}),
        total > INFERENCE_PAGE_SIZE && m('.ap-inference-summary',
          m(Button, {label: 'Previous', disabled: this.offset === 0,
            onclick: () => void this.load(attrs, this.offset - INFERENCE_PAGE_SIZE)}),
          m('span', `${this.offset + 1}–${Math.min(total, this.offset + INFERENCE_PAGE_SIZE)} of ${total}`),
          m(Button, {label: 'Next', disabled: this.offset + INFERENCE_PAGE_SIZE >= total,
            onclick: () => void this.load(attrs, this.offset + INFERENCE_PAGE_SIZE)}),
        ),
    );
  }
}

// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {StageTable} from './stage_table';
import type {Trace} from '../../public/trace';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {INFERENCE_PAGE_SIZE, inferenceStagesQuery, inferenceStepsQuery} from './overview_queries';

type Row = Record<string, SqlValue>;
interface Attrs {
  trace: Trace;
  read: (sql: string) => Promise<Row[]>;
  select: (id: number) => void;
  target: {messageId: number} | {stageStepId: number};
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

  private steps(rows: Row[], {trace, read, select}: Attrs) {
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
        metric('Server prompt tokens', first.prompt_tokens),
        metric('Server completion tokens', first.completion_tokens),
        metric('Recorded steps', first.total),
      ),
      m('p.ap-muted', 'Only captured steps are shown. Kernel work belongs to the whole batch, not exclusively to this request.'),
      rows.filter(row => row.forward_id != null).map(row => {
        const label = `${row.stage === 'EXTEND' ? 'Prefill (EXTEND)' : row.stage ?? 'Step'} #${row.forward_id}`;
        const id = Number(row.step_id);
        const open = row.step_id != null && this.expandedSteps.has(id);
        const toggle = () => {
          if (open) this.expandedSteps.delete(id);
          else this.expandedSteps.add(id);
        };
        return m('.ap-inference-step', {key: `${row.forward_id}:${row.step_id}`},
          m('.ap-inference-summary', {
            onclick: row.step_id == null ? undefined : (e: MouseEvent) => {
              if (!(e.target as Element).closest('button')) toggle();
            },
          },
            row.step_id == null ? m('strong', label) : m(Button, {
              label, 'aria-label': label, 'aria-expanded': String(open),
              icon: open ? 'expand_less' : 'expand_more',
              variant: ButtonVariant.Minimal, onclick: toggle,
            }),
            m('span', `Batch size ${row.batch_size ?? '—'}`),
            m('span', `Query tokens ${row.query_tokens ?? '—'}`),
            m('span', `KV tokens ${row.kv_tokens ?? '—'}`),
            link('CPU step', row.step_id, select) ?? 'Step slice unavailable',
          ),
          open && m(InferenceView, {trace, read, select, target: {stageStepId: id}}),
        );
      }),
    ];
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    const total = Number(this.rows?.[0]?.total ?? 0);
    return m('.ap-inference.ap-inference-body',
        this.failed ? m('span', {role: 'alert'}, 'Could not read inference data. ',
          m(Button, {label: 'Retry', onclick: () => void this.load(attrs, this.offset)}))
          : !this.rows ? m('span', {role: 'status'}, 'Reading inference data…')
          : 'messageId' in attrs.target ? this.steps(this.rows, attrs)
          : m(StageTable, {rows: this.rows, trace: attrs.trace}),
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

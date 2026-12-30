// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {StageTable} from './stage_table';
import {eventLinkIcon, type ViewHost} from '../../core/embedder/agentprof_view_host';
import {isId, type ViewState} from '../../core/embedder/agentprof_view_state';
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
  /** Its open rows and page. */
  state: ViewState;
}

const isPageStart = (value: unknown): value is number =>
  isId(value) && value >= 0 && value % INFERENCE_PAGE_SIZE === 0;

/** The first step on the visible page. */
export const pageOffset = (state: ViewState) => state.value('offset', isPageStart, 0);

function formatInt(value: SqlValue | undefined): string {
  return value === null || value === undefined ? '—' : Number(value).toLocaleString('en-US');
}

function metric(label: string, value: SqlValue | undefined, formatNumber = false) {
  return m('.ap-inference-metric', m('.ap-label', label),
    m('strong', formatNumber ? formatInt(value) : String(value ?? '—')));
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

function stageQueryUnit(stage: SqlValue | undefined): string {
  return stage === 'EXTEND' || stage === 'MIXED' ? 'new' : 'query';
}

function formatTokenPair(
  stage: SqlValue | undefined,
  query: SqlValue | undefined,
  kv: SqlValue | undefined,
  priorKv?: SqlValue | undefined,
  showPriorKv = false,
): string | undefined {
  if (query === null || query === undefined) {
    return kv === null || kv === undefined ? undefined : `${formatInt(kv)} KV`;
  }
  const unit = stageQueryUnit(stage);
  const base = kv === null || kv === undefined
    ? `${formatInt(query)} ${unit}`
    : `${formatInt(query)} ${unit}, ${formatInt(kv)} KV`;
  if (showPriorKv && priorKv !== null && priorKv !== undefined && Number(priorKv) > 0) {
    return `${base} (${formatInt(priorKv)} prior KV)`;
  }
  return base;
}

export function formatStepTokens(row: Row): string[] {
  const bs = row.batch_size !== null && row.batch_size !== undefined ? Number(row.batch_size) : undefined;
  const confirmedCache = row.kv_cache_source === 'sglang_request' || row.kv_cache_source === 'response_usage';
  const showPriorKv = !confirmedCache && (row.stage === 'EXTEND' || row.stage === 'MIXED');
  const reqTokens = formatTokenPair(row.stage, row.query_tokens, row.kv_tokens, row.prior_kv_tokens, showPriorKv);
  const batchTokens = formatTokenPair(row.stage, row.batch_query_tokens, row.batch_kv_tokens);
  if (bs !== undefined && bs > 1) {
    const parts: string[] = [];
    if (reqTokens !== undefined) parts.push(`This request: ${reqTokens}`);
    const batchLabel = `Batch of ${bs.toLocaleString('en-US')}`;
    parts.push(batchTokens !== undefined ? `${batchLabel}: ${batchTokens}` : batchLabel);
    return parts;
  }
  const parts: string[] = [];
  if (bs !== undefined) parts.push(`Batch size ${bs.toLocaleString('en-US')}`);
  else parts.push('Batch size —');
  if (reqTokens !== undefined) parts.push(reqTokens);
  else if (batchTokens !== undefined) parts.push(batchTokens);
  return parts;
}

export function inferenceStep(
  row: Row,
  {host, read, select, state, stepGpuNs}: Omit<Attrs, 'target'> & {stepGpuNs?: number},
) {
  const label = `${stepMode(row.stage)} #${row.forward_id}`;
  const id = Number(row.step_id);
  const steps = state.ids('open');
  const open = row.step_id != null && steps.has(id);
  const toggle = () => steps.toggle(id);
  return m('.ap-inference-step', {key: `${row.forward_id}:${row.step_id}`},
    m('.ap-inference-summary', row.step_id == null ? {} : disclosureRow(open, toggle),
      row.step_id == null ? m('strong', label) : disclosureToggle(open, label, toggle, {label}),
      formatStepTokens(row).map(text => m('span', text)),
      stepGpuNs !== undefined && stepGpuNs > 0 && m('span.ap-inference-step-gpu', {
        title: 'Summed GPU kernel work for the whole batch in this step',
      }, `${(stepGpuNs / 1e6).toFixed(2)} ms batch GPU`),
      link(host, 'CPU step', row.step_id, select) ?? 'Step slice unavailable',
    ),
    open && m(InferenceView, {host, read, select, target: {stageStepId: id}, state: state.part(id)}),
  );
}

// Each disclosure belongs to one message or step. Only read the visible page,
// and never let a failed inference query replace the turn's model/tool rows.
export class InferenceView implements m.ClassComponent<Attrs> {
  private rows?: Row[];
  private failed = false;
  private loading = false;
  private disposed = false;

  oninit({attrs}: m.CVnode<Attrs>) {
    void this.load(attrs, pageOffset(attrs.state).get());
  }

  onremove() {
    this.disposed = true;
  }

  private async load(attrs: Attrs, offset: number): Promise<void> {
    const {read, target, state} = attrs;
    if (this.loading) return;
    this.loading = true;
    pageOffset(state).set(offset);
    this.rows = undefined;
    this.failed = false;
    try {
      this.rows = await read('messageId' in target
        ? inferenceStepsQuery(target.messageId, offset)
        : inferenceStagesQuery(target.stageStepId));
      // A saved page can be past the last step.
      if (offset > 0 && this.rows.length === 0) {
        this.loading = false;
        return this.load(attrs, 0);
      }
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
    const cacheSource = first.kv_cache_source === 'sglang_request'
      ? 'server request'
      : first.kv_cache_source === 'response_usage' ? 'response usage' : undefined;
    return [
      m('.ap-inference-metrics',
        metric('Server prompt tokens', first.prompt_tokens, true),
        first.kv_cached_tokens != null && metric(
          'Cached prompt KV',
          `${formatInt(first.kv_cached_tokens)}${cacheSource ? ` (${cacheSource})` : ''}`,
        ),
        metric('Server completion tokens', first.completion_tokens, true),
        metric('Matched by', first.match_status === 'request_id' ? 'Request ID' : 'Response ID'),
      ),
      m('p.ap-muted', 'Only captured steps are shown. Kernel work belongs to the whole batch, not exclusively to this request.'),
      rows.filter(row => row.forward_id != null).map(row => inferenceStep(row, attrs)),
      attrs.explore && m(Button, {
        label: 'Explore inference', rightIcon: 'arrow_forward', variant: ButtonVariant.Minimal,
        'aria-label': 'Explore inference for this response', onclick: attrs.explore,
      }),
    ];
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    const total = Number(this.rows?.[0]?.total ?? 0);
    const offset = pageOffset(attrs.state).get();
    return m('.ap-inference', {className: 'stageStepId' in attrs.target ? 'ap-inference-body' : ''},
        this.failed ? m('span', {role: 'alert'}, 'Could not read inference data. ',
          m(Button, {label: 'Retry', onclick: () => void this.load(attrs, offset)}))
          : !this.rows ? m('span', {role: 'status'}, 'Reading inference data…')
          : 'messageId' in attrs.target ? this.steps(this.rows, attrs)
          : m(StageTable, {rows: this.rows, host: attrs.host, state: attrs.state}),
        total > INFERENCE_PAGE_SIZE && m('.ap-inference-summary',
          m(Button, {label: 'Previous', disabled: offset === 0,
            onclick: () => void this.load(attrs, offset - INFERENCE_PAGE_SIZE)}),
          m('span', `${offset + 1}–${Math.min(total, offset + INFERENCE_PAGE_SIZE)} of ${total}`),
          m(Button, {label: 'Next', disabled: offset + INFERENCE_PAGE_SIZE >= total,
            onclick: () => void this.load(attrs, offset + INFERENCE_PAGE_SIZE)}),
        ),
    );
  }
}

// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {Duration} from '../../base/time';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {
  StageTable, stageColor, stageName, stepStageSegments, type StepStageSegment,
} from './stage_table';
import {eventLinkIcon, eventLinkTitle, type ViewHost} from '../../core/embedder/agentprof_view_host';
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

function stepLink(host: ViewHost, id: SqlValue | undefined, select: Attrs['select']) {
  if (id === null || id === undefined) return undefined;
  const title = eventLinkTitle(host, 'CPU step');
  return m(Button, {
    icon: eventLinkIcon(host),
    compact: true,
    'aria-label': title,
    title,
    variant: ButtonVariant.Minimal,
    onclick: (e: MouseEvent) => {
      e.stopPropagation();
      select(Number(id));
    },
  });
}

export function stepMode(mode: SqlValue | undefined) {
  return mode === 'EXTEND' ? 'Prefill (EXTEND)' : String(mode ?? 'Step');
}

interface StepTokenDetail {
  readonly text: string;
  readonly title?: string;
}

function isPrefillStage(stage: SqlValue | undefined): boolean {
  return stage === 'EXTEND' || stage === 'MIXED';
}

function countUnit(count: SqlValue, singular: string, plural: string): string {
  return `${formatInt(count)} ${Number(count) === 1 ? singular : plural}`;
}

function formatSharedTokenSummary(
  stage: SqlValue | undefined,
  query: SqlValue | undefined,
  kv: SqlValue | undefined,
  priorKv?: SqlValue | undefined,
): string | undefined {
  const prefill = isPrefillStage(stage);
  const parts: string[] = [];
  if (query !== null && query !== undefined) {
    parts.push(prefill
      ? countUnit(query, 'new token', 'new tokens')
      : countUnit(query, 'query token', 'query tokens'));
  }
  if (prefill && priorKv !== null && priorKv !== undefined && Number(priorKv) > 0) {
    parts.push(`${formatInt(priorKv)} prior KV`);
  }
  if (kv !== null && kv !== undefined) {
    parts.push(`${formatInt(kv)} total KV`);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function formatSingleRequestTokens(
  stage: SqlValue | undefined,
  query: SqlValue | undefined,
  kv: SqlValue | undefined,
  priorKv?: SqlValue | undefined,
): StepTokenDetail[] {
  const prefill = isPrefillStage(stage);
  const items: StepTokenDetail[] = [];
  if (query !== null && query !== undefined) {
    items.push(prefill
      ? {
        text: `New tokens ${formatInt(query)}`,
        title: 'Tokens processed in this prefill/mixed step for this request',
      }
      : {
        text: `Query tokens ${formatInt(query)}`,
        title: 'Query tokens evaluated in this step for this request',
      });
  }
  if (prefill && priorKv !== null && priorKv !== undefined && Number(priorKv) > 0) {
    items.push({
      text: `Prior KV ${formatInt(priorKv)}`,
      title: 'KV tokens already present before this step (cached prefix and any earlier prefill chunks)',
    });
  }
  if (kv !== null && kv !== undefined) {
    items.push({
      text: `Total KV ${formatInt(kv)}`,
      title: 'Total KV context length attended to in this step (prior KV plus current step tokens)',
    });
  }
  return items;
}

function stepTokenDetails(row: Row): StepTokenDetail[] {
  const bs = row.batch_size !== null && row.batch_size !== undefined ? Number(row.batch_size) : undefined;
  if (bs !== undefined && bs > 1) {
    const reqTokens = formatSharedTokenSummary(row.stage, row.query_tokens, row.kv_tokens, row.prior_kv_tokens);
    const batchTokens = formatSharedTokenSummary(row.stage, row.batch_query_tokens, row.batch_kv_tokens);
    const parts: StepTokenDetail[] = [];
    if (reqTokens !== undefined) {
      parts.push({
        text: `This request: ${reqTokens}`,
        title: 'Tokens for this request in this step (total KV includes prior KV plus current step tokens)',
      });
    }
    const batchLabel = `Batch of ${bs.toLocaleString('en-US')}`;
    parts.push({
      text: batchTokens !== undefined ? `${batchLabel}: ${batchTokens}` : batchLabel,
      title: 'Combined tokens across all requests in this batch',
    });
    return parts;
  }
  const parts: StepTokenDetail[] = [{
    text: bs !== undefined ? `Batch size ${bs.toLocaleString('en-US')}` : 'Batch size —',
  }];
  const reqItems = formatSingleRequestTokens(row.stage, row.query_tokens, row.kv_tokens, row.prior_kv_tokens);
  if (reqItems.length > 0) {
    parts.push(...reqItems);
  } else {
    parts.push(...formatSingleRequestTokens(row.stage, row.batch_query_tokens, row.batch_kv_tokens));
  }
  return parts;
}

export function formatStepTokens(row: Row): string[] {
  return stepTokenDetails(row).map(d => d.text);
}

function renderStageBar(segments: readonly StepStageSegment[], totalGpuNs: number): m.Children {
  if (segments.length === 0 || totalGpuNs <= 0) return undefined;
  return [
    m('.ap-step-stages-bar', {
      role: 'img',
      'aria-label': `Summed GPU work by stage: ${segments.map(s =>
        `${stageName(s.stage)} ${Duration.humanise(BigInt(Math.round(s.gpuNs)))}`).join(', ')}`,
    }, segments.map((seg) => {
      const pct = seg.gpuNs / totalGpuNs * 100;
      const pctLabel = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
      const dur = Duration.humanise(BigInt(Math.round(seg.gpuNs)));
      return m('span.ap-step-stages-segment', {
        style: {width: `${pct}%`, background: stageColor(seg.stage)},
        title: `${stageName(seg.stage)}: ${dur} (${pctLabel})`,
      });
    })),
    m('.ap-step-stages-legend', segments.map((seg) => m('span',
      m('i', {style: {background: stageColor(seg.stage)}}),
      `${stageName(seg.stage)} ${Duration.humanise(BigInt(Math.round(seg.gpuNs)))}`,
    ))),
  ];
}

export interface InferenceStepOptions extends Omit<Attrs, 'target'> {
  stepGpuNs?: number;
  stages?: readonly StepStageSegment[];
  evidenceRows?: Row[];
}

export function inferenceStep(row: Row, options: InferenceStepOptions) {
  const {host, read, select, state, stepGpuNs, stages, evidenceRows} = options;
  const label = `${stepMode(row.stage)} #${row.forward_id}`;
  const id = Number(row.step_id);
  const steps = state.ids('open');
  const open = row.step_id != null && steps.has(id);
  const toggle = () => steps.toggle(id);
  const computed = stages !== undefined
    ? {segments: stages, totalGpuNs: stepGpuNs ?? stages.reduce((acc, s) => acc + s.gpuNs, 0)}
    : evidenceRows !== undefined
      ? stepStageSegments(evidenceRows)
      : {segments: [] as StepStageSegment[], totalGpuNs: stepGpuNs ?? 0};
  const gpuNs = stepGpuNs ?? (computed.totalGpuNs > 0 ? computed.totalGpuNs : undefined);
  const details: StepTokenDetail[] = [
    ...stepTokenDetails(row),
    ...(row.step_id == null ? [{text: 'Step slice unavailable'}] : []),
  ];
  return m('.ap-inference-step', {
    key: `${row.forward_id}:${row.step_id}`,
    className: open ? 'ap-inference-step--open' : undefined,
  },
    m('.ap-inference-summary', row.step_id == null ? {} : disclosureRow(open, toggle),
      m('.ap-inference-step-header',
        m('.ap-response-actions',
          row.step_id == null
            ? m('strong', label)
            : disclosureToggle(open, label, toggle, {label, className: 'ap-turn-event-link'}),
          stepLink(host, row.step_id, select),
        ),
        gpuNs !== undefined && gpuNs > 0 && m('span.ap-inference-step-gpu', {
          title: 'Summed GPU kernel work for the whole batch in this step',
        }, `${(gpuNs / 1e6).toFixed(2)} ms batch GPU`),
      ),
      m('.ap-response-inference', details.map(item => m('span', {title: item.title}, item.text))),
      renderStageBar(computed.segments, computed.totalGpuNs),
    ),
    open && (evidenceRows !== undefined
      ? m('.ap-inference.ap-inference-body', m(StageTable, {rows: evidenceRows, host, state: state.part(id)}))
      : m(InferenceView, {host, read, select, target: {stageStepId: id}, state: state.part(id)})),
  );
}

// Each disclosure belongs to one message or step. Only read the visible page,
// and never let a failed inference query replace the turn's model/tool rows.
export class InferenceView implements m.ClassComponent<Attrs> {
  private rows?: Row[];
  private readonly stepEvidence = new Map<number, Row[]>();
  private failed = false;
  private loading = false;
  private disposed = false;
  private loadSeq = 0;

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
    const seq = ++this.loadSeq;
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
      if ('messageId' in target) {
        void this.loadVisibleStepEvidence(attrs, this.rows, seq);
      }
    } catch {
      this.failed = true;
    }
    this.loading = false;
    if (!this.disposed) m.redraw();
  }

  private async loadVisibleStepEvidence(attrs: Attrs, rows: Row[], seq: number): Promise<void> {
    const stepIds = [...new Set(
      rows.filter(r => r.forward_id != null && r.step_id != null).map(r => Number(r.step_id)),
    )];
    if (stepIds.length === 0) return;
    await Promise.allSettled(stepIds.map(async (stepId) => {
      if (this.stepEvidence.has(stepId)) return;
      const evidence = await attrs.read(inferenceStagesQuery(stepId));
      if (!this.disposed && this.loadSeq === seq) {
        this.stepEvidence.set(stepId, evidence);
        m.redraw();
      }
    }));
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
      ),
      m('p.ap-muted', 'Only captured steps are shown. Kernel work belongs to the whole batch, not exclusively to this request.'),
      rows.filter(row => row.forward_id != null).map(row => inferenceStep(row, {
        ...attrs,
        evidenceRows: row.step_id != null ? this.stepEvidence.get(Number(row.step_id)) : undefined,
      })),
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
        total > INFERENCE_PAGE_SIZE && m('.ap-inference-pager',
          m(Button, {label: 'Previous', disabled: offset === 0,
            onclick: () => void this.load(attrs, offset - INFERENCE_PAGE_SIZE)}),
          m('span', `${offset + 1}–${Math.min(total, offset + INFERENCE_PAGE_SIZE)} of ${total}`),
          m(Button, {label: 'Next', disabled: offset + INFERENCE_PAGE_SIZE >= total,
            onclick: () => void this.load(attrs, offset + INFERENCE_PAGE_SIZE)}),
        ),
    );
  }
}

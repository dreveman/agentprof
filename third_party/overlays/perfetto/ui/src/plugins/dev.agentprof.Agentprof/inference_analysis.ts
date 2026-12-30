// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {viewState, type ViewState} from '../../core/embedder/agentprof_view_state';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {inferenceStep, pageOffset, stepMode} from './inference_view';
import {SelectMenu} from './select_menu';
import {compareExecutionOrder, stageName, toBigInt, type StepStageSegment} from './stage_table';
import {inferenceWindowQuery, INFERENCE_PAGE_SIZE} from './overview_queries';

type Row = Record<string, SqlValue>;
interface Attrs {
  host: ViewHost;
  profileId: number;
  spanId: number;
  steps: boolean;
  messageId?: number;
  read: (sql: string) => Promise<Row[]>;
  selectSteps?: (messageId?: number) => void;
}

/** Steps and summed GPU work by phase, of all responses or of one. */
export function inferenceWork(rows: readonly Row[], messageId?: number) {
  const messages = new Set<number>();
  const selected = new Map<number, Row>();
  const phases = new Map<string, Set<number>>();
  const rawWork = new Map<string, {key: string; firstTs?: bigint; totalNs: number; byPhase: Map<string, number>}>();
  const totals = new Map<string, number>();
  const stepGpuNs = new Map<number, number>();
  const stepStageMap = new Map<number, Map<string, {gpuNs: number; firstTs?: bigint}>>();
  for (const row of rows) {
    const id = Number(row.step_id);
    const members = String(row.message_ids).split(',').map(Number);
    for (const member of members) messages.add(member);
    if (messageId !== undefined && !members.includes(messageId)) continue;
    selected.set(id, row);
    const phase = row.stage === 'DECODE' ? 'Decode' : stepMode(row.stage);
    if (!phases.has(phase)) phases.set(phase, new Set());
    phases.get(phase)!.add(id);
    if (row.summed_gpu_ns == null) continue;
    const gpuNs = Number(row.summed_gpu_ns);
    const rawStage = String(row.component ?? 'Unattributed');
    const firstTs = rawStage === 'Unattributed' ? undefined : toBigInt(row.first_ts);
    stepGpuNs.set(id, (stepGpuNs.get(id) ?? 0) + gpuNs);
    totals.set(phase, (totals.get(phase) ?? 0) + gpuNs);
    if (!stepStageMap.has(id)) stepStageMap.set(id, new Map());
    const perStage = stepStageMap.get(id)!;
    const stepEntry = perStage.get(rawStage) ?? {gpuNs: 0};
    stepEntry.gpuNs += gpuNs;
    if (firstTs !== undefined && (stepEntry.firstTs === undefined || firstTs < stepEntry.firstTs)) {
      stepEntry.firstTs = firstTs;
    }
    perStage.set(rawStage, stepEntry);

    const name = stageName(rawStage);
    let entry = rawWork.get(name);
    if (!entry) {
      entry = {key: rawStage, totalNs: 0, byPhase: new Map()};
      rawWork.set(name, entry);
    }
    entry.totalNs += gpuNs;
    if (firstTs !== undefined && (entry.firstTs === undefined || firstTs < entry.firstTs)) {
      entry.firstTs = firstTs;
    }
    entry.byPhase.set(phase, (entry.byPhase.get(phase) ?? 0) + gpuNs);
  }
  const work = new Map<string, Map<string, number>>(
    [...rawWork.entries()]
      .sort(([, a], [, b]) => compareExecutionOrder(
        {key: a.key, first: a.firstTs, work: BigInt(Math.round(a.totalNs))},
        {key: b.key, first: b.firstTs, work: BigInt(Math.round(b.totalNs))},
        true,
      ))
      .map(([name, entry]) => [name, entry.byPhase]),
  );
  const stepStages = new Map<number, StepStageSegment[]>();
  for (const [id, stages] of stepStageMap) {
    stepStages.set(id, [...stages.entries()]
      .filter(([, v]) => v.gpuNs > 0)
      .map(([stage, v]) => ({stage, gpuNs: v.gpuNs, firstTs: v.firstTs}))
      .sort((a, b) => compareExecutionOrder(
        {key: a.stage, first: a.firstTs, work: BigInt(Math.round(a.gpuNs))},
        {key: b.stage, first: b.firstTs, work: BigInt(Math.round(b.gpuNs))},
        true,
      )));
  }
  return {messages, selected, phases, work, totals, stepGpuNs, stepStages};
}

// Keep the window and request scopes distinct. A batched step can appear in
// several response memberships but its CPU/GPU work is recorded only once.
export class InferenceAnalysis implements m.ClassComponent<Attrs> {
  private rows?: Row[];
  private failed = false;
  private disposed = false;
  private state!: ViewState;

  oninit({attrs}: m.CVnode<Attrs>) {
    this.state = viewState(attrs.host, 'agentprof.profile.inference')
      .part(attrs.spanId).part(attrs.messageId ?? 'all');
    void this.load(attrs);
  }

  onremove() {
    this.disposed = true;
  }

  private async load({read, profileId, spanId}: Attrs) {
    this.failed = false;
    try {
      this.rows = await read(inferenceWindowQuery(profileId, spanId));
    } catch {
      this.failed = true;
    }
    if (!this.disposed) m.redraw();
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    if (this.failed) return m('p.ap-error', 'Could not load linked inference steps. ',
      m(Button, {label: 'Retry', onclick: () => void this.load(attrs)}));
    if (!this.rows) return m('p.ap-muted', {role: 'status'}, 'Reading inference steps…');
    const {messageId, steps, selectSteps, host, read} = attrs;
    const {messages, selected, phases, work, totals, stepGpuNs, stepStages} = inferenceWork(this.rows, messageId);
    const items = [...selected.values()];
    const title = steps ? 'Recorded inference steps' : 'How was GPU work distributed across inference stages?';
    const durationCell = (phase: string, ns?: number) => {
      const total = totals.get(phase);
      if (ns === undefined || !total) return m('td', {'data-label': phase}, '—');
      const pct = 100 * ns / total;
      const label = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
      return m('td', {'data-label': phase},
        m('.ap-engine-duration',
          m('span', `${(ns / 1e6).toFixed(3)} ms`),
          m('span.ap-muted', label),
          m('.ap-cellbar__track', m('.ap-cellbar__fill', {style: {width: `${pct}%`}}))));
    };
    const offset = pageOffset(this.state);
    // A saved page can be past the last step.
    const first = offset.get() < items.length ? offset.get() : 0;
    const end = Math.min(first + INFERENCE_PAGE_SIZE, items.length);
    return m(Card, {className: 'ap-card ap-engine-analysis'},
      m('.ap-card-header', m('h2', title),
        steps ? m('.ap-selector',
          m('span.ap-label', 'Response'),
          m(SelectMenu, {
            ariaLabel: 'Inference response',
            menuLabel: 'Inference responses',
            value: String(messageId ?? ''),
            options: [
              {value: '', description: 'All linked responses', content: 'All linked responses'},
              ...[...messages].map((id) => {
                const label = `Model response #${id}`;
                return {value: String(id), description: label, content: label};
              }),
            ],
            onChange: (next) => {
              offset.set(0);
              selectSteps?.(next ? Number(next) : undefined);
            },
          }))
        : selectSteps && m(Button, {label: 'Explore steps', rightIcon: 'arrow_forward',
            variant: ButtonVariant.Minimal, onclick: () => selectSteps()})),
      m('p.ap-muted', 'Only captured steps linked to this agent profile are included. Shared batches count once, not once per request.'),
      !items.length ? m('p.ap-muted', 'No matching steps in this window.') : [
        m('.ap-inference-counts',
          !steps && m('span', m('strong', String(messages.size)), messages.size === 1 ? ' model response' : ' model responses'),
          [...phases].map(([name, ids]) =>
            m('span', m('strong', String(ids.size)), ` ${name} ${ids.size === 1 ? 'step' : 'steps'}`))),
        work.size > 0 && m('.ap-table-scroll', m('table.ap-inference-work',
          m('thead', m('tr', m('th', 'Stage'), [...phases.keys()].map(phase => m('th', `${phase} · summed GPU work`)))),
          m('tbody', [...work].map(([name, group]) => m('tr',
            m('td', {'data-label': 'Stage'}, m('strong', name)),
            [...phases.keys()].map(phase => durationCell(phase, group.get(phase)))))),
        )),
        work.size > 0 && m('p.ap-muted', 'Each percentage is a share of the column’s summed kernel durations, not elapsed time. A dash means no timing was recorded.'),
        steps && m('.ap-turns', items.slice(first, end).map(row =>
          inferenceStep(row, {
            host, read, state: this.state, select: id => host.open({id}),
            stepGpuNs: stepGpuNs.get(Number(row.step_id)),
            stages: stepStages.get(Number(row.step_id)),
          }))),
        steps && items.length > INFERENCE_PAGE_SIZE && m('.ap-inference-counts',
          m(Button, {label: 'Previous', disabled: !first, onclick: () => offset.set(first - INFERENCE_PAGE_SIZE)}),
          `${first + 1}–${end} of ${items.length}`,
          m(Button, {label: 'Next', disabled: end >= items.length, onclick: () => offset.set(first + INFERENCE_PAGE_SIZE)})),
      ],
    );
  }
}

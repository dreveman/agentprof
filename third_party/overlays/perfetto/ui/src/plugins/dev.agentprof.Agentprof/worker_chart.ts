// SPDX-License-Identifier: Apache-2.0
// How a kernel divided one operation between the cores of the GPU. The recording
// names them: SMs, CUs or whatever the hardware has.
import m from 'mithril';
import {Duration} from '../../base/time';
import {eventLinkTitle, type ViewHost} from '../../core/embedder/agentprof_view_host';
import {isString, type SavedValue, type ViewState} from '../../core/embedder/agentprof_view_state';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {kernelWaitsQuery, kernelWorkersQuery} from './overview_queries';

type Row = Record<string, SqlValue>;

export interface WorkerChartAttrs {
  host: ViewHost;
  stepId: number;
  stage: string;
  op: string;
  state: ViewState;
}

const COLORS = {work: '#3979e8', uneven: '#d9a441', handoff: '#a3a8b4'};

const ns = (value: SqlValue | undefined) => Number(value ?? 0);
const time = (value: SqlValue | undefined) => Duration.humanise(BigInt(Math.round(ns(value))));

/** 'SMs' for workers such as 'SM #7'. */
export function workerKind(names: readonly string[]): string {
  const kinds = new Set(names.map(name => /^(.+) #\d+$/.exec(name)?.[1]));
  const [kind] = kinds;
  return kinds.size === 1 && kind !== undefined ? `${kind}s` : 'workers';
}

async function read(host: ViewHost, sql: string): Promise<Row[]> {
  const result = await host.engine.query(sql);
  const rows: Row[] = [];
  for (const it = result.iter({}); it.valid(); it.next()) {
    rows.push(Object.fromEntries(result.columns().map(column => [column, it.get(column)])));
  }
  return rows;
}

/** Nothing for a recording without events of single workers, and in a report. */
export class WorkerChart implements m.ClassComponent<WorkerChartAttrs> {
  private workers?: Row[];
  private summary?: Row;
  private failed = false;
  private selected!: SavedValue<string | undefined>;

  oninit({attrs}: m.CVnode<WorkerChartAttrs>) {
    this.selected = attrs.state.optional('worker', isString);
    if (attrs.host.live) void this.load(attrs);
  }

  private async load({host, stepId, stage, op}: WorkerChartAttrs) {
    this.failed = false;
    try {
      const workers = await read(host, kernelWorkersQuery(stepId, stage, op));
      if (workers.length > 0) [this.summary] = await read(host, kernelWaitsQuery(stepId, stage, op));
      this.workers = workers;
    } catch {
      this.failed = true;
    }
    m.redraw();
  }

  view({attrs}: m.CVnode<WorkerChartAttrs>): m.Children {
    if (!attrs.host.live) return undefined;
    if (this.failed) {
      return m('p.ap-muted', {role: 'alert'}, 'Could not read the work of each core. ',
        m(Button, {label: 'Retry', onclick: () => void this.load(attrs)}));
    }
    if (this.workers === undefined) return m('p.ap-muted', {role: 'status'}, 'Reading the work of each core…');
    if (this.workers.length === 0) return undefined;
    const kind = workerKind(this.workers.map(row => String(row.worker)));
    return m('.ap-worker-chart',
      m('strong', `Work of each ${kind.slice(0, -1)}`),
      this.findings(kind),
      this.chart(this.workers, kind),
      m('.ap-worker-chart__legend',
        m('span', m('i', {style: {background: COLORS.work}}), 'Work'),
        m('span', m('i', {style: {background: COLORS.uneven}}), 'Waiting for the slowest'),
        m('span', m('i', {style: {background: COLORS.handoff}}), 'Handoff to the next operation')),
      this.detail(attrs.host, this.workers));
  }

  private findings(kind: string): m.Children {
    const row = this.summary;
    if (row === undefined) return undefined;
    const all = row.workers ?? row.recorded_workers;
    return [
      m('p', row.effective_workers != null &&
        `Divided evenly, ${row.effective_workers} of ${all} ${kind} could do this work in the same time. `,
      `${row.busiest_worker} worked longest: ${time(row.max_work_ns)}, against ${time(row.work_ns)} on average. `,
      `Afterwards, ${kind} waited ${time(ns(row.uneven_wait_ns) + ns(row.handoff_wait_ns))} on average.`),
      ns(row.recorded_workers) < ns(all) && m('p.ap-muted',
        `The recording has only ${row.recorded_workers} of the ${all} ${kind}. The busiest one may be missing.`),
    ];
  }

  private chart(workers: readonly Row[], kind: string): m.Children {
    const left = 40, width = 920, top = 24, bottom = 108;
    const total = (row: Row) => ns(row.work_ns) + ns(row.uneven_wait_ns) + ns(row.handoff_wait_ns);
    const max = Math.max(1, ...workers.map(total));
    const slot = width / workers.length;
    const barWidth = Math.min(56, slot * 0.8);
    return m('svg.ap-worker-chart__plot', {
      viewBox: '0 0 1000 130', role: 'group', 'aria-label': `Work and waiting of ${workers.length} ${kind}`,
    },
    m('line', {x1: left, x2: left + width, y1: bottom, y2: bottom, stroke: 'currentColor', opacity: 0.2}),
    m('text', {x: left, y: 14, fill: 'currentColor'}, time(max)),
    workers.map((row, i) => {
      const name = String(row.worker);
      const x = left + i * slot + (slot - barWidth) / 2;
      let y = bottom;
      const part = (value: SqlValue | undefined, fill: string) => {
        const height = ns(value) / max * (bottom - top);
        y -= height;
        return height > 0 && m('rect', {x, y, width: barWidth, height, fill});
      };
      const toggle = () => this.selected.set(this.selected.get() === name ? undefined : name);
      return m('g.ap-worker-chart__bar', {
        key: name, role: 'button', tabindex: 0, 'aria-label': describe(row), 'aria-pressed': String(this.selected.get() === name),
        onclick: toggle,
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); toggle();}
        },
      },
      part(row.work_ns, COLORS.work),
      part(row.uneven_wait_ns, COLORS.uneven),
      part(row.handoff_wait_ns, COLORS.handoff),
      this.selected.get() === name && m('rect', {
        x: x - 1.5, y: y - 1.5, width: barWidth + 3, height: bottom - y + 3,
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, rx: 2,
      }),
      m('rect', {x: left + i * slot, y: top, width: slot, height: bottom - top, fill: 'transparent'},
        m('title', describe(row))));
    }),
    m('text', {x: left, y: 125, fill: 'currentColor'}, String(workers[0]!.worker)),
    workers.length > 1 && m('text', {x: left + width, y: 125, 'text-anchor': 'end', fill: 'currentColor'},
      String(workers.at(-1)!.worker)));
  }

  private detail(host: ViewHost, workers: readonly Row[]): m.Children {
    const row = workers.find(({worker}) => worker === this.selected.get());
    if (row === undefined) return undefined;
    const label = `longest operation of ${row.worker}`;
    return m('.ap-worker-chart__detail', m('span', describe(row)), m(Button, {
      label: 'Show its longest in timeline', icon: 'open_in_new', compact: true, variant: ButtonVariant.Minimal,
      'aria-label': eventLinkTitle(host, label), onclick: () => host.open({id: ns(row.longest_slice_id)}),
    }));
  }
}

function describe(row: Row): string {
  return `${row.worker}: ${time(row.work_ns)} of work, waited ${time(row.uneven_wait_ns)} for the slowest and ` +
    `${time(row.handoff_wait_ns)} for the handoff`;
}

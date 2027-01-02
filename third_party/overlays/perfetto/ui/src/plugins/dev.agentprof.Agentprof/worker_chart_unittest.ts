// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {expect, test} from 'vitest';
import {drawView, liveHost, reportHost} from '../../core/embedder/agentprof_view_testing';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {viewState} from '../../core/embedder/agentprof_view_state';
import type {QueryResult, SqlValue} from '../../trace_processor/query_result';
import {StageTable} from './stage_table';
import {workerKind} from './worker_chart';

type Row = Record<string, SqlValue>;

function asResult(rows: readonly Row[]): QueryResult {
  let index = 0;
  return {
    columns: () => Object.keys(rows[0] ?? {}),
    iter: () => ({
      valid: () => index < rows.length,
      next: () => index++,
      get: (column: string) => rows[index]![column],
    }),
  } as unknown as QueryResult;
}

const worker = (index: number, work: bigint, uneven: bigint): Row => ({worker: `CU #${index}`, work_ns: work,
  uneven_wait_ns: uneven, handoff_wait_ns: 50_000n, longest_slice_id: BigInt(70 + index)});
const WORKERS = [worker(0, 1_000_000n, 0n), worker(1, 20_000n, 980_000n)];
const WAITS: Row = {recorded_workers: 2n, workers: 64n, effective_workers: 1.5, work_ns: 510_000n, max_work_ns: 1_000_000n,
  busiest_worker: 'CU #0', uneven_wait_ns: 490_000n, handoff_wait_ns: 50_000n};

const kernel = {step_id: 5n, kernel_id: 9n, launch_id: 8n, kernel_name: 'decode_step', layer_id: 0n, ts: 100n};
const ROWS: Row[] = [
  {...kernel, stage: 'attention', op: "it's merged", gpu_ns: 300n, event_id: 20n},
  {...kernel, stage: 'waiting', op: "after it's merged", gpu_ns: 100n, event_id: 20n},
  {...kernel, stage: 'embedding', op: 'lookup', gpu_ns: 100n, kernel_id: 30n, event_id: 30n},
];

function open(workers: readonly Row[]) {
  const queries: string[] = [];
  const live = liveHost(async (sql) => {
    queries.push(sql);
    return asResult(sql.includes('kernel_operation_waits') ? [WAITS] : workers);
  });
  const state = viewState(live.host, 'stages');
  const view = drawView(live.host, () => m(StageTable, {host: live.host, rows: ROWS, state}));
  return {...live, ...view, queries};
}

test('an operation inside a kernel shows its workers, and a bar opens the longest event', async () => {
  const {root, redraw, click, trace, queries} = open(WORKERS);
  await click('Show details for Attention');
  await click("Show details for it's merged");
  await redraw();
  expect(queries[0]).toContain("step_id = 5 AND stage = 'attention' AND op = 'it''s merged'");
  const text = root.querySelector('.ap-worker-chart')!.textContent!;
  expect(text).toContain('Work of each CU');
  expect(text).toContain('Divided evenly, 1.5 of 64 CUs could do this work in the same time. CU #0 worked longest');
  expect(text).toContain('The recording has only 2 of the 64 CUs.');
  const bars = [...root.querySelectorAll('.ap-worker-chart__bar')];
  expect(bars).toHaveLength(2);

  bars[1]!.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}));
  await redraw();
  expect(root.querySelector('.ap-worker-chart__detail')!.textContent).toContain('CU #1: 20µs of work');
  await click('Open longest operation of CU #1 in timeline');
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 71, {scrollToSelection: true});
});

test('waiting shows the workers of the operation before it', async () => {
  const {root, redraw, click, queries} = open(WORKERS);
  await click('Show details for Waiting');
  await click("Show details for after it's merged");
  await redraw();
  expect(queries[0]).toContain("stage = 'attention' AND op = 'it''s merged'");
  expect(root.querySelectorAll('.ap-worker-chart__bar')).toHaveLength(2);
});

test('there is no chart for ordinary kernels, without recorded workers, or in a report', async () => {
  const ordinary = open(WORKERS);
  await ordinary.click('Show details for Embedding');
  await ordinary.click('Show details for lookup');
  expect(ordinary.queries).toEqual([]);

  const empty = open([]);
  await empty.click('Show details for Attention');
  await empty.click("Show details for it's merged");
  await empty.redraw();
  expect(empty.queries).toHaveLength(1);
  expect(empty.root.querySelector('.ap-worker-chart')).toBeNull();

  const host: ViewHost = reportHost();
  const state = viewState(host, 'stages');
  const report = drawView(host, () => m(StageTable, {host, rows: ROWS, state}));
  await report.click('Show details for Attention');
  await report.click("Show details for it's merged");
  expect(host.engine.query).not.toHaveBeenCalled();
});

test('workers are called what the recording calls them', () => {
  expect(workerKind(['SM #0', 'SM #131'])).toBe('SMs');
  expect(workerKind(['SM #0', 'Copy engine'])).toBe('workers');
  expect(workerKind(['main'])).toBe('workers');
});

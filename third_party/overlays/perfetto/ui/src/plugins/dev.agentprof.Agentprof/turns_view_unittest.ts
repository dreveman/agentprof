// SPDX-License-Identifier: Apache-2.0
// Turns, linked inference and query cards, as in the UI and in a report.
import m from 'mithril';
import {expect, test, vi} from 'vitest';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {isId, viewState} from '../../core/embedder/agentprof_view_state';
import {drawView, liveHost, onlyIn, reportHost} from '../../core/embedder/agentprof_view_testing';
import {CustomSqlCard} from './custom_tab_view';
import type {CustomCardState} from './custom_tabs';
import {InferenceAnalysis} from './inference_analysis';
import {formatStepTokens} from './inference_view';
import type {Row} from './profile_format';
import {inferenceMatch, messageSteps, stageRows, turnEvents, turnRow, windowSteps} from './profile_testing';
import {addInference} from './turn_inference';
import {TurnsView} from './turns_view';

const events = turnEvents.map((event) => ({...event}));
addInference(events[0]!, inferenceMatch, (span) => (span === 8 ? ['NVIDIA H100'] : []));

const read = async (sql: string): Promise<Row[]> =>
  sql.includes('dev_agentprof_message_steps') ? messageSteps
    : sql.includes('dev_agentprof_step_evidence') ? stageRows : windowSteps;

function drawTurns(host: ViewHost, options: {read?: typeof read; row?: Row; open?: number[]} = {}) {
  const loader = {turnDetails: new Map([[100, {rows: events}]]), openTurn: vi.fn(), retryTurn: vi.fn(), moreTurns: vi.fn()};
  return drawView(host, () => m(TurnsView, {
    host, loader, clockAligned: true, rows: [options.row ?? turnRow], read: options.read, open: options.open,
    exploreInference: host.live ? () => {} : undefined,
  }));
}

test('a turn shows the same in the UI and in a report', async () => {
  const live = drawTurns(liveHost().host, {read});
  const saved = drawTurns(reportHost(), {read});
  // Reply text stays hidden until the Model response row is expanded.
  await live.click(/^Expand turn /);
  expect(live.root.textContent).not.toContain('The secret reply.');
  expect(live.root.textContent).toContain('SGLang · 1 step captured');
  await live.openAllRows();
  await saved.openAllRows();
  for (const text of ['The secret reply.', 'SGLang · 1 step captured', 'Dense FFN', 'kernel_attention', '75.0%']) {
    expect(saved.root.textContent).toContain(text);
  }
  expect(saved.root.textContent).not.toContain('Matched by');
  expect(onlyIn(live.content(), saved.content())).toEqual(
    ['[Open model response in timeline]', '[Open CPU step in timeline]', '[Open #1 in timeline]',
      '[Open CPU launch in timeline]', '[Explore inference for this response]', '[Open turn in timeline]']);
  expect(onlyIn(saved.content(), live.content())).toEqual(
    ['[Copy the event ID of model response]', '[Copy the event ID of CPU step]',
      '[Copy the event ID of #1]', '[Copy the event ID of CPU launch]']);
});

test('turns, responses, steps and stages open again from their saved state', async () => {
  const {host} = liveHost();
  const before = drawTurns(host, {read});
  await before.openAllRows();
  const after = drawTurns(host, {read});
  // Each level reads its rows when it is drawn.
  for (let i = 0; i < 4; i++) await after.redraw();
  expect(after.root.textContent).toContain('Dense FFN');
  expect(after.root.querySelectorAll('[aria-expanded="true"]').length)
    .toBeGreaterThanOrEqual(5);
  expect(after.root.querySelectorAll('.ap-turns [aria-expanded="true"]').length).toBeGreaterThan(0);
});

test('a saved page of steps that no longer exists shows the first page', async () => {
  const {host} = liveHost();
  viewState(host, 'agentprof.profile.turns').ids('open').add(100);
  viewState(host, 'agentprof.profile.turns').ids('responses').add(501);
  viewState(host, 'agentprof.profile.turns').part(501).optional('offset', isId).set(990);
  const view = drawTurns(host, {read: async (sql) => sql.includes('OFFSET 990') ? [] : read(sql)});
  for (let i = 0; i < 3; i++) await view.redraw();
  expect(view.root.textContent).not.toContain('No matching SGLang request');
  expect(view.root.textContent).toContain('Server prompt tokens');
});

test('a report can show turns open, and says when it has no inference steps', async () => {
  expect(drawTurns(reportHost()).root.querySelectorAll('.ap-turn-event')).toHaveLength(0);
  const saved = drawTurns(reportHost(), {open: [100]});
  expect(saved.root.textContent).toContain('bash');
  await saved.openAllRows();
  expect(saved.content()).toContain('The steps of this response are not included in this report.');
});

test('only the UI offers to load more turns', () => {
  const row = {...turnRow, total_turns: 250n};
  expect(drawTurns(liveHost().host, {row}).content()).toContain('[Load more turns]');
  const saved = drawTurns(reportHost(), {row}).content();
  expect(saved).toContain('This report includes 1 of 250 turns.');
  expect(saved).not.toContain('[Load more turns]');
});

test('events and steps are opened through the host', async () => {
  const host = reportHost();
  const saved = drawTurns(host, {read, open: [100]});
  await saved.click('Copy the event ID of model response');
  expect(host.open).toHaveBeenLastCalledWith({id: 501});
  await saved.openAllRows();
  await saved.click('Copy the event ID of CPU step');
  expect(host.open).toHaveBeenLastCalledWith({id: 600});
});

test('inference stages show the same in the UI and in a report', async () => {
  const analysis = (host: ViewHost, steps: boolean) => drawView(host, () => m(InferenceAnalysis, {
    host, profileId: 1, spanId: 8, steps, read, selectSteps: host.live ? () => {} : undefined,
  }));
  for (const steps of [false, true]) {
    const live = analysis(liveHost().host, steps);
    const saved = analysis(reportHost(), steps);
    for (const view of [live, saved]) {
      await view.redraw();
      await view.openAllRows();
    }
    expect(saved.root.textContent).toContain('Dense FFN');
    expect(saved.root.textContent).toContain('75.0%');
    expect(onlyIn(live.content(), saved.content())).toEqual(
      steps ? ['[Open CPU step in timeline]', '[Open #1 in timeline]', '[Open CPU launch in timeline]'] : ['[Explore steps]']);
    expect(onlyIn(saved.content(), live.content())).toEqual(
      steps ? ['[Copy the event ID of CPU step]', '[Copy the event ID of #1]', '[Copy the event ID of CPU launch]'] : []);
  }
});

function queryCard(rows: number, defaultLimit = 10): CustomCardState {
  return {
    id: 'speed', kind: 'table', title: 'Speed', sql: 'SELECT id, dur', defaultLimit,
    columns: [{name: 'dur', label: 'Duration', format: 'duration_ns'}],
    result: {
      columns: ['id', 'dur'], totalRows: rows, truncated: false,
      rows: Array.from({length: rows}, (_, i) => ({id: i + 1, dur: (i + 1) * 1_000_000})),
    },
  };
}

test('a query table keeps its SQL and sorting in a report, but not what needs the trace', async () => {
  const host = reportHost();
  const saved = drawView(host, () => m(CustomSqlCard, {host, card: queryCard(3)}));
  const live = drawView(liveHost().host, () => m(CustomSqlCard, {host: liveHost().host, card: queryCard(3)}));
  expect(onlyIn(live.content(), saved.content())).toEqual(
    ['[Refresh]', '[input Filter id]', '[input Filter Duration]', '[Set row as baseline]']);
  expect(onlyIn(saved.content(), live.content())).toEqual([]);

  await saved.click('SQL');
  expect(saved.root.querySelector('pre')?.textContent).toBe('SELECT id, dur');
  await saved.click('Duration');
  const row = saved.root.querySelector<HTMLElement>('tbody tr')!;
  expect(row.textContent).toContain('3ms');
  expect(row.title).toBe('Copy the event ID: slice #3');
  row.click();
  expect(host.open).toHaveBeenCalledWith({table: 'slice', id: 3});
});

test('a report offers filters when a table has more rows than it shows', () => {
  const host = reportHost();
  const saved = drawView(host, () => m(CustomSqlCard, {host, card: queryCard(12)}));
  expect(saved.content()).toContain('[input Filter Duration]');
  expect(saved.content()).toContain('[Show all 12 rows]');
});

test('step rows format stage-aware tokens, shared batches, prior KV, and batch GPU only in Inference Steps', async () => {
  expect(formatStepTokens({stage: 'EXTEND', batch_size: 1n, query_tokens: 1784n, kv_tokens: 1784n, prior_kv_tokens: 0n,
    kv_cache_source: 'response_usage'})).toEqual(['Batch size 1', 'New tokens 1,784', 'Total KV 1,784']);
  expect(formatStepTokens({stage: 'EXTEND', batch_size: 1n, query_tokens: 30n, kv_tokens: 3866n, prior_kv_tokens: 3836n,
    kv_cache_source: 'response_usage'})).toEqual(['Batch size 1', 'New tokens 30', 'Prior KV 3,836', 'Total KV 3,866']);
  expect(formatStepTokens({stage: 'EXTEND', batch_size: 1n, query_tokens: 3616n, kv_tokens: 20000n, prior_kv_tokens: 16384n,
    kv_cache_source: 'prior_kv_only'})).toEqual(['Batch size 1', 'New tokens 3,616', 'Prior KV 16,384', 'Total KV 20,000']);
  expect(formatStepTokens({stage: 'DECODE', batch_size: 1n, query_tokens: 1n, kv_tokens: 1785n, prior_kv_tokens: null}))
    .toEqual(['Batch size 1', 'Query tokens 1', 'Total KV 1,785']);
  expect(formatStepTokens({stage: 'EXTEND', batch_size: 4n, query_tokens: 30n, kv_tokens: 3866n, prior_kv_tokens: 3836n,
    batch_query_tokens: 512n, batch_kv_tokens: 14200n, kv_cache_source: 'sglang_request'}))
    .toEqual(['This request: 30 new tokens, 3,836 prior KV, 3,866 total KV', 'Batch of 4: 512 new tokens, 14,200 total KV']);
  expect(formatStepTokens({stage: 'MIXED', batch_size: 3n, query_tokens: null, kv_tokens: null,
    batch_query_tokens: 256n, batch_kv_tokens: 9000n}))
    .toEqual(['Batch of 3: 256 new tokens, 9,000 total KV']);

  // Both Inference -> Steps and expanded Turns render the stage bar and batch GPU identically.
  const infSteps = drawView(liveHost().host, () => m(InferenceAnalysis, {
    host: liveHost().host, profileId: 1, spanId: 8, steps: true, read,
  }));
  await infSteps.redraw();
  expect(infSteps.root.textContent).toContain('28.00 ms batch GPU');
  expect(infSteps.root.textContent).toContain('Query tokens 1');
  expect(infSteps.root.textContent).toContain('Total KV 1,201');
  expect(infSteps.root.querySelectorAll('.ap-step-stages-bar').length).toBe(1);

  const turns = drawTurns(liveHost().host, {read});
  await turns.openAllRows();
  expect(turns.root.querySelectorAll('.ap-turn-response--open > .ap-turn-response-body').length).toBe(1);
  expect(turns.root.textContent).toContain('Cached prompt KV');
  expect(turns.root.textContent).toContain('900 (response usage)');
  expect(turns.root.textContent).toContain('28.00 ms batch GPU');
  expect(turns.root.querySelectorAll('.ap-step-stages-bar').length).toBe(1);
  expect(turns.root.textContent).not.toContain('Matched by');
});

test('priced turns show turn cost, response cost and expandable 4-way breakdown; unpriced turns stay clean', async () => {
  const priced = drawTurns(reportHost(), {open: [100]});
  expect(priced.root.textContent).toContain('$0.037');
  expect(priced.root.textContent).toContain('$0.025 · first content 150.0 ms · 200 output tokens');
  await priced.openAllRows();
  expect(priced.root.textContent).toContain('Total cost$0.025');
  expect(priced.root.textContent).toContain('Cache write$0.015');

  const unpricedEvents = turnEvents.map((e) => ({
    ...e, response_text: null, has_inference: 0n,
    cost_usd: null, cost_input_usd: null, cost_output_usd: null, cost_cache_read_usd: null, cost_cache_write_usd: null,
  }));
  const unpricedTurn = {...turnRow, cost_usd: null, cost_samples: 0n};
  const loader = {turnDetails: new Map([[100, {rows: unpricedEvents}]]), openTurn: vi.fn(), retryTurn: vi.fn(), moreTurns: vi.fn()};
  const unpriced = drawView(reportHost(), () => m(TurnsView, {
    host: reportHost(), loader, clockAligned: true, rows: [unpricedTurn], open: [100],
  }));
  expect(unpriced.root.textContent).not.toContain('$');
  expect(unpriced.root.querySelector('.ap-turn-response')).toBeNull();
});

test('TurnsView compares matching root turns against baseline turns and skips subagent turns', async () => {
  const baseTurn: Row = {
    ...turnRow,
    prompt_id: 200n, capture_id: 3n, root_capture_id: 3n, is_subagent: 0n,
    display_end_ts: (turnRow.start_ts as bigint) + 15_000_000_000n,
    models_only_ns: 9_000_000_000n, tools_only_ns: 1_000_000_000n,
    model_calls: 4n, tools: 3n, cost_usd: 0.068,
  };
  const subagentTurn: Row = {
    ...turnRow,
    prompt_id: 101n, capture_id: 2n, root_capture_id: 1n, is_subagent: 1n, turn_number: 1n,
  };
  const loader = {
    turnDetails: new Map([[100, {rows: events}], [101, {rows: events}]]),
    openTurn: vi.fn(), retryTurn: vi.fn(), moreTurns: vi.fn(),
  };
  const curSys = new Map([[100, {prompt_id: 100n, harness_cpu_ms: 500, child_cpu_ms: 300, runnable_ms: 80,
    uninterruptible_ms: 40, peak_tree_rss_bytes: 450_000_000, spawned_children: 2n}]]);
  const baseSys = new Map([[200, {prompt_id: 200n, harness_cpu_ms: 900, child_cpu_ms: 600, runnable_ms: 200,
    uninterruptible_ms: 100, peak_tree_rss_bytes: 900_000_000, spawned_children: 8n}]]);
  const view = drawView(reportHost(), () => m(TurnsView, {
    host: reportHost(), loader, clockAligned: true, rows: [turnRow, subagentTurn],
    open: [100], systemByPrompt: curSys, baselineTurns: [baseTurn], baselineSystemByPrompt: baseSys, deltaMode: 'both',
  }));
  const cards = view.root.querySelectorAll('.ap-turn');
  expect(cards).toHaveLength(2);
  // Root Turn 1 matches baseline Turn 1: header delta, parallel activity bar, baseline note, system deltas.
  expect(cards[0]!.querySelectorAll('.ap-turn-activity-compare').length).toBe(1);
  expect(cards[0]!.querySelector('.ap-turn-duration-group .ap-delta--better')?.textContent).toContain('−5.00 s');
  expect(cards[0]!.querySelector('.ap-turn-baseline-note')?.textContent).toContain('Baseline Turn 1:');
  expect(cards[0]!.querySelector('.ap-turn-system .ap-delta--better')?.textContent).toContain('−700.0 ms');
  // Subagent Turn 1 must NOT match root baseline Turn 1.
  expect(cards[1]!.querySelectorAll('.ap-turn-activity-compare').length).toBe(0);
  expect(cards[1]!.querySelector('.ap-turn-duration-group .ap-delta')).toBeNull();
});

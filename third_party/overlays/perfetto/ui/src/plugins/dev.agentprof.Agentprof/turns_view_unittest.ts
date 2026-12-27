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
  await live.openAllRows();
  await saved.openAllRows();
  for (const text of ['The secret reply.', 'SGLang · 1 step', 'Dense FFN', 'kernel_attention', '75.0%']) {
    expect(saved.root.textContent).toContain(text);
  }
  expect(onlyIn(live.content(), saved.content())).toEqual(
    ['[Open model response in timeline]', '[Open #1 in timeline]', '[Open CPU launch in timeline]',
      '[Explore inference for this response]', '[Open turn in timeline]']);
  expect(onlyIn(saved.content(), live.content())).toEqual(
    ['[Copy the event ID of model response]', '[Copy the event ID of #1]', '[Copy the event ID of CPU launch]']);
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
  await saved.click('CPU step');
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
      steps ? ['[Open #1 in timeline]', '[Open CPU launch in timeline]'] : ['[Explore steps]']);
    expect(onlyIn(saved.content(), live.content())).toEqual(
      steps ? ['[Copy the event ID of #1]', '[Copy the event ID of CPU launch]'] : []);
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

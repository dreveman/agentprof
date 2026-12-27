// SPDX-License-Identifier: Apache-2.0
// Every PyTorch card, drawn as in the UI and as in an evidence report.
import {expect, test, vi} from 'vitest';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {drawView, liveHost, onlyIn, reportHost} from '../../core/embedder/agentprof_view_testing';
import type {ProfilerSpanData} from './overview_data';
import {SpanViews} from './profile_views';
import {testData, workloadMetrics} from './span_testing';

type Card = {[K in keyof SpanViews]: SpanViews[K] extends () => unknown ? K : never}[keyof SpanViews];

function draw(host: ViewHost, card: Card, options: {data?: ProfilerSpanData; baseline?: ProfilerSpanData; openTab?: (tab: string) => void} = {}) {
  const views = new SpanViews(host);
  views.show({data: testData, ...options});
  return drawView(host, () => views[card]());
}

const links = (...names: string[]) => ({
  ui: names.map((name) => `[Open ${name} in timeline]`),
  report: names.map((name) => `[Copy the event ID of ${name}]`),
});
const ranks = links('Rank 0', 'Step 2', 'Rank 1');

// What each side shows that the other doesn't, with all rows open. The type
// requires every card; the two others are compared below.
const CARDS: Readonly<Record<Exclude<Card, 'functions' | 'operators'>, {shows: string[]; ui?: string[]; report?: string[]; workload?: boolean}>> = {
  summaryCard: {shows: ['2 ranks', 'NCCL backend', '## forward ##'], ...links('PyTorch Profiler (0)')},
  ranksSummaryCard: {shows: ['Rank 0', 'Rank 1'], ui: ['[Explore ranks]', ...ranks.ui], report: ranks.report},
  acceleratorsSummaryCard: {shows: ['NVIDIA H100'], ui: ['[Explore accelerator]']},
  topFunctionsCard: {shows: ['## forward ##'], ui: ['[Explore functions]']},
  topOperatorsCard: {shows: ['aten::mm'], ui: ['[Explore operators]']},
  steps: {shows: ['Step cadence']},
  workload: {workload: true, shows: ['85.4 tok/s', 'Latency breakdown'],
    ui: ['[Inspect in timeline]', 'Select "Inspect in timeline" to view the raw debug arguments on the Profile slice.']},
  ranks: {shows: ['Rank 0', 'Rank 1', 'Rank 0 step & phase timeline'], ...ranks},
  tensors: {shows: ['aten::mm', '[32, 64]']},
  memory: {shows: ['Largest allocation changes', '+4 MiB'], ...links('memory event')},
  kernels: {shows: ['gemm'], ...links('#1')},
  accelerators: {shows: ['NVIDIA H100', 'CUDA graphs', 'gemm'],
    ui: ['[Open #1 in timeline]', '[Open in timeline]'], report: ['[Copy the event ID of #1]', '[Copy event ID]']},
};

test.each(Object.entries(CARDS))('%s shows the same in the UI and in a report', async (name, {shows, ui = [], report = [], workload}) => {
  const card = name as Card;
  const data = workload ? {...testData, workloadMetrics} : testData;
  const live = draw(liveHost().host, card, {data, openTab: () => {}});
  const saved = draw(reportHost(), card, {data});
  await live.openAllRows();
  await saved.openAllRows();
  for (const text of shows) expect(saved.root.textContent).toContain(text);
  expect(onlyIn(live.content(), saved.content())).toEqual(ui);
  expect(onlyIn(saved.content(), live.content())).toEqual(report);
  expect(saved.root.innerHTML).not.toMatch(/in (the )?timeline|open the timeline|Explore/i);
});

test.each([...Object.keys(CARDS), 'functions', 'operators'])('%s looks the same when it is drawn again from its saved state', async (name) => {
  const card = name as Card;
  const data = name === 'workload' ? {...testData, workloadMetrics} : testData;
  const {host} = liveHost();
  const before = draw(host, card, {data});
  const headers = () => before.root.querySelectorAll<HTMLElement>('table:first-of-type th.pf-pytorch-sortable');
  headers()[headers().length - 1]?.click();
  await before.redraw();
  await before.openAllRows();
  for (const details of before.root.querySelectorAll('details')) details.open = true;
  await before.redraw();
  const after = draw(host, card, {data});
  for (let i = 0; i < 4; i++) await after.redraw();
  expect(after.root.innerHTML).toBe(before.root.innerHTML);
});

test.each(['accelerators', 'kernels', 'ranks'] as const)('%s keep their baseline', async (card) => {
  const {host} = liveHost();
  const before = draw(host, card);
  await before.openAllRows();
  await before.click('Set as baseline');
  expect(before.content().join()).toMatch(/Baseline (kernel|rank)/);
  const after = draw(host, card);
  for (let i = 0; i < 4; i++) await after.redraw();
  expect(after.root.innerHTML).toBe(before.root.innerHTML);
});

test('selecting another profile starts fresh, and the same one keeps its state', async () => {
  const {host} = liveHost();
  const open = (span: number) => {
    const views = new SpanViews(host);
    views.select(span);
    views.show({data: testData});
    return drawView(host, () => views.tensors());
  };
  await open(1).openAllRows();
  expect(open(1).root.querySelector('[aria-expanded="true"]')).not.toBeNull();
  expect(open(2).root.querySelector('[aria-expanded="true"]')).toBeNull();
  expect(open(1).root.querySelector('[aria-expanded="true"]')).toBeNull();
});

test('a report copies event IDs where the UI opens the timeline', async () => {
  const host = reportHost();
  await draw(host, 'memory').click('Copy the event ID of memory event');
  expect(host.open).toHaveBeenCalledWith(expect.objectContaining({id: 80, start: testData.memoryPoints![0]!.ts}));

  const {host: live, trace, navigate} = liveHost();
  await draw(live, 'memory').click('Open memory event in timeline');
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 80, {scrollToSelection: true});
  expect(navigate).toHaveBeenCalledWith(expect.anything(), '/viewer');
});

test('a call without saved operations says so instead of showing those of another call', async () => {
  for (const card of ['functions', 'operators'] as const) {
    const saved = draw(reportHost(), card);
    await saved.openAllRows();
    expect(saved.content()).toContain('The operations of this call are not included in this report.');
    expect(saved.content()).not.toContain('Call timeline');
    // The UI can still load them, and shows recorded samples until then.
    const live = draw(liveHost(async () => {throw new Error('Not loaded');}).host, card);
    await live.openAllRows();
    expect(live.content()).toContain('Call timeline');
  }
});

test('buttons to other tabs open the tab', async () => {
  const openTab = vi.fn();
  await draw(liveHost().host, 'topOperatorsCard', {openTab}).click('Explore operators');
  expect(openTab).toHaveBeenLastCalledWith('operators');
  await draw(liveHost().host, 'acceleratorsSummaryCard', {openTab}).click('Explore accelerator');
  expect(openTab).toHaveBeenLastCalledWith('accelerator');
});

test('comparing with another profile shows the same differences in both', () => {
  const baseline: ProfilerSpanData = {...testData, kernelTime: 10_000_000n, deviceBusyTime: 10_000_000n, kernelCount: 1};
  const live = draw(liveHost().host, 'acceleratorsSummaryCard', {baseline});
  const saved = draw(reportHost(), 'acceleratorsSummaryCard', {baseline});
  expect(saved.content()).toEqual(live.content());
  expect(onlyIn(saved.content(), draw(reportHost(), 'acceleratorsSummaryCard').content()).join()).toContain('+100.0%');
});

test('a kernel can be the baseline of its table in a report', async () => {
  const [gemm] = testData.kernels;
  const saved = draw(reportHost(), 'kernels', {
    data: {...testData, kernels: [gemm!, {...gemm!, name: 'softmax', total: 5_000_000n}]},
  });
  await saved.openAllRows();
  const before = saved.content();
  await saved.click('Set as baseline');
  expect(onlyIn(saved.content(), before)).toEqual(expect.arrayContaining(['Baseline kernel:', 'Comparing metrics against baseline:']));
});

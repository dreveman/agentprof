// SPDX-License-Identifier: Apache-2.0
// Reports from a made-up trace, opened with the code that runs in the browser.
import m from 'mithril';
import {afterEach, expect, test, vi} from 'vitest';
import {overviewQueryFor, PROFILES_QUERY, turnEventsQuery, turnsPageQuery} from '../plugins/dev.agentprof.Agentprof/overview_queries';
import {claudeSession, piSession, profileRows, PROMPT, turnEvents, turnRow} from '../plugins/dev.agentprof.Agentprof/profile_testing';
import type {Row} from '../plugins/dev.agentprof.Agentprof/profile_format';
import * as spanData from '../plugins/org.pytorch.PyTorchProfiler/overview_data';
import {testData, testSpan, workloadMetrics} from '../plugins/org.pytorch.PyTorchProfiler/span_testing';
import {decode, type SavedTable} from './codec';
import {buildReport, type ReportData} from './document';
import {ELEMENTS, listProfiles, ReportSource} from './elements';
import {SavedEngine} from './engine';

const asTable = (rows: readonly Row[]): SavedTable => ({columns: Object.keys(rows[0] ?? {}), rows: [...rows] as SavedTable['rows']});

function trace(): SavedEngine {
  const tables = new Map<string, SavedTable>([[PROFILES_QUERY, asTable([piSession, claudeSession])]]);
  for (const id of [1, 3]) {
    for (const [key, rows] of Object.entries(profileRows)) {
      tables.set(overviewQueryFor(key as Parameters<typeof overviewQueryFor>[0], id), asTable(rows));
    }
  }
  tables.set(turnsPageQuery(0, 1), asTable([turnRow]));
  tables.set(turnEventsQuery(100), asTable(turnEvents.map((event) => ({...event, has_inference: 0n}))));
  return new SavedEngine(tables);
}

async function make(page: string, includeContent = false) {
  const report = await buildReport(new ReportSource(trace(), includeContent), `<h1>Test</h1>\n${page}`,
    {script: '', style: ''}, {trace: 'run.pftrace', sha256: 'abc', created: '2026-01-02'});
  const parsed = new DOMParser().parseFromString(report.html, 'text/html');
  const data = decode(parsed.getElementById('report-data')!.textContent!) as ReportData;
  return {...report, parsed, data};
}

/** Runs the page's script on it, as a browser does. */
async function open(page: Awaited<ReturnType<typeof make>>): Promise<HTMLElement> {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener() {}}));
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback));
  document.body.innerHTML = page.parsed.body.innerHTML;
  vi.resetModules();
  await import('./runtime');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(document.documentElement.dataset.report).toBe('ready');
  return document.body;
}

function mockSpan(data: spanData.ProfilerSpanData) {
  vi.spyOn(spanData, 'loadProfilerSpans').mockResolvedValue([testSpan]);
  vi.spyOn(spanData, 'loadProfilerSpanData').mockResolvedValue(data);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  delete document.documentElement.dataset.report;
});

test('ranks and workload can be shown in a report', async () => {
  mockSpan({...testData, workloadMetrics});
  const body = await open(await make('<ap-ranks></ap-ranks><ap-workload></ap-workload>'));
  const [ranks, workload] = body.querySelectorAll('[data-ap]');
  for (const text of ['Recorded ranks', 'Rank 0', 'Rank 1', 'NVIDIA H100']) expect(ranks!.textContent).toContain(text);
  for (const text of ['Workload performance', '85.4 tok/s', 'Latency breakdown', '15.25']) expect(workload!.textContent).toContain(text);
  expect(body.textContent).not.toContain('need JavaScript');
  // Rows still open, from the saved data.
  ranks!.querySelector<HTMLElement>('button[aria-expanded="false"]')!.click();
  m.redraw.sync();
  expect(ranks!.textContent).toContain('step & phase timeline');
});

test('elements of one profile store its data once', async () => {
  mockSpan(testData);
  const one = await make('<ap-operators></ap-operators>');
  const three = await make('<ap-operators></ap-operators><ap-memory></ap-memory><ap-steps></ap-steps>');
  expect(three.html.length - one.html.length).toBeLessThan(1000);
  const items = Object.values(three.data.items).map(({data}) => (data as {data: unknown}).data);
  expect(items[0]).toBe(items[2]);
});

test('an element without data is an error, not an empty card', async () => {
  mockSpan({...testData, ranksSummary: [], memory: [], tensorInputs: []});
  await expect(make('<ap-ranks></ap-ranks>\n<ap-memory></ap-memory>\n<ap-tensors></ap-tensors>\n<ap-workload></ap-workload>'))
    .rejects.toMatchObject({problems: [2, 3, 4, 5].map((line) => expect.stringMatching(`^Line ${line}: .* has no data for this element`))});
});

const PROFILE_ELEMENTS = ['summary', 'activity', 'turns', 'models', 'tools', 'tool-calls', 'scripts', 'parallelism', 'context',
  'sessions', 'health', 'system', 'processes', 'threads'];

test('recorded text stays out of a report unless it is asked for', async () => {
  const page = PROFILE_ELEMENTS.map((name) => `<ap-${name}${name === 'turns' ? ' open' : ''}></ap-${name}>`).join('\n');
  const standard = await make(page);
  expect(standard.html).not.toMatch(/secret/i);
  expect(standard.html).toContain('were left out');
  const body = await open(standard);
  expect(body.textContent).toContain('Prompt not included in this report');
  expect(body.textContent).toContain('Not included');

  const full = await make(page, true);
  for (const text of [PROMPT, 'The secret reply.', 'cat secret.txt', 'secret output']) expect(full.html).toContain(text);
  expect((await open(full)).textContent).toContain(PROMPT);
});

test('a comparison names both profiles', async () => {
  const body = await open(await make('<ap-summary profile="2" baseline="1"></ap-summary>'));
  expect(body.querySelector('.report-comparison')?.textContent)
    .toBe('Current: Claude Code, model-c, session cccccccc · Baseline: Pi, model-a, session aaaaaaaa');
});

test('profiles are chosen by the number that --profiles lists', async () => {
  mockSpan(testData);
  expect(await listProfiles(new ReportSource(trace()))).toBe([
    'profile="1"  capture_id 1 · pi · model-a · session aaaaaaaa-1111-4111-8111-111111111111 · 1 turns · 10.00 s',
    'profile="2"  capture_id 3 · claude-code · model-c · session cccccccc-3333-4333-8333-333333333333 · 1 turns · 12.00 s',
    'span="1"  span_id 1 · PyTorch Profiler (0) · 0.050 s',
  ].join('\n'));
  await expect(make('<ap-summary profile="3"></ap-summary>\n<ap-summary profile="x"></ap-summary>\n<ap-turns limit="0"></ap-turns>\n<ap-turns turn="9"></ap-turns>'))
    .rejects.toMatchObject({problems: [
      expect.stringContaining('no profile="3". This trace has 1 to 2'), expect.stringContaining('no profile="x"'),
      expect.stringContaining('limit="0" must be a whole number above 0'), expect.stringContaining('no turn="9"'),
    ]});
});

test('every element describes itself', () => {
  for (const [name, {about, params}] of Object.entries(ELEMENTS)) {
    expect(about, name).toMatch(/^[A-Z].*[^.]$/);
    for (const text of Object.values(params ?? {})) expect(text.length, name).toBeGreaterThan(10);
  }
});

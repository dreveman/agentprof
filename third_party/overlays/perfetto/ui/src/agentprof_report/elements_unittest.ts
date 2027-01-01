// SPDX-License-Identifier: Apache-2.0
// Reports from a made-up trace, opened with the code that runs in the browser.
import m from 'mithril';
import type {QueryEngine} from '../core/embedder/agentprof_view_host';
import {afterEach, expect, test, vi} from 'vitest';
import {inferenceStagesQuery, inferenceWindowQuery, LINKED_SPANS_QUERY, overviewQueryFor, PROFILES_QUERY, turnEventsQuery, turnsPageQuery} from '../plugins/dev.agentprof.Agentprof/overview_queries';
import {claudeSession, piSession, profileRows, PROMPT, stageRows, turnEvents, turnRow, windowSteps} from '../plugins/dev.agentprof.Agentprof/profile_testing';
import type {Row} from '../plugins/dev.agentprof.Agentprof/profile_format';
import * as spanData from '../plugins/org.pytorch.PyTorchProfiler/overview_data';
import {testData, testSpan, workloadMetrics} from '../plugins/org.pytorch.PyTorchProfiler/span_testing';
import {decode, type SavedTable} from './codec';
import {buildReport, type ReportData} from './document';
import {ELEMENTS, listProfiles, ReportSource} from './elements';
import {SavedEngine} from './engine';
import {SECTION_COLUMNS} from './text';

const asTable = (rows: readonly Row[]): SavedTable => ({columns: Object.keys(rows[0] ?? {}), rows: [...rows] as SavedTable['rows']});

function trace(): QueryEngine {
  const tables = new Map<string, SavedTable>([[PROFILES_QUERY, asTable([piSession, claudeSession])]]);
  for (const id of [1, 3]) {
    for (const [key, rows] of Object.entries(profileRows)) {
      tables.set(overviewQueryFor(key as Parameters<typeof overviewQueryFor>[0], id), asTable(rows));
    }
  }
  tables.set(turnsPageQuery(0, 1), asTable([turnRow]));
  tables.set(turnsPageQuery(0, 3), asTable([{...turnRow, prompt_id: 200n, capture_id: 3n, root_capture_id: 3n}]));
  tables.set(turnEventsQuery(100), asTable(turnEvents.map((event) => ({...event, has_inference: 0n}))));
  tables.set(LINKED_SPANS_QUERY, asTable([{root_capture_id: 1n, span_id: 1n}]));
  tables.set(inferenceWindowQuery(1, 1), asTable(windowSteps));
  tables.set(inferenceStagesQuery(600), asTable(stageRows));
  const saved = new SavedEngine(tables);
  const waterfall = asTable([{row_kind: 'activity', name: '', ts: 10_000_000n, dur: 0n, depth: 0n, overlap: 20_000_000n}]);
  return {query: (sql) => sql.includes('org_pytorch_recording_waterfall')
    ? new SavedEngine(new Map([[sql, waterfall]])).query(sql) : saved.query(sql)};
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
  const size = (report: typeof one) => report.parsed.getElementById('report-data')!.textContent!.length;
  expect(size(three) - size(one)).toBeLessThan(1000);
  const items = Object.values(three.data.items).map(({data}) => (data as {data: unknown}).data);
  expect(items[0]).toBe(items[2]);
});

test('an element without data is an error, not an empty card', async () => {
  mockSpan({...testData, ranksSummary: [], memory: [], tensorInputs: []});
  await expect(make('<ap-ranks></ap-ranks>\n<ap-memory></ap-memory>\n<ap-tensors></ap-tensors>\n<ap-workload></ap-workload>'))
    .rejects.toMatchObject({problems: [2, 3, 4, 5].map((line) => expect.stringMatching(`^Line ${line}: .* has no data for this element`))});
});

const PROFILE_ELEMENTS = ['summary', 'activity', 'cost', 'turns', 'models', 'tools', 'tool-calls', 'scripts', 'parallelism', 'context',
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

// The same numbers twice: what agents read, and what people see.
const EVIDENCE: Readonly<Record<string, ReadonlyArray<readonly [text: string, drawn: string]>>> = {
  'link': [['Open in Agent Profiler', 'Open in Agent Profiler']],
  'summary': [['duration_ms: 10000', '10.00 s'], ['tokens_per_s: 50', 'TOKENS/S50'], ['context_share: 0.025', '2.5%'], ['cost_usd: 0.042', 'TOTAL COST$0.042']],
  'activity': [['models_only_ms: 5900', '5.90 s'], ['scripts_only_ms: 50', '50.0 ms'], ['harness_cpu_ms: 500', '500.0 ms harness CPU']],
  'cost': [['cost_usd: 0.042', '$0.042'], ['cost_cache_write_usd: 0.02', 'Cache write: $0.020']],
  'turns': [['models_only_ns: 6000000000', 'Model 6.00 s'], ['| 501 | assistant-message | — | 3000000000 | 150 | 200 |', '$0.025 · first content 150.0 ms · 200 output tokens'],
    ['| 3000 | 100 | 201 | tool-execution | bash | 300000000 |', '300 ms']],
  'models': [['first_content_ms: 150.5', '150.5 ms'], ['output_tokens: 300', '300'], ['cost_usd: 0.037', '$0.037']],
  'tools': [['| bash | 1 | 300 | 300 | 1 | 1 | 0 |', '300.0 ms75.0%300.0 ms'], ['cpu_ms: 114', '114.0 ms']],
  'tool-calls': [['| 201 | bash | 120.5 | 0 | 1 |', '120.5 ms'], ['child_processes: bash,node', 'bash,node']],
  'scripts': [['line_count: 3 · calls: 1 · duration_ms: 70', '3 lines70.0 ms1']],
  'parallelism': [['parallel_ms: 20 · peak_tools: 2', 'Peak concurrent tools2Time with 2+ tools20.0 ms']],
  'context': [['estimated_tokens: 5000 · window_tokens: 200000', '5,000 estimated tokens of 200,000'], ['"messages":2500', 'Conversation2,500'],
    ['delta_tokens: 2400', '+2,400']],
  'sessions': [['| 1 | — | Primary | pi | model-a |', 'model-a'], ['| 10000 | 6000 | 50 | 1 |', '502.5%10.00 s$0.0421']],
  'health': [['incomplete: 1 · unavailable_children: 1', '1 child sessions have no retained recording'], ['| Lane overflows | 2 |', 'Lane overflows2']],
  'system': [['harness_cpu_ms: 500', '500.0 ms'], ['min_mem_available_pct: 65.9', '65.9%']],
  'processes': [['| 1 | 10 | pi | harness | 0 | 2 | 500 | 60 | 40 |', 'pi10harness2500.0 ms60.0 ms40.0 ms']],
  'threads': [['running_ms: 450 · runnable_ms: 50 · uninterruptible_ms: 40', '450.0 ms50.0 ms40.0 ms']],
  'inference': [['model_responses: 1 · decode_steps: 1', '1 model response1 Decode step'], ['| Dense FFN | 21 | 75 |', 'Dense FFN21.000 ms75.0%']],
  'inference-steps': [['| Attention | 7 | 25 |', 'Attention7.000 ms25.0%'], ['step_id: 600 · forward_id: 7 · stage: DECODE', 'DECODE #7']],
  'profile': [['mean_step_ms: 10', '10ms mean'], ['functions_only_ms: 10 · kernels_only_ms: 0 · overlap_ms: 20 · unattributed_ms: 20',
    'Functions only 10msKernels only 0sFunction + kernel overlap 20msUnattributed 20ms']],
  'accelerators': [['busy_ms: 20 · busy_pct: 40 · utilization_pct: 80', '20ms40.0% of profile'], ['graph_id: 42', '1 graph']],
  'kernels': [['share_pct: 100 · mean_ms: 10 · p90_ms: 11 · p99_ms: 12', '100.0%20ms10ms11ms12ms2']],
  'functions': [['total_ms: 30 · mean_ms: 30', '30ms30ms'], ['operator_calls: 2 · kernels: 2', '122']],
  'operators': [['self_ms: 10 · total_ms: 12 · mean_ms: 6', '10ms12ms6ms']],
  'tensors': [['dims: [32, 64] · strides: [64, 1] · calls: 2', '[32, 64]float[64, 1]100.0%2']],
  'memory': [['peak_allocated_bytes: 8388608 · peak_reserved_bytes: 16777216', '8 MiB16 MiB'], ['offset_ms: 4 ', '+4ms']],
  'steps': [['steps: 2 · mean_ms: 10', 'Measured intervals2Mean cadence10ms'], ['| 71 | 6 | ProfilerStep#6 | 10 |', 'Step 610ms']],
  'ranks': [['| 0 | 100 | 0 | NVIDIA H100 | 1 | 40 | 40 | 1000 | 500 | 30 | 20 | 10 | 30 |', '40ms+10ms20ms10ms']],
  'workload': [['output_token_throughput: 85.4', '85.4 tok/s'], ['p99_ttit_ms: 15.25', '15.25 ms']],
};

test('the text of an element has the numbers that it draws', async () => {
  mockSpan({...testData, workloadMetrics});
  const names = Object.keys(EVIDENCE);
  expect(names).toEqual(Object.keys(ELEMENTS).filter((name) => ELEMENTS[name]!.body === undefined));
  const page = await make(names.map((name) => `<ap-${name}${name === 'turns' ? ' open' : ''}></ap-${name}>`).join('\n'));
  const body = await open(page);
  await new Promise((resolve) => setTimeout(resolve, 10));
  m.redraw.sync();
  const drawn = [...body.querySelectorAll('[data-ap]')].map((node) => node.textContent);
  names.forEach((name, i) => {
    for (const [text, shown] of EVIDENCE[name]!) {
      expect(page.log[i]).toContain(text);
      expect(drawn[i]).toContain(shown);
    }
    expect(page.log[i], name).not.toMatch(/secret|undefined|NaN/i);
  });
});

test('text of a comparison has both profiles', async () => {
  const {log} = await make('<ap-tools profile="2" baseline="1"></ap-tools>\n<ap-turns profile="1" baseline="2"></ap-turns>\n<ap-system profile="1" baseline="2"></ap-system>');
  expect(log[0]).toContain('dev_agentprof_profile_tools (2 rows)');
  expect(log[0]).toContain('dev_agentprof_profile_tools, baseline (2 rows)');
  expect(log[1]).toContain('dev_agentprof_profile_turn_summary (1 row)');
  expect(log[1]).toContain('dev_agentprof_profile_turn_summary, baseline (1 row)');
  expect(log[2]).toContain('dev_agentprof_system_process_groups (2 rows)');
  expect(log[2]).toContain('dev_agentprof_system_process_groups, baseline (2 rows)');
});

test('text uses columns that the profile queries have', () => {
  for (const [section, names] of Object.entries(SECTION_COLUMNS)) {
    const rows = profileRows[section]!;
    if (rows.length > 0) expect(Object.keys(rows[0]!), section).toEqual(expect.arrayContaining([...names]));
  }
});

test('every element describes itself', () => {
  for (const [name, {about, params}] of Object.entries(ELEMENTS)) {
    expect(about, name).toMatch(/^[A-Z].*[^.]$/);
    for (const text of Object.values(params ?? {})) expect(text.length, name).toBeGreaterThan(10);
  }
});

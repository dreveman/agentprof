// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {OverviewLoader, TAB_QUERIES, createTurnSetup, type OverviewSection} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/overview_loader.ts';
import {OVERVIEW_QUERIES, OVERVIEW_SELECTS, overviewQueryFor, turnsPageQuery} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/overview_queries.ts';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Database} from 'bun:sqlite';

const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('Overview fetches only visible tabs and caches shared/in-flight sections', async () => {
  const requested: OverviewSection[] = [];
  const pending = new Map<OverviewSection, (rows: string[]) => void>();
  const loader = new OverviewLoader<string>(key => {
    requested.push(key);
    return new Promise(resolve => pending.set(key, resolve));
  }, () => {});
  loader.open('Summary');
  await turn();
  expect(new Set(requested)).toEqual(new Set(TAB_QUERIES.Summary));
  expect(requested).not.toContain('context_changes');
  expect(requested).not.toContain('responses');
  expect(requested).not.toContain('script_calls');
  loader.open('Turns'); loader.open('Turns');
  loader.open('Context');
  await turn();
  expect(requested.filter(key => key === 'models')).toHaveLength(1);
  expect(requested.filter(key => key === 'context_latest')).toHaveLength(1);
  expect(requested.filter(key => key === 'responses')).toHaveLength(1);
  expect(['context_snapshots', 'context_changes', 'context_history', 'context_compactions']
    .every(key => requested.includes(key as OverviewSection))).toBe(true);
  loader.open('Sessions'); loader.open('Tools'); loader.open('System');
  await turn();
  expect(new Set(requested)).toEqual(new Set(Object.keys(OVERVIEW_QUERIES)));
  for (const [key, finish] of pending) finish([key]);
  await turn();
  expect(loader.data.responses?.rows).toEqual(['responses']);
  loader.open('Summary'); loader.open('Tools'); loader.open('System');
  await turn();
  expect(requested).toHaveLength(Object.keys(OVERVIEW_QUERIES).length);
});

test('preload prepares built-in tabs once and skips absent optional data', async () => {
  const requested: OverviewSection[] = [];
  const loader = new OverviewLoader<{scripts?: number; has_system_data?: number}>(async key => {
    requested.push(key);
    return [{scripts: 0, has_system_data: 0}];
  }, () => {});
  await loader.preload();
  const reads = requested.length;
  for (const tab of ['Turns', 'Tools', 'Sessions', 'Context', 'Summary'] as const) await loader.open(tab);
  expect(requested).toHaveLength(reads);
  expect(requested).toContain('turns');
  expect(requested).toContain('context_history');
  expect(requested).not.toContain('script_calls');
  expect(requested).not.toContain('system_threads');
});

test('Tools avoids script and system queries when Summary confirms neither exists', async () => {
  const requested: OverviewSection[] = [];
  const loader = new OverviewLoader<{scripts?: number; has_system_data?: number}>(async key => {
    requested.push(key);
    if (key === 'summary') return [{scripts: 0}];
    if (key === 'system_summary') return [{has_system_data: 0}];
    return [{}];
  }, () => {});
  loader.open('Summary'); await turn();
  loader.open('Tools'); await turn();
  expect(requested).toContain('slow');
  expect(requested).not.toContain('scripts');
  expect(requested).not.toContain('script_calls');
  expect(requested).not.toContain('system_processes');
});

test('Overview isolates failures and ignores late results after disposal', async () => {
  let changed = 0;
  let resolve!: (rows: string[]) => void;
  const loader = new OverviewLoader<string>(key => key === 'slow' ? Promise.reject(new Error('bad section')) :
    key === 'summary' ? new Promise(done => {resolve = done;}) : Promise.resolve([key]), () => {changed++;});
  loader.open('Tools');
  await turn();
  expect(loader.data.slow?.error).toContain('bad section');
  expect(loader.data.tools?.rows).toEqual(['tools']);
  const before = changed;
  loader.dispose();
  resolve(['late']);
  await turn();
  expect(loader.data.summary?.rows).toBeUndefined();
  expect(changed).toBe(before);
  const neverStarted: OverviewSection[] = [];
  const removed = new OverviewLoader(key => {neverStarted.push(key); return Promise.resolve([]);}, () => {});
  removed.open('Summary'); removed.dispose();
  await turn();
  expect(neverStarted).toEqual([]);
});

test('Overview shows unfinished tools and scripts without inventing durations', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE dev_agentprof_tool_call_details (
      id INTEGER PRIMARY KEY, capture_id INTEGER, session TEXT, call_id TEXT, name TEXT, ts INTEGER, dur INTEGER, incomplete INTEGER,
      is_error INTEGER, intent TEXT, arguments TEXT, args_truncated INTEGER, output TEXT, output_truncated INTEGER,
      kind TEXT, language TEXT, line_count INTEGER, provider TEXT, model TEXT, model_kind TEXT,
      question_count INTEGER, image_count INTEGER, question_ids TEXT, classifier_questions TEXT,
      classifier_answers TEXT, stop_reason TEXT, input_tokens INTEGER, output_tokens INTEGER,
      total_tokens INTEGER, cost_usd REAL, reported_duration_ms REAL, start_not_recorded INTEGER);
      CREATE TABLE dev_agentprof_script_children (script_id INTEGER, id INTEGER, depth INTEGER);`);
    const toolsModule = readFileSync(resolve(import.meta.dir, '../stdlib/dev/agentprof/tools.sql'), 'utf8');
    const viewsSql = toolsModule.slice(toolsModule.indexOf('CREATE PERFETTO VIEW dev_agentprof_scripts'))
      .replaceAll('CREATE PERFETTO VIEW', 'CREATE VIEW');
    db.exec(viewsSql);
    const insert = db.prepare(`INSERT INTO dev_agentprof_tool_call_details
      (id, capture_id, name, ts, dur, incomplete, kind) VALUES (?, 1, ?, ?, ?, ?, ?)`);
    db.transaction(() => {
      for (let id = 1; id <= 100; id++)
        insert.run(id, `completed-${id}`, id, id * 1_000_000, 0, 'tool-execution');
      insert.run(101, 'unfinished-tool', 101, -1, 1, 'tool-execution');
      db.exec("UPDATE dev_agentprof_tool_call_details SET output = 'exit 7', output_truncated = 1 WHERE id = 100");
      insert.run(102, 'unfinished-script', 102, -1, 1, 'script');
      insert.run(103, 'unfinished-child', 103, -1, 1, 'tool-execution');
      insert.run(104, 'completed-script', 104, 5_000_000, 0, 'script');
      db.exec('INSERT INTO dev_agentprof_script_children VALUES (102,103,1),(102,100,1)');
      db.prepare(`INSERT INTO dev_agentprof_tool_call_details
        (id, capture_id, name, ts, dur, incomplete, kind, provider, model, model_kind,
         classifier_answers, total_tokens, start_not_recorded)
        VALUES (105, 1, 'models.classify', 105, 0, 0, 'model-call', 'openai', 'gpt-6-luna',
          'classifier', '{"approved":{"type":"bool","probability":1}}', 284, 1)`).run();
      db.exec('INSERT INTO dev_agentprof_script_children VALUES (104,105,1)');
    })();
    const slow = db.query(OVERVIEW_SELECTS.slow).all() as {id: number; duration_ms: number | null; incomplete: number}[];
    expect(slow).toHaveLength(102);
    expect(slow.slice(0, 2).map(row => row.id).sort()).toEqual([101, 103]);
    expect(slow.filter(row => row.incomplete)).toHaveLength(2);
    expect(slow.find(row => row.id === 101)?.duration_ms).toBeNull();
    expect(slow.find(row => row.id === 103)?.duration_ms).toBeNull();
    expect(slow.find(row => row.id === 100)).toMatchObject({duration_ms: 100, output: 'exit 7', output_truncated: 1});
    expect(slow.find(row => row.id === 1)).toMatchObject({output: null, output_truncated: null});
    expect(slow.find(row => row.id === 1)?.duration_ms).toBe(1);
    const scripts = db.query(OVERVIEW_SELECTS.scripts).all() as {id: number; duration_ms: number | null; calls: number}[];
    expect(scripts.find(row => row.id === 102)).toMatchObject({duration_ms: null, calls: 2});
    expect(scripts.find(row => row.id === 104)?.duration_ms).toBe(5);
    const calls = db.query(OVERVIEW_SELECTS.script_calls).all() as {id: number; duration_ms: number | null; provider?: string; classifier_answers?: string}[];
    expect(calls.find(row => row.id === 103)?.duration_ms).toBeNull();
    expect(calls.find(row => row.id === 100)?.duration_ms).toBe(100);
    expect(calls.find(row => row.id === 105)).toMatchObject({duration_ms: null, provider: 'openai',
      classifier_answers: '{"approved":{"type":"bool","probability":1}}'});
  } finally {db.close();}
});

test('context detail SQL caps recent rows without losing the latest sample of an older capture', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE dev_agentprof_context_snapshots(event_id INTEGER, capture_id INTEGER, ts INTEGER, categories TEXT, event_kind TEXT, request_id TEXT);
      CREATE TABLE dev_agentprof_capture_hierarchy(capture_id INTEGER, root_capture_id INTEGER);
      CREATE TABLE dev_agentprof_capture_runs(capture_id INTEGER, start_ts INTEGER, harness TEXT, session TEXT, end_ts INTEGER, context_window_tokens INTEGER, peak_context INTEGER, context_share DOUBLE);
      CREATE TABLE dev_agentprof_context_change_details(delta_tokens INTEGER, ts INTEGER);
      CREATE TABLE dev_agentprof_context_cache(event_id INTEGER, capture_id INTEGER, root_capture_id INTEGER, ts INTEGER, request_id TEXT);
      CREATE TABLE flow(slice_out INTEGER, slice_in INTEGER);
      CREATE TABLE dev_agentprof_counter_tracks(id INTEGER, capture_id INTEGER, name TEXT);
      CREATE TABLE counter(track_id INTEGER, ts INTEGER, value INTEGER);
      INSERT INTO dev_agentprof_capture_hierarchy VALUES (1,1),(2,2);
      INSERT INTO dev_agentprof_capture_runs VALUES (1,0,'pi','old',3000,1000,40,0.04),(2,0,'pi','new',3000,1000,80,0.08);`);
    const contextModule = readFileSync(resolve(import.meta.dir, '../stdlib/dev/agentprof/context.sql'), 'utf8');
    const latestStart = contextModule.indexOf('CREATE PERFETTO VIEW dev_agentprof_context_latest');
    const compactionStart = contextModule.indexOf('-- Recorded context compaction');
    const obsStart = contextModule.indexOf('CREATE PERFETTO VIEW dev_agentprof_context_observations');
    db.exec((contextModule.slice(latestStart, compactionStart) + '\n' + contextModule.slice(obsStart))
      .replaceAll('CREATE PERFETTO VIEW', 'CREATE VIEW')
      .replaceAll('dev_agentprof_context_changes', 'dev_agentprof_context_change_details'));
    const insert = db.prepare('INSERT INTO dev_agentprof_context_snapshots VALUES (?,?,?,?,?,?)');
    db.transaction(() => {
      insert.run(1, 1, 0, '{"prompts":10}', 'assistant-message', null);
      for (let i = 1; i <= 2001; i++) insert.run(i + 1, 2, i, '{"prompts":20}', 'assistant-message', null);
    })();
    const latest = db.query(OVERVIEW_SELECTS.context_latest).all() as Array<{capture_id: number; ts: number}>;
    expect(latest.map(row => [row.capture_id, row.ts])).toEqual([[1, 0], [2, 2001]]);
    const detail = db.query(OVERVIEW_SELECTS.context_snapshots).all() as Array<{capture_id: number; ts: number}>;
    expect(detail).toHaveLength(2000);
    expect(detail[0]!.ts).toBe(2);
    expect(detail.at(-1)!.ts).toBe(2001);
    expect(detail.every(row => row.capture_id === 2)).toBe(true);
    expect(db.query(OVERVIEW_SELECTS.context_changes).all()).toEqual([]);
    expect(db.query(OVERVIEW_SELECTS.context_history).all()).toEqual([]);
    expect(db.query(OVERVIEW_SELECTS.context_cache).all()).toEqual([]);
    // Perfetto's EXTRACT_ARG is unavailable in Bun SQLite; its bounded SQL
    // is checked structurally below and by the pinned processor in CI.
  } finally {db.close();}
});

test('Turns details are lazy, cached by prompt, retryable and disposed safely', async () => {
  const requested: number[] = [];
  let finish!: (rows: string[]) => void;
  let changed = 0;
  const loader = new OverviewLoader<string>(async key => [key], () => {changed++;}, {}, {
    details: id => {requested.push(id); return id === 2 ? Promise.reject(new Error('bad turn')) : new Promise(resolve => {finish = resolve;});},
    page: async () => [],
  });
  loader.open('Turns'); await turn();
  expect(requested).toEqual([]);
  loader.openTurn(1); loader.openTurn(1); loader.openTurn(2); await turn();
  expect(requested).toEqual([1, 2]);
  expect(loader.turnDetails.get(2)?.error).toContain('bad turn');
  loader.retryTurn(2); await turn();
  expect(requested).toEqual([1, 2, 2]);
  const before = changed;
  loader.dispose(); finish(['late']); await turn();
  expect(loader.turnDetails.size).toBe(0);
  expect(changed).toBe(before);
});

test('turn setup is trace-scoped and reused after Overview remount', async () => {
  let starts = 0;
  const setup = createTurnSetup(async () => {starts++; return 'ready';});
  const first = setup();
  expect(setup()).toBe(first);
  await first;
  // A new Overview uses the same page callback for this trace.
  expect(await setup()).toBe('ready');
  expect(starts).toBe(1);
});

test('failed setup can retry once and remains reusable across Overview remounts', async () => {
  let starts = 0;
  const setup = createTurnSetup(async () => {
    if (++starts === 1) throw new Error('setup failed once');
    return 'ready';
  });
  const requested: OverviewSection[] = [];
  const query = async (key: OverviewSection) => {
    requested.push(key);
    if (key === 'turns' || key === 'turn_unassigned') await setup();
    return [key];
  };
  const loader = new OverviewLoader(query, () => {});
  loader.open('Turns'); await turn();
  expect(starts).toBe(1);
  expect(loader.data.turns?.error).toContain('setup failed once');
  expect(loader.data.turn_unassigned?.error).toContain('setup failed once');
  loader.retryTurns(); loader.retryTurns(); await turn();
  expect(starts).toBe(2);
  expect(loader.data.turns?.rows).toEqual(['turns']);
  expect(loader.data.turn_unassigned?.rows).toEqual(['turn_unassigned']);
  expect(requested).not.toContain('models');
  expect(requested.filter(key => key === 'responses')).toHaveLength(1);
  loader.dispose();
  const remounted = new OverviewLoader(query, () => {});
  remounted.open('Turns'); await turn();
  expect(starts).toBe(2);
  expect(remounted.data.turns?.rows).toEqual(['turns']);
});

test('retrying Turns ignores stale section, detail and pagination results', async () => {
  let finishSection!: (rows: string[]) => void;
  let finishDetails!: (rows: string[]) => void;
  let finishPage!: (rows: string[]) => void;
  let unassignedStarts = 0;
  const loader = new OverviewLoader<string>(key => {
    if (key === 'turn_unassigned' && ++unassignedStarts === 1) {
      return new Promise(resolve => {finishSection = resolve;});
    }
    return Promise.resolve([`fresh-${key}`]);
  }, () => {}, {turns: {rows: ['original']}}, {
    details: () => new Promise(resolve => {finishDetails = resolve;}),
    page: () => new Promise(resolve => {finishPage = resolve;}),
  });
  loader.open('Turns'); loader.openTurn(1); loader.moreTurns(); await turn();
  loader.data.turns = {error: 'retryable'};
  loader.retryTurns(); await turn();
  expect(loader.data.turns?.rows).toEqual(['fresh-turns']);
  expect(loader.data.turn_unassigned?.rows).toEqual(['fresh-turn_unassigned']);
  finishSection(['stale-section']); finishDetails(['stale-detail']); finishPage(['stale-page']);
  await turn();
  expect(loader.data.turns?.rows).toEqual(['fresh-turns']);
  expect(loader.data.turn_unassigned?.rows).toEqual(['fresh-turn_unassigned']);
  expect(loader.turnDetails.size).toBe(0);
  expect(loader.loadingMoreTurns).toBe(false);
  loader.dispose(); loader.retryTurns();
});

test('Turns pagination preserves loaded rows and avoids duplicate in-flight requests', async () => {
  const offsets: number[] = [];
  let finish!: (rows: string[]) => void;
  const loader = new OverviewLoader<string>(async () => [], () => {}, {turns: {rows: ['first', 'second']}}, {
    details: async () => [],
    page: offset => {offsets.push(offset); return new Promise(resolve => {finish = resolve;});},
  });
  loader.moreTurns(); loader.moreTurns(); await turn();
  expect(offsets).toEqual([2]); expect(loader.loadingMoreTurns).toBe(true);
  finish(['third']); await turn();
  expect(loader.data.turns?.rows).toEqual(['first', 'second', 'third']);
  expect(loader.loadingMoreTurns).toBe(false);
});

test('context detail queries are bounded while Summary keeps latest per capture', () => {
  const contextModule = readFileSync(resolve(import.meta.dir, '../stdlib/dev/agentprof/context.sql'), 'utf8');
  expect(contextModule).toContain('PARTITION BY capture_id');
  expect(OVERVIEW_QUERIES.context_latest).toContain('dev_agentprof_context_latest');
  expect(OVERVIEW_QUERIES.context_snapshots).toContain('LIMIT 2000');
  expect(OVERVIEW_QUERIES.context_history).toContain('LIMIT 2000');
  expect(OVERVIEW_QUERIES.context_changes).toContain('LIMIT 500');
  expect(OVERVIEW_QUERIES.context_compactions).toContain('LIMIT 500');
});

test('overviewQueryFor scopes every section to one profile including negative legacy capture IDs', () => {
  for (const section of Object.keys(OVERVIEW_QUERIES) as OverviewSection[]) {
    expect(overviewQueryFor(section)).toBe(OVERVIEW_QUERIES[section]);
    const scoped = overviewQueryFor(section, 34);
    expect(scoped).toContain('INCLUDE PERFETTO MODULE dev.agentprof.sessions;');
    expect(scoped).toContain('34');
    // Legacy traces synthesize negative capture IDs (-1 - upid).
    const legacyScoped = overviewQueryFor(section, -5);
    expect(legacyScoped).toContain('-5');
  }
  expect(overviewQueryFor('concurrency', 34)).toContain('dev_agentprof_profile_tool_concurrency_bins');
  expect(turnsPageQuery(200, 34)).toContain('root_capture_id = 34');
  expect(() => overviewQueryFor('summary', Number.NaN)).toThrow();
});

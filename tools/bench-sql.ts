// SPDX-License-Identifier: Apache-2.0
// Times every AgentProf and PyTorch SQL module, and every table, view and function
// in it, on made-up traces of two sizes. Fails when something has no data to work
// on, takes too long, slows down faster than the trace grows, or is slower than
// before. Run: bun tools/bench-sql.ts --help
import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {agentTrace, trainingTrace} from './bench-sql-traces.ts';
import {packTar} from './tar.ts';

const ROOT = resolve(import.meta.dir, '..');
const SMALL = 1;
const LARGE = 4;
const TRACES = {agent: agentTrace, training: trainingTrace};

/** Nothing may take longer than this on the large trace. */
const LIMIT_MS = 5_000;
/** Items that may take longer, with the reason. */
const LIMITS: Readonly<Record<string, number>> = {};
/** With 4 times the data, linear work takes 4 times as long and quadratic work 16 times. */
const MAX_GROWTH = 12;
/** Growth is not checked below this time on the large trace: it is mostly noise. */
const MIN_GROWTH_MS = 50;
/** How much slower than the base an item may be. Both must be exceeded. */
const MAX_SLOWDOWN = 1.5;
const MIN_SLOWDOWN_MS = 50;

/** What to read from each function. The function's own columns must be named `f`. */
const FUNCTIONS: Readonly<Record<string, string>> = {
  dev_agentprof_turn_system_activity: 'dev_agentprof_turn_system_activity(NULL, 1000) AS f',
  dev_agentprof_turn_waterfall: `(SELECT prompt_id FROM dev_agentprof_turns ORDER BY events DESC, prompt_id LIMIT 1) AS t,
    dev_agentprof_turn_waterfall(t.prompt_id, 1000) AS f`,
  org_pytorch_is_collective_kernel: '(SELECT org_pytorch_is_collective_kernel(name) AS value FROM org_pytorch_kernel_instances) AS f',
  org_pytorch_kernel_instance_metrics: `(SELECT sample_id FROM org_pytorch_kernels ORDER BY total DESC LIMIT 1) AS k,
    org_pytorch_kernel_instance_metrics(k.sample_id) AS f`,
  org_pytorch_recording_waterfall: `(SELECT span_id FROM org_pytorch_spans ORDER BY dur DESC LIMIT 1) AS s,
    org_pytorch_recording_waterfall(s.span_id) AS f`,
  org_pytorch_sample_waterfall: `(SELECT * FROM org_pytorch_functions ORDER BY total DESC, name LIMIT 1) AS s,
    org_pytorch_sample_waterfall(0, s.sample_id, 1, s.sample_ts, s.sample_duration) AS f`,
};

interface Item {
  readonly name: string;
  readonly from: string;
  readonly columns: readonly string[];
  /** Arguments and result of a function. */
  readonly signature?: string;
}
interface Module {
  readonly name: string;
  readonly includes: readonly string[];
  readonly items: readonly Item[];
}
/** Milliseconds and rows of each item, by its name. A module's own name is its INCLUDE. */
type Result = Map<string, {ms: number; rows?: number}>;

const binary = process.env.PERFETTO_TRACE_PROCESSOR ?? resolve(ROOT, 'third_party/src/perfetto/tools/trace_processor');

function query(stdlib: string, trace: string, sql: string): string {
  // The base has nothing to run for a module that is new.
  if (sql === '') return '';
  const result = spawnSync(binary, ['query', '--no-agent', '--quiet', '--add-sql-package', `${stdlib}/dev@dev`,
    '--add-sql-package', `${stdlib}/org@org`, '-f', '-', trace], {input: sql, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600_000});
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`Trace processor failed on ${trace}:\n${result.stderr.slice(-2_000)}`);
  return result.stdout;
}

/**
 * Modules whose name contains `filter` and all they include, each after the ones it includes. A function that FUNCTIONS doesn't
 * list is an error, unless `skipUnknown` is set.
 */
export function readModules(stdlib: string, trace: string, filter = '', skipUnknown = false): Module[] {
  const files = readdirSync(stdlib, {recursive: true, encoding: 'utf8'}).filter((file) => file.endsWith('.sql')).sort();
  const modules = new Map(files.map((file) => {
    const sql = readFileSync(join(stdlib, file), 'utf8').replace(/--.*$/gm, '');
    const items: Item[] = [];
    // Tables that the module drops again are part of its INCLUDE.
    const dropped = new Set([...sql.matchAll(/^DROP TABLE (?:IF EXISTS )?(\w+)/gm)].map((match) => match[1]!));
    for (const [, name] of sql.matchAll(/^CREATE (?:OR REPLACE )?(?:PERFETTO )?(?:TABLE|VIEW) (\w+)/gm)) {
      if (!dropped.has(name!)) items.push({name: name!, from: `${name} AS f`, columns: []});
    }
    for (const [signature, name, result] of sql.matchAll(/^CREATE (?:OR REPLACE )?PERFETTO FUNCTION (\w+)\s*\([^)]*\)\s*RETURNS ([\s\S]*?)\sAS\s/gm)) {
      const from = FUNCTIONS[name!];
      if (from === undefined && skipUnknown) continue;
      if (from === undefined) throw new Error(`Add ${name} to FUNCTIONS in tools/bench-sql.ts, so that it is benchmarked too.`);
      // A function that returns one value has no columns. FUNCTIONS calls it `value`.
      const columns = result!.startsWith('TABLE') ? [...result!.matchAll(/(\w+)\s+[A-Z]+\w*/g)].map((match) => match[1]!)
        .filter((column) => column !== 'TABLE') : ['value'];
      items.push({name: name!, from, signature, columns});
    }
    const name = file.slice(0, -'.sql'.length).replaceAll('/', '.');
    return [name, {name, items, includes: [...sql.matchAll(/^INCLUDE PERFETTO MODULE ([\w.]+)/gm)].map((match) => match[1]!)}];
  }));
  const ordered = new Set<Module>();
  const visit = (name: string) => {
    const module = modules.get(name);
    if (module === undefined || ordered.has(module)) return;
    module.includes.forEach(visit);
    ordered.add(module);
  };
  [...modules.keys()].filter((name) => name.includes(filter)).forEach(visit);

  const tables = [...ordered].flatMap(({items}) => items).filter(({signature}) => signature === undefined);
  const sql = [...ordered].map(({name}) => `INCLUDE PERFETTO MODULE ${name};\n`).join('')
    + tables.map(({name}) => `SELECT '${name}' AS item, name FROM pragma_table_info('${name}');\n`).join('');
  const columns = new Map<string, string[]>();
  for (const [, item, column] of query(stdlib, trace, sql).matchAll(/^"(\w+)","(\w+)"$/gm)) {
    // Each result starts with a header line: "item","name".
    if (item !== 'item') columns.set(item!, [...columns.get(item!) ?? [], column!]);
  }
  return [...ordered].map((module) => ({...module, items: module.items.map((item) =>
    ({...item, columns: item.signature === undefined ? columns.get(item.name) ?? [] : item.columns}))}));
}

/** Loads the trace once, then times each INCLUDE and each query in it. */
function measure(stdlib: string, trace: string, modules: readonly Module[], filter: string): Result {
  // Perfetto keeps the times of recent statements. The latest is this one, the one before it is timed.
  const time = `SELECT 'ns' AS item, ended - started AS value FROM sqlstats ORDER BY started DESC LIMIT 1 OFFSET 1;\n`;
  const names: string[] = [];
  let sql = '';
  for (const module of modules) {
    names.push(module.name);
    sql += `INCLUDE PERFETTO MODULE ${module.name};\n${time}`;
    if (!module.name.includes(filter)) continue;
    for (const {name, from, columns} of module.items) {
      names.push(name);
      // Counting every column makes SQLite compute all of them. Otherwise it skips unused ones.
      sql += `SELECT 'rows' AS item, count(*) AS value, ${columns.map((column) => `count(f."${column}")`).join(' + ')} AS filled FROM ${from};\n${time}`;
    }
  }
  const result: Result = new Map();
  let next = 0;
  let rows: number | undefined;
  for (const [, item, value] of query(stdlib, trace, sql).matchAll(/^"(rows|ns)",(\d+)/gm)) {
    if (item === 'rows') {
      rows = Number(value);
    } else {
      result.set(names[next++]!, {ms: Number(value) / 1e6, rows});
      rows = undefined;
    }
  }
  if (next !== names.length) throw new Error(`Expected ${names.length} timings on ${trace}, but got ${next}`);
  return result;
}

/** How one item did on one of the traces. */
export interface Timing {
  readonly trace: string;
  readonly small: number;
  readonly large: number;
  /** Undefined for the INCLUDE of a module. */
  readonly rows?: number;
  /** On the large trace, with the SQL of the base. Undefined if it is new there. */
  readonly base?: number;
}

const ms = (value: number) => value.toFixed(value < 10 ? 1 : 0);
const growth = ({small, large}: Timing) => large / Math.max(small, 0.001);

/** Everything wrong with an item, given its timings on all traces. */
export function findProblems(item: string, timings: readonly Timing[], limit = LIMITS[item] ?? LIMIT_MS): string[] {
  const problems = [];
  if (timings.every(({rows}) => rows === 0)) {
    problems.push(`${item} has no rows in any trace. Add the data it reads to tools/bench-sql-traces.ts.`);
  }
  for (const timing of timings) {
    const {trace, small, large, base} = timing;
    if (large > limit) problems.push(`${item} takes ${ms(large)} ms on the large ${trace} trace. The limit is ${limit} ms.`);
    if (large >= MIN_GROWTH_MS && growth(timing) > MAX_GROWTH) {
      problems.push(`${item} takes ${growth(timing).toFixed(1)} times as long with ${LARGE / SMALL} times the data (${ms(small)} to ${ms(large)} ms, ${trace} trace).`);
    }
    if (base !== undefined && large > base * MAX_SLOWDOWN && large - base > MIN_SLOWDOWN_MS) {
      problems.push(`${item} got slower: ${ms(base)} to ${ms(large)} ms on the large ${trace} trace.`);
    }
  }
  return problems;
}

function keepFastest(all: Map<string, Result>, key: string, result: Result): void {
  const old = all.get(key);
  all.set(key, old === undefined ? result : new Map([...result].map(([name, value]) => {
    const before = old.get(name);
    return [name, before !== undefined && before.ms < value.ms ? before : value];
  })));
}

/** Runs everything and prints a report. Returns whether all is well. */
function main(): boolean {
  const {values: options} = parseArgs({options: {
    base: {type: 'string'}, filter: {type: 'string', default: ''}, runs: {type: 'string', default: '3'}, help: {type: 'boolean'},
  }});
  if (options.help) {
    console.log(`Usage: bun tools/bench-sql.ts [--base REF] [--filter TEXT] [--runs N]
    --base REF     Also compare with the SQL modules of this commit
    --filter TEXT  Only time modules whose name contains TEXT
    --runs N       Times to repeat everything; the fastest run counts (default 3)
  Set PERFETTO_TRACE_PROCESSOR to the trace processor to use.`);
    return true;
  }
  const runs = Number(options.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number above 0');

  const temporary = mkdtempSync(join(tmpdir(), 'agentprof-bench-sql-'));
  try {
    const traces = Object.entries(TRACES).flatMap(([name, make]) => [SMALL, LARGE].map((scale) => {
      const path = join(temporary, `${name}-${scale}.tar`);
      writeFileSync(path, packTar([{name: `${name}.pftrace`, bytes: make(scale)}]));
      return {name, scale, path};
    }));
    const first = traces[0]!.path;
    const head = {stdlib: join(ROOT, 'stdlib'), results: new Map<string, Result>()};
    const modules = readModules(head.stdlib, first, options.filter);
    const sides = [{...head, modules}];
    if (options.base !== undefined) {
      const directory = join(temporary, 'base');
      mkdirSync(directory);
      execFileSync('tar', ['-x', '-C', directory],
        {input: execFileSync('git', ['archive', options.base, 'stdlib'], {cwd: ROOT, maxBuffer: 1 << 28})});
      const stdlib = join(directory, 'stdlib');
      const current = new Map(modules.flatMap(({items}) => items).map((item) => [item.name, item]));
      // Only what both have can be compared. Calls of a changed function may not fit the old one.
      const base = readModules(stdlib, first, options.filter, true).map((module) => ({...module, items: module.items.filter(({name, signature}) =>
        current.has(name) && current.get(name)!.signature === signature)}));
      sides.unshift({stdlib, results: new Map(), modules: base});
    }
    for (let run = 0; run < runs; run++) {
      for (const {name, scale, path} of traces) {
        // Taking turns makes a busy machine slow both down.
        for (const side of sides) keepFastest(side.results, `${name} ${scale}`, measure(side.stdlib, path, side.modules, options.filter));
      }
    }

    const base = sides.length > 1 ? sides[0]!.results : undefined;
    /** Timings on each trace, the slowest first. */
    const timings = (item: string): Timing[] => Object.keys(TRACES).map((trace) => {
      const {ms: large, rows} = head.results.get(`${trace} ${LARGE}`)!.get(item)!;
      return {trace, rows, large, small: head.results.get(`${trace} ${SMALL}`)!.get(item)!.ms,
        base: base?.get(`${trace} ${LARGE}`)?.get(item)?.ms};
    }).sort((a, b) => b.large - a.large);

    const baseColumn = base === undefined ? [] : ['Base'];
    const table = [['Module', 'Load', 'Growth', ...baseColumn, 'Slowest query', 'Time', 'Growth', ...baseColumn]];
    table.push(table[0]!.map((title) => title === 'Module' || title === 'Slowest query' ? '---' : '--:'));
    const cells = (timing: Timing) => [`${ms(timing.large)} ms`, timing.large < 10 ? '' : `${growth(timing).toFixed(1)}×`,
      ...baseColumn.map(() => timing.base === undefined ? 'new' : `${ms(timing.base)} ms`)];
    const problems = [];
    let checked = 0;
    for (const {name, items} of modules.filter(({name}) => name.includes(options.filter))) {
      const load = timings(name);
      const queries = items.map((item) => ({name: item.name, timings: timings(item.name)}));
      problems.push(...findProblems(name, load), ...queries.flatMap((query) => findProblems(query.name, query.timings)));
      checked += 1 + queries.length;
      const slowest = queries.sort((a, b) => b.timings[0]!.large - a.timings[0]!.large)[0];
      table.push([name, ...cells(load[0]!), ...(slowest === undefined ? [] : [slowest.name, ...cells(slowest.timings[0]!)])]);
    }
    if (checked === 0) throw new Error(`No module name contains "${options.filter}"`);
    const report = [`Times on the large traces, which have ${LARGE / SMALL} times the data of the small ones. Fastest of ${runs}.`, '',
      ...table.map((row) => `| ${row.join(' | ')} |`), '',
      ...(problems.length === 0 ? [`All ${checked} benchmarks passed.`] : [`Problems found in ${checked} benchmarks:`, '',
        ...problems.map((problem) => `- ${problem}`)]), ''].join('\n');
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## SQL benchmarks\n\n${report}`);
    return problems.length === 0;
  } finally {
    rmSync(temporary, {recursive: true, force: true});
  }
}

if (import.meta.main && !main()) process.exitCode = 1;

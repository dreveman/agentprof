// SPDX-License-Identifier: Apache-2.0
// Makes reports from the retained examples and synthetic fixtures with the
// built tool, and opens them in a browser without a server or network.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {decode} from '../third_party/overlays/perfetto/ui/src/agentprof_report/codec.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECKOUT = path.join(ROOT, 'third_party/src/perfetto');
const TOOL = path.join(ROOT, 'artifacts/report/agentprof-report.mjs');
const TRACE_PROCESSOR = process.env.PERFETTO_TRACE_PROCESSOR ?? path.join(CHECKOUT, 'tools/trace_processor');
const {chromium} = createRequire(path.join(CHECKOUT, 'ui/package.json'))('@playwright/test');
const work = mkdtempSync(path.join(tmpdir(), 'agentprof-report-check-'));
// The page of the example links to these.
cpSync(path.join(ROOT, 'examples/glimmer/states'), path.join(work, 'states'), {recursive: true});

// Runs the queries of an agent report again, and compares what they return with
// its tables. Only columns that a query returns can be compared.
function checkQueries(markdown, trace) {
  const sql = /^```sql\n([\s\S]*?)\n```$/m.exec(markdown)[1];
  const queries = sql.split(/^-- (q\d+)\n/m).slice(1);
  const names = queries.filter((_, i) => i % 2 === 0);
  const table = (name, i) => `<ap-table title="${name}">${queries[i * 2 + 1]}</ap-table>`;
  const page = without => '<h1>Queries</h1>\n<!-- one line each -->' +
    names.map((name, i) => without.has(name) ? '' : table(name, i)).join('\n');
  // A table without rows is an error in a report, but not in a query.
  const {stderr} = run(page(new Set()), trace);
  const lines = page(new Set()).split('\n');
  const empty = new Set([...stderr.matchAll(/^Line (\d+): <ap-table> The query returned no rows/gm)]
    .map(([, line]) => /<ap-table title="(q\d+)"/.exec(lines[line - 1])[1]));
  const {html} = make(page(empty), trace);
  const data = decode(/<script type="application\/json" id="report-data">(.*?)<\/script>/s.exec(html)[1]);
  const result = new Map([...empty].map(name => [name, {columns: [], rows: []}]));
  for (const {data: card} of Object.values(data.items)) result.set(card.title, card.result);
  assert.equal(result.size, names.length);
  const same = (shown, found) => {
    if (found === null || found === undefined) return shown === '—';
    const text = shown.replaceAll('\\', '');
    const expected = String(found).replace(/\s+/g, ' ').replaceAll('\\', '');
    if (text.endsWith('…')) return expected.startsWith(text.slice(0, -1));
    const [a, b] = [Number(text), Number(found)];
    return text === expected || (!Number.isNaN(a) && Math.abs(a - b) <= Math.max(Math.abs(b) * 0.006, 1e-9));
  };
  // Left out of the report, or in quotes.
  const recordedColumns = new Set(['prompt_text', 'response_text', 'intent', 'arguments', 'output']);
  let compared = 0;
  const section = /^(.+) \[(q[^\]]+)\] \((?!0 rows)(?:.* of )?(at least )?(\d+) rows?\)(?:; in all rows (.*?))?(?:; no values for .*)?\n\n(.+(?:\n.+)*)/gm;
  for (const [, title, references, atLeast, total, repeated, body] of markdown.matchAll(section)) {
    // Queries of the page itself: their values are formatted. These are calculated.
    if (!/^(dev_|Profile|Accelerators|CUDA|Kernels|Functions|Operators|Tensor memory|Allocations|Steps|Ranks|Workload|Time in)/.test(title)) continue;
    const pairs = text => text === undefined ? [] : text.split(' · ').map(pair => [pair.slice(0, pair.indexOf(':')), pair.slice(pair.indexOf(':') + 2)]);
    const lines = body.split('\n');
    const row = line => line.slice(2, -2).split(/(?<!\\) \| /);
    const rows = lines[0].startsWith('| ') ? lines.slice(2).map(line => row(line).map((cell, i) => [row(lines[0])[i], cell])) : [pairs(lines[0])];
    const sources = references.split(', ').map(name => result.get(name));
    if (sources.length === 1 && title !== 'Steps') {
      assert.ok(atLeast ? sources[0].rows.length >= Number(total) : sources[0].rows.length === Number(total), `${title}: ${total} rows`);
    }
    for (const shown of rows) {
      const all = [...shown, ...pairs(repeated)];
      for (const {columns, rows: found} of sources) {
        const common = all.filter(([name]) => columns.includes(name) && !recordedColumns.has(name));
        if (common.length === 0) continue;
        const matches = found.some(line => common.every(([name, value]) => same(value, line[name])));
        // Several queries can each have some of the rows.
        if (matches) compared++;
        else assert.ok(sources.length > 1 && title.startsWith('dev_'), `${title} ${JSON.stringify(common)} in ${trace}`);
      }
    }
  }
  return compared;
}

function run(page, trace, {out = 'report.html', args = [], launcher = TRACE_PROCESSOR} = {}) {
  const input = path.join(work, 'page.html');
  writeFileSync(input, page);
  const output = path.join(work, out);
  const agent = path.join(work, 'report.md');
  for (const file of [output, agent]) rmSync(file, {force: true});
  const {status, stdout, stderr} = spawnSync(process.execPath,
    [TOOL, '--stdlib', path.join(ROOT, 'stdlib'), '--trace-processor', launcher, '--trace', path.join(ROOT, trace), '--out', output, '--out', agent, ...args, input],
    // Coding agents set this. It must not change what a report contains.
    {encoding: 'utf8', timeout: 300_000, env: {...process.env, AI_AGENT: '1'}});
  let html;
  let markdown;
  try {
    html = readFileSync(output, 'utf8');
    markdown = readFileSync(agent, 'utf8');
  } catch { /* Not written. */ }
  return {status, stdout, stderr, html, markdown, url: pathToFileURL(output).href};
}

function make(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

const GLIMMER = 'examples/glimmer/glimmer-all-traces.tar';
const SYSTEM = 'artifacts/examples/agentprof-claude-example.pftrace';
const SCRIPTS = 'artifacts/examples/agentprof-codemode-example.pftrace';
const COMPARISON = 'artifacts/examples/agentprof-comparison-example.pftrace';
const PYTORCH = 'artifacts/examples/pytorch-synthetic.pftrace';
const FOUR_RANKS = 'artifacts/examples/four-ranks.pftrace';
const MANY_TURNS = 'artifacts/examples/many-turns.pftrace';
const SYNTHETIC = 'artifacts/examples/synthetic.pftrace';
const PRICED = 'artifacts/examples/priced.pftrace';

const browser = await chromium.launch();
try {
  const open = async ({url}, options = {}) => {
    const page = await browser.newPage({viewport: {width: 1280, height: 1000}, ...options});
    // Keep what links send to the UI, without opening it.
    await page.addInitScript(() => {
      window.sent = [];
      window.open = address => ({closed: false, focus() {}, postMessage: ({agentprof}, origin) => window.sent.push({...agentprof, address, origin})});
    });
    page.problems = [];
    page.on('pageerror', error => page.problems.push(error.message));
    page.on('console', message => message.type() === 'error' && page.problems.push(message.text()));
    page.on('request', request => /^(file|data|blob):/.test(request.url()) || page.problems.push(`Request: ${request.url()}`));
    await page.goto(url);
    await page.locator('html[data-report=ready]').waitFor();
    return page;
  };
  const expandAll = page => page.evaluate(async () => {
    const seen = new Set();
    for (let round = 0; round < 6; round++) {
      const buttons = [...document.querySelectorAll('button[aria-expanded=false]:not([aria-haspopup])')].filter(button => !seen.has(button)).slice(0, 40);
      if (buttons.length === 0) return;
      for (const button of buttons) {seen.add(button); button.click();}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  });

  // The committed example: its numbers, and the drill-downs it offers.
  const example = readFileSync(path.join(ROOT, 'examples/glimmer/report.html'), 'utf8');
  const withContent = make(example, GLIMMER, {args: ['--include-content']});
  for (const value of ['58.8 s', '0.2 s', '35.5 tokens/s', '28 ms', '28 ms', '74%']) {
    assert.ok(withContent.stdout.includes(`<ap-value> = ${value}`), `${value} in ${withContent.stdout}`);
  }
  let page = await open(withContent);
  assert.deepEqual(await page.locator('.report-value').allTextContents(),
    ['58.8 s', '0.2 s', '35.5 tokens/s', '28 ms', '28 ms', '74%']);
  const turn = page.locator('.ap-turn');
  await turn.getByText('Do not change the tests').waitFor();
  await turn.getByRole('button', {name: /^Model response, SGLang/}).first().click();
  await turn.getByText('DECODE #5498', {exact: true}).click();
  await turn.getByText('Dense FFN', {exact: true}).first().waitFor();
  await page.locator('.ap-custom-table th', {hasText: 'Speed'}).first().click();
  await page.locator('.ap-custom-table tbody tr:first-child', {hasText: '36.0 tok/s'}).waitFor();
  await page.getByText('nvjet_sm90_tst_192x8_64x8_2x1_v_bz_TNT').first().click();
  await page.getByText('Launch instances', {exact: true}).click();
  await page.getByText('10 of 104 launches').waitFor();
  assert.equal(await page.getByRole('button', {name: /in timeline|^Explore|^Refresh/}).count(), 0,
    'A report offers nothing that needs the open trace');
  // The printed text has the numbers that the page shows.
  for (const [text, shown] of [
    ['| Dense FFN | 26.36 | 68.54 | 41.24 | 73.71 |', '41.240 ms'],
    ['| 4694 | assistant-message | response | 20915167744 | 134.9 | 740 |', '740 output tokens'],
    ['| 4694 | 5498 | 3644 | DECODE |', 'DECODE #5498'],
    ['| nvjet_sm90_tst_192x8_64x8_2x1_v_bz_TNT | 104 | 26.71 |', '26.71ms'],
  ]) {
    assert.ok(withContent.stdout.includes(text), text);
    assert.ok((await page.locator('main').textContent()).includes(shown), shown);
  }
  // Links tell the UI what to show.
  const sent = async () => {
    await page.waitForFunction(() => window.sent.length > 0);
    const [message] = await page.evaluate(() => window.sent.splice(0));
    return message;
  };
  const RECORDING = {id: 'e4bc1d2f646db311908134ae003503b176e32769', file: 'glimmer-all-traces.tar'};
  await turn.getByRole('button', {name: /^Open model response in Agent Profiler/}).first().click();
  const {address, origin, ...message} = await sent();
  assert.deepEqual([address, origin], ['https://ui.agentprof.dev', 'https://ui.agentprof.dev']);
  assert.deepEqual({...message, id: ''}, {type: 'show', version: 1, id: '', recording: RECORDING,
    event: {id: 9, ts: '225662168991254'}});
  await page.getByRole('button', {name: 'See the slowest response'}).click();
  await page.waitForFunction(() => window.sent.some(({state}) => state));
  const {state} = (await page.evaluate(() => window.sent)).find(({state}) => state);
  assert.deepEqual(JSON.parse(state), JSON.parse(readFileSync(path.join(ROOT, 'examples/glimmer/states/slowest-response.json'), 'utf8')));
  assert.equal(await page.locator('.report-message').count(), 0);
  // If the browser blocks the tab, the event's ID is copied.
  await page.reload();
  await page.evaluate(() => {window.open = () => null;});
  await turn.getByRole('button', {name: /^Open model response in Agent Profiler/}).first().click();
  await page.getByText(/browser blocked the tab with Agent Profiler\. (Copied e|E)vent ID: slice 9/).waitFor();
  assert.deepEqual(page.problems, []);
  await page.close();

  // Recorded text is left out unless asked for.
  const recordedText = /Do not change the tests|inspecting the implementation|insertion-order|test_lru/;
  assert.match(withContent.html, recordedText);
  const standard = make(example, GLIMMER);
  assert.doesNotMatch(standard.html, recordedText);
  assert.match(standard.html, /prompts, replies, arguments and outputs were left out/);
  assert.deepEqual(standard.stdout.match(/ = .*/g), withContent.stdout.match(/ = .*/g));

  // The report for agents: short, with the same numbers, and queries that return them.
  assert.doesNotMatch(standard.markdown, recordedText);
  assert.match(withContent.markdown, recordedText);
  for (const text of ['Model responses took 58.8 s [q1] and tools took 0.2 s [q2].', '**Answer:** Generating text', '## What this does not show',
    '| Response 1 | 157 | 4.4s | 35.7 tok/s |', 'See the slowest response (event 4694)']) assert.ok(standard.markdown.includes(text), text);
  assert.ok(standard.markdown.length < 13_000, `${standard.markdown.length} characters`);
  const compared = checkQueries(standard.markdown, GLIMMER);
  assert.ok(compared > 40, `${compared} rows compared`);
  // It is also in the HTML, before anything else that is long.
  assert.ok(standard.html.indexOf(standard.markdown.trimEnd()) < 1000);
  const [seconds] = standard.html.match(/<span data-ap="e1">[^<]*/);
  assert.equal(seconds, '<span data-ap="e1">58.8 s', 'Numbers show without scripts');

  // Every element, on recordings that have data for it.
  const list = spawnSync(process.execPath, [TOOL, '--elements'], {encoding: 'utf8'}).stdout;
  const names = [...list.matchAll(/^<ap-([\w-]+)>/gm)].map(match => match[1]);
  assert.ok(names.length > 25);
  const docs = readFileSync(path.join(ROOT, 'docs/evidence-reports.md'), 'utf8');
  assert.deepEqual(names.filter(name => !docs.includes(`\`<ap-${name}>\``)), [], 'docs/evidence-reports.md lists every element');
  const icons = new Set(readFileSync(path.join(ROOT, 'third_party/overlays/perfetto/ui/src/agentprof_report/icons.txt'), 'utf8').split(/\s+/));
  // Two names draw another icon of the font.
  icons.add('bookmark_border').add('help_outline');
  const ownSql = new Set(['value', 'table', 'bars', 'metrics', 'compare']);
  const drawn = new Set(ownSql);
  let checked = 0;
  let linksChecked = 0;
  const options = {turns: ' open steps', kernels: ' calls', functions: ' calls', operators: ' calls'};
  for (const trace of [GLIMMER, SYSTEM, COMPARISON, SCRIPTS, PYTORCH, FOUR_RANKS, PRICED]) {
    const pageOf = chosen => '<h1>All</h1>\n' + chosen.map(name => `<ap-${name}${options[name] ?? ''}></ap-${name}>`).join('\n');
    let chosen = names.filter(name => !ownSql.has(name));
    let result = run(pageOf(chosen), trace);
    assert.equal(result.html, undefined, 'Nothing is written when an element has no data');
    const lines = result.stderr.trim().split('\n');
    const without = lines.map(line => /^Line \d+: <ap-([\w-]+)> (This|No recorded)/.exec(line)?.[1]);
    assert.ok(without.every(Boolean), `Only missing data may fail in ${trace}: ${result.stderr}`);
    chosen = chosen.filter(name => !without.includes(name));
    result = make(pageOf(chosen), trace);
    // Whoever writes the report sees the evidence of every element.
    const printed = result.stdout.split(/^(?=Line \d+: |Wrote )/m).filter(text => text.startsWith('Line'));
    assert.deepEqual(printed.map(text => /<ap-([\w-]+)>(?: = \S|\n {2}\S)/.exec(text)?.[1]), chosen, trace);
    assert.doesNotMatch(result.stdout, /undefined|NaN|\[object/, trace);
    // Before the queries, which make other reports in the same place.
    page = await open(result);
    checked += checkQueries(result.markdown, trace);
    await expandAll(page);
    const state = await page.evaluate(() => ({
      empty: [...document.querySelectorAll('[data-ap]')].filter(root => !root.textContent.trim()).length,
      icons: [...new Set([...document.querySelectorAll('.pf-icon')].map(icon => icon.textContent))],
      wideIcons: [...document.querySelectorAll('.pf-icon')].filter(icon => icon.offsetWidth > 40).map(icon => icon.textContent),
      waiting: [...document.querySelectorAll('.ap-page *')].filter(node => !node.children.length &&
        /^(Reading|Loading)|Could not|Retry/.test(node.textContent)).map(node => node.textContent),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    assert.deepEqual({...state, icons: state.icons.filter(icon => !icons.has(icon))},
      {empty: 0, icons: [], wideIcons: [], waiting: [], overflow: 0}, trace);
    await page.setViewportSize({width: 390, height: 900});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${trace} on a phone`);
    // Every link to an event finds it in the report.
    const links = await page.evaluate(() => {
      const links = [...document.querySelectorAll('button, tr[title]')].filter(link =>
        /in Agent Profiler/.test(link.title + link.getAttribute('aria-label') + link.textContent));
      for (const link of links) link.click();
      const messages = [...document.querySelectorAll('.report-message')].map(message => message.textContent);
      return {count: links.length, messages};
    });
    await page.waitForTimeout(400);
    const targets = await page.evaluate(() => window.sent.map(({event, range, recording}) => event?.ts ?? range?.end ?? recording.id));
    assert.deepEqual(links.messages, [], trace);
    assert.ok(new Set(targets).size > 5 && targets.length >= links.count - 1, `${links.count} links in ${trace}, ${targets.length} messages`);
    linksChecked += links.count;
    assert.deepEqual(page.problems, [], trace);
    await page.close();
    for (const name of chosen) drawn.add(name);
  }
  assert.deepEqual(names.filter(name => !drawn.has(name)), []);
  assert.ok(checked > 300, `${checked} rows compared`);
  assert.ok(linksChecked > 300, `${linksChecked} links`);
  // Some of the turns, one turn, and two profiles.
  for (const [trace, elements] of [
    [MANY_TURNS, '<ap-turns limit="3"></ap-turns>\n<ap-tool-calls></ap-tool-calls>'],
    [MANY_TURNS, '<ap-turns turn="7"></ap-turns>'],
    [COMPARISON, '<ap-summary profile="2" baseline="1"></ap-summary>\n<ap-tools profile="2" baseline="1"></ap-tools>'],
  ]) assert.ok(checkQueries(make(`<h1>Some</h1>\n${elements}`, trace).markdown, trace) > 1, elements);

  // A comparison shows the baseline next to the profile.
  page = await open(make('<h1>Compare</h1><ap-summary profile="2" baseline="1"></ap-summary>', COMPARISON));
  assert.match(await page.locator('.report-comparison').textContent(), /^Current: Claude Code, .* · Baseline: Pi, /);
  assert.ok(await page.locator('.ap-delta').count() > 0);
  assert.ok(await page.locator('.ap-cellbar__fill--baseline').count() > 0);
  await page.close();

  // Profiles are listed with the IDs that SQL needs, and query rows are printed to check them.
  const listed = spawnSync(process.execPath, [TOOL, '--stdlib', path.join(ROOT, 'stdlib'), '--trace-processor', TRACE_PROCESSOR,
    '--trace', path.join(ROOT, GLIMMER), '--profiles'], {encoding: 'utf8'}).stdout;
  assert.match(listed, /^profile="1" {2}capture_id 7 · pi · muse-glimmer-1\.5 /m);
  assert.match(listed, /^span="1" {2}span_id \d+ · Profile/m);
  assert.match(standard.stdout, /<ap-table>\n {2}Speed by response \(6 rows\)\n {2}\| response \| tokens \| duration \| speed \|\n.*\n {2}\| Response 1 \| 157 \| 4\.4s \| 35\.7 tok\/s \|\n/);

  // The agent's own queries, with text that must not become markup.
  const own = make(`<h1>Own &amp; queries</h1>
<!-- <ap-nothing> in a comment -->
<ap-table title="Text" columns="a:A,b:B:duration_ns">SELECT '</script><b id="bad">x</b>' AS a, 1500000 AS b WHERE 1 < 2 AND 2 > 1</ap-table>
<ap-metrics title='Large' columns="n:Number:number">SELECT 1234567 AS n</ap-metrics>
<ap-bars title="Bars">SELECT 'one' AS label, 1 AS value UNION ALL SELECT 'two', 2</ap-bars>
<ap-compare title="Parts" columns="l:Label,a:All:number,p:Part:number">SELECT 'x' AS l, 10 AS a, 4 AS p</ap-compare>
<p><ap-value format="percent">SELECT 12.34</ap-value>, <ap-value>SELECT 9007199254740993</ap-value>.</p>`, SYNTHETIC);
  page = await open(own);
  assert.equal(await page.title(), 'Own & queries');
  assert.equal(await page.locator('#bad').count(), 0);
  await page.getByText('</script><b id="bad">x</b>').waitFor();
  await page.getByText('1.5ms').waitFor();
  await page.getByText('1,234,567').waitFor();
  assert.deepEqual(await page.locator('.report-compare__bar').evaluateAll(bars => bars.map(bar => bar.style.width)), ['100%', '40%']);
  assert.equal(await page.locator('.report-value').first().textContent(), '12.3%');
  assert.deepEqual(page.problems, []);
  await page.close();
  // Without scripts, the text and a note remain.
  const plain = await browser.newPage({javaScriptEnabled: false});
  await plain.goto(own.url);
  await plain.getByText('need JavaScript').waitFor();
  await plain.close();

  // Mistakes are reported together, with their lines, and nothing is written.
  const wrong = [
    ['<ap-value>SELECT 1</ap-value>', /needs a heading/],
    ['<h1>x</h1>\n<ap-chart></ap-chart>\n<ap-turns limt="1"></ap-turns>\n<ap-tools>', /Line 2: Unknown element <ap-chart>[\s\S]*Line 3: <ap-turns> has no attribute "limt"[\s\S]*Line 4: <ap-tools> needs a closing tag/],
    ['<h1>x</h1>\n<ap-value>SELECT nope</ap-value>\n<ap-value>SELECT 1 UNION SELECT 2</ap-value>\n<ap-value>SELECT NULL</ap-value>', /Line 2: [\s\S]*no such column: nope[\s\S]*Line 3: .*one row with one column[\s\S]*Line 4: .*NULL/],
    ['<h1>x</h1><ap-table title="t" columns="b:B">SELECT 1 AS a</ap-table>', /no column "b"/],
    ['<h1>x</h1><ap-table title="t" columns="a:A:seconds">SELECT 1 AS a</ap-table>', /Unknown format "seconds"/],
    ['<h1>x</h1><ap-turns turn="99"></ap-turns><ap-summary profile="7"></ap-summary>', /no turn="99"[\s\S]*no profile="7"/],
    ['<html><body><h1>x</h1></body></html>', /only the content/],
  ];
  for (const [text, expected] of wrong) {
    const result = run(text, SYNTHETIC);
    assert.equal(result.status, 1, text);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /\n {4}at /, 'No stack trace for a mistake in the page');
    assert.equal(result.html, undefined);
  }

  // The skill's launcher prints to stdout while it downloads on first use.
  if (process.platform !== 'win32') {
    const launcher = path.join(work, 'launcher');
    writeFileSync(launcher, `#!/bin/sh\nif [ ! -e '${work}/ready' ]; then echo Downloading; touch '${work}/ready'; fi\nexec '${TRACE_PROCESSOR}' "$@"\n`, {mode: 0o755});
    make('<h1>x</h1><ap-value>SELECT 1</ap-value>', SYNTHETIC, {launcher});
  }
  const missing = run('<h1>x</h1>', SYNTHETIC, {launcher: path.join(work, 'none')});
  assert.match(missing.stderr, /Could not start .*\nSet --trace-processor/);

  console.log('PASS reports: example values, agent report and its queries, drill-downs, content policy, all elements, comparison, own queries, mistakes');
} finally {
  await browser.close();
  rmSync(work, {recursive: true, force: true});
}

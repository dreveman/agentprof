// SPDX-License-Identifier: Apache-2.0
// Makes reports from the retained examples and synthetic fixtures with the
// built tool, and opens them in a browser without a server or network.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECKOUT = path.join(ROOT, 'third_party/src/perfetto');
const TOOL = path.join(ROOT, 'artifacts/report/agentprof-report.mjs');
const TRACE_PROCESSOR = process.env.PERFETTO_TRACE_PROCESSOR ?? path.join(CHECKOUT, 'tools/trace_processor');
const {chromium} = createRequire(path.join(CHECKOUT, 'ui/package.json'))('@playwright/test');
const work = mkdtempSync(path.join(tmpdir(), 'agentprof-report-check-'));

function run(page, trace, {out = 'report.html', args = [], launcher = TRACE_PROCESSOR} = {}) {
  const input = path.join(work, 'page.html');
  writeFileSync(input, page);
  const output = path.join(work, out);
  rmSync(output, {force: true});
  const {status, stdout, stderr} = spawnSync(process.execPath,
    [TOOL, '--stdlib', path.join(ROOT, 'stdlib'), '--trace-processor', launcher, '--trace', path.join(ROOT, trace), '--out', output, ...args, input],
    // Coding agents set this. It must not change what a report contains.
    {encoding: 'utf8', timeout: 300_000, env: {...process.env, AI_AGENT: '1'}});
  let html;
  try {html = readFileSync(output, 'utf8');} catch { /* Not written. */ }
  return {status, stdout, stderr, html, url: pathToFileURL(output).href};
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
const SYNTHETIC = 'artifacts/examples/synthetic.pftrace';

const browser = await chromium.launch();
try {
  const open = async ({url}, options = {}) => {
    const page = await browser.newPage({viewport: {width: 1280, height: 1000}, ...options});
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
      const buttons = [...document.querySelectorAll('button[aria-expanded=false]')].filter(button => !seen.has(button)).slice(0, 40);
      if (buttons.length === 0) return;
      for (const button of buttons) {seen.add(button); button.click();}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  });

  // The committed example: its numbers, and the drill-downs it offers.
  const example = readFileSync(path.join(ROOT, 'examples/glimmer/report.html'), 'utf8');
  const withContent = make(example, GLIMMER, {args: ['--include-content']});
  for (const value of ['83.9 s', '0.2 s', '23.0 tokens/s', '66 ms', '28 ms', '44 ms']) {
    assert.ok(withContent.stdout.includes(`<ap-value> = ${value}`), `${value} in ${withContent.stdout}`);
  }
  let page = await open(withContent);
  assert.deepEqual(await page.locator('.report-value').allTextContents(),
    ['83.9 s', '0.2 s', '23.0 tokens/s', '66 ms', '28 ms', '44 ms']);
  const turn = page.locator('.ap-turn');
  await turn.getByText('Do not change the tests').waitFor();
  await turn.getByRole('button', {name: /^Model response, SGLang/}).first().click();
  await turn.getByText('DECODE #1818', {exact: true}).click();
  await turn.getByText('Dense FFN', {exact: true}).first().waitFor();
  await page.locator('.ap-custom-table th', {hasText: 'Speed'}).first().click();
  assert.match(await page.locator('.ap-custom-table tbody tr').first().textContent(), /23\.3 tok\/s/);
  await page.getByText('nvjet_sm90_tst_192x8_64x8_2x1_v_bz_TNT').first().click();
  await page.getByText('Launch instances', {exact: true}).click();
  await page.getByText('10 of 520 launches').waitFor();
  assert.equal(await page.getByRole('button', {name: /in timeline|^Explore|^Refresh/}).count(), 0,
    'A report offers nothing that needs the open trace');
  // The printed text has the numbers that the page shows.
  for (const [text, shown] of [
    ['| Dense FFN | 228.879 |', '228.879 ms'],
    ['| 17273 | assistant-message | response | 9494325049 | 151.14 | 221 | 0 | — | 3 | 1 | 2 |', '221 output tokens'],
    ['| 17273 | 1818 | 7529 | DECODE |', 'DECODE #1818'],
    ['| nvjet_sm90_tst_192x8_64x8_2x1_v_bz_TNT | 0 | 520 | 133.547 |', '133.5ms'],
  ]) {
    assert.ok(withContent.stdout.includes(text), text);
    assert.ok((await page.locator('main').textContent()).includes(shown), shown);
  }
  await turn.getByRole('button', {name: /^Copy the event ID/}).first().click();
  assert.match(await page.locator('.report-message').textContent(), /slice \d+/);
  assert.deepEqual(page.problems, []);
  await page.close();

  // Recorded text is left out unless asked for.
  const recordedText = /Do not change the tests|diagnosing why|OrderedDict|test_lru/;
  assert.match(withContent.html, recordedText);
  const standard = make(example, GLIMMER);
  assert.doesNotMatch(standard.html, recordedText);
  assert.match(standard.html, /prompts, replies, arguments and outputs were left out/);
  assert.deepEqual(standard.stdout.match(/ = .*/g), withContent.stdout.match(/ = .*/g));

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
  const options = {turns: ' open steps', kernels: ' calls', functions: ' calls', operators: ' calls'};
  for (const trace of [GLIMMER, SYSTEM, SCRIPTS, PYTORCH, FOUR_RANKS]) {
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
    const printed = result.stdout.split(/^(?=Line \d+: |Wrote )/m).slice(0, -1);
    assert.deepEqual(printed.map(text => /<ap-([\w-]+)>\n {2}\S/.exec(text)?.[1]), chosen, trace);
    assert.doesNotMatch(result.stdout, /undefined|NaN|\[object/, trace);
    page = await open(result);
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
    assert.deepEqual(page.problems, [], trace);
    await page.close();
    for (const name of chosen) drawn.add(name);
  }
  assert.deepEqual(names.filter(name => !drawn.has(name)), []);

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
  assert.match(standard.stdout, /<ap-table>\n {2}\| response \| tokens \| duration \| speed \|\n.*\n {2}\| Response 1 \| 221 \| 9\.494s \| 23\.3 tok\/s \|\n/);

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

  console.log('PASS reports: example values, drill-downs, content policy, all elements, comparison, own queries, mistakes');
} finally {
  await browser.close();
  rmSync(work, {recursive: true, force: true});
}

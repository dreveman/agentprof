// SPDX-License-Identifier: Apache-2.0
// Record the UI states that links to examples can open, in a real browser.
// Run it again after recording an example again, or when the browser check says
// that a state is out of date:
//   npm run trace:states && npm run trace:example
// It needs a built UI. Pass names to record only those states.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const PORT = 10146;

// Runs in the page: selects an event, shows its track and zooms to it.
const showEvent = async ({sql, margin}) => {
  const {trace} = window.app;
  const row = (await trace.engine.query(sql)).iter({});
  const id = Number(row.get('id'));
  const start = BigInt(row.get('ts'));
  const {trackUri} = (await trace.selection.resolveSqlEvents('slice', [id]))[0];
  const workspace = trace.defaultWorkspace;
  for (const node of workspace.flatTracks) if (node.hasChildren) node.collapse();
  const track = workspace.getTrackByUri(trackUri);
  for (let node = track.parent; node?.parent; node = node.parent) node.expand();
  track.pin();
  trace.selection.selectSqlEvent('slice', id);
  trace.timeline.panSpanIntoView(start, start + BigInt(row.get('dur')), {align: 'zoom', margin});
};

const STATES = [
  {
    // The longest kernel on the GPU, in the timeline.
    example: 'glimmer', route: 'glimmer', name: 'slowest-kernel', page: '/viewer',
    setup: page => page.evaluate(showEvent,
      {sql: 'SELECT id, ts, dur FROM gpu_slice ORDER BY dur DESC LIMIT 1', margin: 0.2}),
  },
  {
    // The model response that took longest, next to the work of the server.
    example: 'glimmer', route: 'glimmer', name: 'slowest-response', page: '/viewer',
    setup: page => page.evaluate(showEvent,
      {sql: 'SELECT id, ts, dur FROM dev_agentprof_messages ORDER BY dur DESC LIMIT 1', margin: 0.05}),
  },
  {
    // Pi codemode summary with Claude Code pinned as the comparison baseline.
    example: 'harness-comparison', route: 'comparison', name: 'compare-summary', page: '/agentprof',
    setup: async page => {
      const clear = page.getByRole('button', {name: 'Clear baseline'});
      if (await clear.count()) await clear.click();
      await page.locator('.ap-profile-trigger').click();
      await page.getByRole('menuitemradio').nth(1).click();
      await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
      await page.getByRole('button', {name: 'Set as baseline'}).click();
      await page.locator('.ap-profile-trigger').click();
      await page.getByRole('menuitemradio').nth(0).click();
      await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
    },
  },
  {
    // The server steps behind the model response that was profiled.
    example: 'glimmer', route: 'glimmer', name: 'response-steps', page: '/agentprof/turns',
    setup: async page => {
      await page.locator('.ap-disclosure-toggle').first().click();
      await page.getByRole('button', {name: /^Model response, SGLang/}).first().click();
      await page.getByRole('button', {name: /Explore inference for this response/}).first().click();
    },
  },
  {
    // One replay of the CUDA graph, zoomed in on its critical path.
    example: 'sglang', route: 'sglang', name: 'cuda-graph', page: '/pytorch/accelerator',
    setup: async page => {
      await page.getByRole('button', {name: /CUDA graphs/}).first().click();
      await page.locator('.pf-pytorch-session-row button[aria-expanded]').first().click();
      await page.getByRole('button', {name: /Replay instances/}).first().click();
      await page.locator('.pf-pytorch-call-instances .pf-pytorch-session-row').first().click();
      await page.getByRole('button', {name: 'Critical path only'}).first().click();
      await page.getByRole('button', {name: 'Zoom in'}).first().click();
    },
  },
  {
    // Pi code-review cost winner with vanilla Pi pinned as the comparison baseline.
    example: 'pi-review-cost', route: 'review-cost', name: 'compare-summary', page: '/agentprof',
    setup: async page => {
      const clear = page.getByRole('button', {name: 'Clear baseline'});
      if (await clear.count()) await clear.click();
      await page.locator('.ap-profile-trigger').click();
      await page.getByRole('menuitemradio').nth(0).click();
      await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
      await page.getByRole('button', {name: 'Set as baseline'}).click();
      await page.locator('.ap-profile-trigger').click();
      await page.getByRole('menuitemradio').nth(1).click();
      await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
    },
  },
  {
    // Vanilla Pi's 12-response, 13-tool baseline review turn expanded.
    example: 'pi-review-cost', route: 'review-cost', name: 'vanilla-turn', page: '/agentprof/turns',
    setup: async page => {
      const clear = page.getByRole('button', {name: 'Clear baseline'});
      if (await clear.count()) await clear.click();
      await page.locator('.ap-profile-trigger').click();
      await page.getByRole('menuitemradio').nth(0).click();
      await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
      await page.locator('.ap-disclosure-toggle').first().click();
    },
  },
];

const only = process.argv.slice(2);
const {chromium} = createRequire(resolve(ROOT, 'third_party/src/perfetto/ui/package.json'))('@playwright/test');
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1',
  '--directory', resolve(ROOT, 'third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
let browser;
try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) break; } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined});
  for (const {example, route, name, page: start, setup} of STATES) {
    if (only.length && !only.includes(name)) continue;
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
    page.setDefaultTimeout(120_000);
    await page.goto(`http://127.0.0.1:${PORT}/#!${start}?agentprof_example=${route}`);
    await page.waitForFunction(() => Boolean(window.app?.trace && !window.app.isLoadingTrace));
    await page.waitForFunction(() => !document.querySelector('.pf-pytorch-loading[role="status"]'));
    await setup(page);
    await page.waitForTimeout(1000);
    const state = await page.evaluate(() => window.app.commands.runCommand('dev.agentprof.SaveUiState', false));
    const path = resolve(ROOT, 'examples', example, 'states', `${name}.json`);
    await mkdir(dirname(path), {recursive: true});
    await writeFile(path, state);
    console.log(`Recorded examples/${example}/states/${name}.json (${state.length} bytes)`);
    await page.close();
  }
} finally {
  await browser?.close();
  server.kill();
}

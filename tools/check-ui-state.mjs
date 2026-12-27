// SPDX-License-Identifier: Apache-2.0
// Save the state of the UI and open it again, in a real browser.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir, readdir, readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(resolve('third_party/src/perfetto/ui/package.json'));
const {chromium} = require('@playwright/test');
const server = process.argv.includes('--existing-server') ? undefined : spawn('python3', ['-m', 'http.server', '10000', '--bind', '127.0.0.1',
  '--directory', resolve('third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
let browser;
try {
  for (let i = 0; i < 50; i++) {
    if (server && server.exitCode !== null) throw new Error('Test server failed; check whether port 10000 is occupied');
    try { if ((await fetch('http://127.0.0.1:10000/')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({headless: true});
  const errors = [];
  await mkdir('artifacts/screenshots', {recursive: true});

  // Save the state of the UI, and open it in a browser that hasn't seen the trace.
  {
    const openExample = async route => {
      const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
      const statePage = await context.newPage();
      statePage.setDefaultTimeout(120_000);
      statePage.on('pageerror', error => errors.push(error.message));
      await statePage.goto(`http://127.0.0.1:10000/#!${route}?agentprof_example=glimmer`);
      await statePage.waitForFunction(() => Boolean(window.app?.trace && !window.app.isLoadingTrace));
      await statePage.locator('.ap-tabs').waitFor();
      return statePage;
    };
    const command = (statePage, name, ...args) => statePage.evaluate(
      ([id, args]) => window.app.commands.runCommand(id, ...args), [`dev.agentprof.${name}`, args]);
    const saving = await openExample('/viewer');
    await saving.locator('.pf-timeline-page, .pf-viewer-page, canvas').first().waitFor();
    await saving.evaluate(async () => {
      const {trace} = window.app;
      const groups = trace.defaultWorkspace.flatTracks.filter(node => node.hasChildren);
      groups.forEach((group, index) => index % 3 === 0 ? group.expand() : group.collapse());
      trace.defaultWorkspace.flatTracks.find(node => node.name.startsWith('Stream #')).pin();
      const kernel = (await trace.engine.query(
        'SELECT id, ts, dur FROM gpu_slice ORDER BY dur DESC LIMIT 1')).iter({});
      trace.selection.selectSqlEvent('slice', Number(kernel.get('id')));
      const start = BigInt(kernel.get('ts'));
      trace.timeline.panSpanIntoView(start, start + BigInt(kernel.get('dur')), {align: 'zoom', margin: 0.2});
      trace.notes.addNote({timestamp: start, text: 'Slowest kernel'});
    });
    await saving.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
    await saving.waitForTimeout(500);
    const [file] = await Promise.all([saving.waitForEvent('download'), command(saving, 'SaveUiState')]);
    assert.equal(file.suggestedFilename(), 'glimmer-all-traces.ui-state.json');
    const saved = await readFile(await file.path(), 'utf8');
    assert.equal(JSON.parse(saved).page, '/viewer');
    assert.ok(JSON.parse(saved).perfetto.expandedTrackGroups.length > 1);
    await saving.context().close();

    const opening = await openExample('/agentprof');
    const [chooser] = await Promise.all([opening.waitForEvent('filechooser'),
      opening.evaluate(() => {window.opened = window.app.commands.runCommand('dev.agentprof.OpenUiState');})]);
    await chooser.setFiles({name: 'state.json', mimeType: 'application/json', buffer: Buffer.from(saved)});
    assert.deepEqual(await opening.evaluate(() => window.opened), []);
    await opening.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
    await opening.getByText('Current Selection', {exact: true}).waitFor();
    assert.equal(await command(opening, 'SaveUiState', false), saved, 'The same state after opening it');
    await opening.screenshot({path: 'artifacts/screenshots/agentprof-ui-state.png'});

    const dismiss = async () => {
      await opening.getByRole('dialog').getByRole('button', {name: 'OK', exact: true}).click();
      await opening.getByRole('dialog').waitFor({state: 'detached'});
    };
    // The event is found when its track has another ID. Other changes are reported.
    const moved = JSON.parse(saved);
    moved.selectedEvent.track = '/track_event_999999';
    assert.deepEqual(await command(opening, 'OpenUiState', JSON.stringify(moved)), []);
    await opening.waitForFunction(id => window.app.trace.selection.selection.eventId === id, moved.selectedEvent.id);
    moved.selectedEvent.ts = '1';
    moved.perfetto.expandedTrackGroups.push(['0:name:Missing']);
    moved.perfetto.pinnedTracks.push('/missing_1', '/missing_2');
    assert.deepEqual(await command(opening, 'OpenUiState', JSON.stringify(moved)),
      ['the selected event', '1 expanded track group', '2 pinned tracks']);
    await opening.getByText('Some of the UI state could not be restored', {exact: true}).waitFor();
    await dismiss();
    // A file that can't be used leaves the open trace alone.
    for (const [text, message] of [
      ['{}', /not a UI state file/],
      [JSON.stringify({...moved, trace: {id: 'other', title: 'Other trace'}}), /another trace, “Other trace”/],
    ]) {
      const before = await opening.evaluate(() => window.app.trace.engine.engineId);
      assert.match((await command(opening, 'OpenUiState', text))[0], message);
      await opening.getByText('Could not open the UI state', {exact: true}).waitFor();
      await dismiss();
      assert.equal(await opening.evaluate(() => window.app.trace.engine.engineId), before);
    }
    await opening.context().close();
  }

  // Links to the bundled UI states restore all of them. If a state differs after
  // a change to an example or to Perfetto, record it again with trace:states.
  {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const linked = await context.newPage();
    linked.setDefaultTimeout(120_000);
    linked.on('pageerror', error => errors.push(error.message));
    const routes = {glimmer: 'glimmer', 'harness-comparison': 'comparison', sglang: 'sglang'};
    const states = [];
    for (const [directory, example] of Object.entries(routes)) {
      for (const file of await readdir(`examples/${directory}/states`).catch(() => [])) {
        states.push({example, name: file.replace('.json', ''),
          text: await readFile(`examples/${directory}/states/${file}`, 'utf8')});
      }
    }
    assert.ok(states.length > 1);
    const link = ({example, name}, page = '/') => `#!${page}?agentprof_example=${example}&example_state=${name}`;
    const restored = async (state, how) => {
      const hash = link(state, JSON.parse(state.text).page);
      await linked.waitForFunction(hash => window.app?.trace && !window.app.isLoadingTrace && location.hash === hash, hash);
      const {selectedEvent} = JSON.parse(state.text);
      await linked.waitForFunction(id => id === undefined || window.app.trace.selection.selection.eventId === id, selectedEvent?.id);
      const now = await linked.evaluate(() => window.app.commands.runCommand('dev.agentprof.SaveUiState', false));
      assert.equal(now, state.text, `${state.example}/${state.name} after ${how}`);
      assert.equal(await linked.getByText('could not be restored').count(), 0);
    };
    for (const state of states) {
      await linked.goto('about:blank');
      await linked.goto(`http://127.0.0.1:10000/${link(state)}`);
      await restored(state, 'opening its link');
    }
    await linked.reload();
    await restored(states.at(-1), 'reloading');
    // Follow another link in the same tab, also from a trace of one's own.
    const follow = hash => linked.evaluate(hash => {location.hash = hash;}, hash);
    await follow(link(states[0]));
    await restored(states[0], 'following another link');
    await linked.locator('input[type=file]').first().setInputFiles('examples/claude-coding/coding.pftrace');
    await linked.waitForFunction(() => window.app.trace?.traceInfo.traceTitle === 'coding.pftrace' &&
      !window.app.isLoadingTrace && location.hash.includes('local_cache_key='));
    await follow(link(states[0]));
    await restored(states[0], "following a link from one's own trace");
    await follow('#!/?agentprof_example=glimmer&example_state=missing');
    await linked.getByText('no saved UI state called “missing”').waitFor();
    assert.equal(await linked.evaluate(() => window.app.trace.traceInfo.traceTitle), 'glimmer-all-traces');
    await context.close();
  }

  assert.deepEqual(errors, []);
  console.log('PASS browser: UI state files');
} finally {
  await browser?.close();
  server?.kill();
}

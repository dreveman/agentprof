// SPDX-License-Identifier: Apache-2.0
// Follow links from a report, which is a page on disk, to the UI in a real browser.
import {createRequire} from 'node:module';
import {spawn, spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(path.resolve('third_party/src/perfetto/ui/package.json'));
const {chromium} = require('@playwright/test');
const UI = 'http://127.0.0.1:10000/';
const RECORDING = 'examples/glimmer/glimmer-all-traces.tar';
const server = process.argv.includes('--existing-server') ? undefined : spawn('python3', ['-m', 'http.server', '10000', '--bind', '127.0.0.1',
  '--directory', path.resolve('third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
const work = await mkdtemp(path.join(tmpdir(), 'agentprof-report-links-'));
// Opens the UI on a click, and repeats the message until the UI answers.
const REPORT = `<!doctype html><title>Report</title><button>Show</button><script>
let ui;
window.answers = [];
addEventListener('message', ({data}) => answers.push(data));
document.querySelector('button').onclick = () => {
  if (!ui || ui.closed) ui = open(${JSON.stringify(UI)}, 'agentprof');
  const {show} = window;
  const timer = setInterval(() => {
    if (answers.some(answer => answer.agentprof?.id === show.id)) return clearInterval(timer);
    ui.postMessage({perfettoIgnore: true, agentprof: show}, '*');
  }, 100);
};
</script>`;
let browser;
try {
  for (let i = 0; i < 50; i++) {
    if (server && server.exitCode !== null) throw new Error('Test server failed; check whether port 10000 is occupied');
    try { if ((await fetch(UI)).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({headless: true});
  await mkdir('artifacts/screenshots', {recursive: true});
  await writeFile(path.join(work, 'report.html'), REPORT);
  await writeFile(path.join(work, 'notes.txt'), 'This is not a recording.');
  const response = await readFile('examples/glimmer/states/slowest-response.json', 'utf8');
  const steps = await readFile('examples/glimmer/states/first-response-steps.json', 'utf8');
  const {trace: {id}, selectedEvent: slowest} = JSON.parse(response);
  const recording = {id, file: 'glimmer-all-traces.tar'};
  const errors = [];
  let clicks = 0;

  const openReport = async () => {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const report = await context.newPage();
    await report.goto(pathToFileURL(path.join(work, 'report.html')).href);
    let ui;
    /** Follows a link that shows something, and returns the tab with the UI. */
    const follow = async show => {
      await report.evaluate(show => {window.show = show;},
        {type: 'show', version: 1, id: `click-${++clicks}`, recording, ...show});
      if (ui === undefined || ui.isClosed()) {
        [ui] = await Promise.all([context.waitForEvent('page'), report.getByRole('button').click()]);
        ui.setDefaultTimeout(60_000);
        ui.on('pageerror', error => errors.push(error.message));
      } else {
        await report.getByRole('button').click();
      }
      await report.waitForFunction(id => window.answers.some(answer => answer.agentprof?.id === id), `click-${clicks}`, {timeout: 60_000});
      return ui;
    };
    return {context, report, follow};
  };
  const loaded = ui => ui.waitForFunction(() => Boolean(window.app?.trace && !window.app.isLoadingTrace));
  const engine = ui => ui.evaluate(() => window.app.trace.engine.engineId);
  const page = ui => ui.evaluate(() => location.hash.split('?')[0]);
  const dialog = (ui, text) => ui.getByRole('dialog').getByText(text).waitFor();
  const dismiss = async (ui, name = 'OK') => {
    await ui.getByRole('dialog').getByRole('button', {name, exact: true}).click();
    await ui.getByRole('dialog').waitFor({state: 'detached'});
  };
  const choose = async (ui, file) => {
    const [chooser] = await Promise.all([ui.waitForEvent('filechooser'),
      ui.getByRole('dialog').getByRole('button', {name: 'Choose file'}).click()]);
    await chooser.setFiles(path.resolve(file));
  };
  // The event is selected, and its row is on the screen.
  const seesEvent = (ui, id) => ui.waitForFunction(id => {
    const trace = window.app?.trace;
    const selection = trace?.selection.selection;
    if (selection?.eventId !== id || window.app.isLoadingTrace || !location.hash.startsWith('#!/viewer')) return false;
    const row = document.getElementById(
      trace.currentWorkspace.getTrackByUri(selection.trackUri).id)?.getBoundingClientRect();
    return row !== undefined && row.height > 0 && row.bottom > 0 && row.top < window.innerHeight;
  }, id);

  const first = await openReport();
  {
    // The browser doesn't have the recording, so the UI asks for it.
    const ui = await first.follow({state: response});
    await dialog(ui, 'glimmer-all-traces.tar');
    await ui.waitForTimeout(500);
    await ui.screenshot({path: 'artifacts/screenshots/agentprof-report-file.png'});
    await choose(ui, path.join(work, 'notes.txt'));
    await dialog(ui, '“notes.txt” could not be opened.');
    await choose(ui, 'examples/claude-coding/coding.pftrace');
    await dialog(ui, '“coding.pftrace” is another recording.');
    await choose(ui, RECORDING);
    await seesEvent(ui, slowest.id);
    assert.equal(await ui.getByRole('dialog').count(), 0);
    await ui.waitForTimeout(1000);
    await ui.screenshot({path: 'artifacts/screenshots/agentprof-report-link.png'});

    // The recording is open now. Going to an event doesn't open it again.
    const events = await ui.evaluate(async () => {
      const read = async sql => {
        const row = (await window.app.trace.engine.query(sql)).iter({});
        return {id: Number(row.get('id')), ts: String(row.get('ts')), dur: String(row.get('dur'))};
      };
      return {
        kernel: await read('SELECT id, ts, dur FROM gpu_slice ORDER BY dur DESC LIMIT 1'),
        tool: await read("SELECT id, ts, dur FROM slice WHERE name = 'bash' ORDER BY dur DESC LIMIT 1"),
      };
    });
    await ui.evaluate(() => window.app.trace.workspaces.currentWorkspace.flatTracks.forEach(track => track.collapse()));
    const before = await engine(ui);
    for (const [name, event] of Object.entries({...events, response: {id: slowest.id, ts: slowest.ts, dur: slowest.dur}})) {
      const started = performance.now();
      await first.follow({event});
      await seesEvent(ui, event.id);
      console.log(`  ${name} in the open recording: ${Math.round(performance.now() - started)} ms`);
    }
    await first.follow({range: {start: events.kernel.ts, end: String(BigInt(events.kernel.ts) + 1_000_000n)}});
    await ui.waitForFunction(() => window.app.trace.timeline.visibleWindow.duration < 2_000_000);
    assert.equal(await engine(ui), before);

    // An event that isn't the one in the report isn't shown.
    await first.follow({event: {...events.tool, ts: '1'}});
    await dialog(ui, `event ${events.tool.id} is not the one in the report`);
    assert.equal(await ui.evaluate(() => window.app.trace.selection.selection.eventId), slowest.id);
    await dismiss(ui);

    // Links that can't be followed leave the open recording alone.
    for (const [show, message] of [
      [{version: 2}, 'made for a newer version'],
      [{recording: undefined}, 'is damaged'],
      [{state: '{}'}, 'not a UI state file'],
      [{state: response, recording: {...recording, id: 'other'}}, 'for another recording'],
    ]) {
      await first.follow(show);
      await dialog(ui, message);
    }
    assert.equal(await engine(ui), before);

    // A saved view of a page with open rows.
    await first.follow({state: steps});
    await ui.waitForFunction(before => window.app.trace && window.app.trace.engine.engineId !== before, before);
    await loaded(ui);
    await ui.waitForFunction(page => location.hash.split('?')[0] === `#!${page}`, JSON.parse(steps).page);
    assert.equal(await ui.getByRole('dialog').count(), 0, 'The last problem is gone');

    // Only the page that opened the tab can do this.
    await ui.evaluate(show => window.postMessage({perfettoIgnore: true, agentprof: show}, '*'),
      {type: 'show', version: 1, id: 'self', recording, event: events.kernel});
    await ui.waitForTimeout(500);
    assert.equal(await page(ui), `#!${JSON.parse(steps).page}`);

    // The recording is in the browser now, so a new tab doesn't ask for it.
    await ui.close();
    const again = await first.follow({event: events.kernel});
    await seesEvent(again, events.kernel.id);
    assert.equal(await again.getByRole('dialog').count(), 0);
    // It isn't lost on a reload.
    await again.reload();
    await seesEvent(again, events.kernel.id);
    // The report learns only that its messages arrived.
    const answers = await first.report.evaluate(() => window.answers);
    for (const {agentprof, ...rest} of answers) {
      assert.deepEqual(rest, {perfettoIgnore: true});
      assert.deepEqual(Object.keys(agentprof), ['type', 'id']);
      assert.equal(agentprof.type, 'received');
    }
    await first.context.close();
  }

  // An example needs no file. The last of several quick clicks counts.
  {
    const {context, follow} = await openReport();
    const example = {...recording, example: 'glimmer'};
    const ui = await follow({recording: example});
    await ui.waitForFunction(() => window.app?.isLoadingTrace);
    await follow({recording: example, state: steps});
    await follow({recording: example, state: response});
    await seesEvent(ui, slowest.id);
    assert.equal(await ui.getByRole('dialog').count(), 0);
    await ui.waitForTimeout(1000);
    assert.equal(await ui.evaluate(() => window.app.isLoadingTrace), false);
    await context.close();
  }

  // After Cancel, the page stays as it was. Another link asks again, and an
  // example that has changed isn't mistaken for the recording.
  {
    const {context, follow} = await openReport();
    const ui = await follow({});
    await dialog(ui, 'glimmer-all-traces.tar');
    await dismiss(ui, 'Cancel');
    assert.equal(await ui.evaluate(() => window.app.trace), undefined);
    await follow({recording: {...recording, file: 'old.pftrace'}});
    await dialog(ui, 'old.pftrace');
    // Following another link while the UI asks replaces the question.
    await follow({recording: {id: 'gone', file: 'gone.pftrace', example: 'claude'}});
    await dialog(ui, 'gone.pftrace');
    await dismiss(ui, 'Cancel');
    await context.close();
  }

  const makeReport = (page, ...args) => {
    const file = path.join(work, 'made.html');
    const made = spawnSync(process.execPath, ['artifacts/report/agentprof-report.mjs', '--stdlib', 'stdlib',
      '--trace-processor', process.env.PERFETTO_TRACE_PROCESSOR ?? 'third_party/src/perfetto/tools/trace_processor',
      '--ui', UI, ...args, '--trace', RECORDING, '--out', file, page], {encoding: 'utf8'});
    assert.equal(made.status, 0, made.stderr);
    return file;
  };

  // The example report. Its links show what they say, and need no file.
  {
    const file = makeReport('examples/glimmer/report.html', '--example', 'glimmer');
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const report = await context.newPage();
    report.on('pageerror', error => errors.push(error.message));
    await report.goto(pathToFileURL(file).href);
    await report.getByRole('button', {name: 'See the slowest response'}).scrollIntoViewIfNeeded();
    await report.screenshot({path: 'artifacts/screenshots/agentprof-report-example.png'});
    const link = name => report.getByRole('button', {name});
    const [ui] = await Promise.all([context.waitForEvent('page'), link('See the slowest response').click()]);
    ui.setDefaultTimeout(60_000);
    ui.on('pageerror', error => errors.push(error.message));
    await seesEvent(ui, slowest.id);
    // Icons go to other events in the same tab.
    const before = await engine(ui);
    await link('Open model response in Agent Profiler').first().click();
    await seesEvent(ui, 17279);
    assert.equal(await engine(ui), before);
    await link('See the steps of the first response').click();
    await ui.waitForFunction(page => location.hash.split('?')[0] === `#!${page}` && !window.app.isLoadingTrace, JSON.parse(steps).page);
    assert.equal(await ui.getByRole('dialog').count(), 0);
    assert.equal(context.pages().length, 2);
    assert.equal(await report.locator('.report-message').count(), 0);
    await context.close();
  }

  // An agent saves views without a window, and links to them.
  {
    const views = path.join(work, 'views.json');
    const save = async (steps, ...args) => {
      await writeFile(views, JSON.stringify(steps));
      return spawnSync(process.execPath, ['artifacts/report/agentprof-ui.mjs', '--ui', UI, '--browser', chromium.executablePath(),
        '--no-sandbox', '--trace', RECORDING, ...args], {encoding: 'utf8', timeout: 180_000});
    };
    const bad = await save({'missing.json': [['select_sql_event', {table: 'slice', id: 99_999_999}]],
      'unknown.json': [['navigate', {page: '/agentprof/turns'}], ['click', 'Expand turn 9']]}, views);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /missing\.json\n {2}Not saved: Event 99999999 is not in the timeline/);
    assert.match(bad.stdout, /unknown\.json\n {2}navigate: OK\n {2}Not saved: Nothing to click has the name "Expand turn 9"\. These have one: .*Expand turn 1/);
    await assert.rejects(readFile(path.join(work, 'missing.json')));
    const tools = await save({}, '--tools');
    assert.match(tools.stdout, /^select_sql_event: [\s\S]*^save_ui_state: /m);

    const good = await save({
      'turn.json': [['navigate', {page: '/agentprof/turns'}], ['click', 'Expand turn 1'], ['click', 'Model response', 5]],
      'slowest.json': [['navigate', {page: '/viewer'}], ['select_sql_event', {table: 'slice', id: slowest.id}]],
    }, views);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /Shows \/agentprof\/turns\. Saved, with turn\.png[\s\S]*Shows \/viewer, event 114942 selected\. Saved, with slowest\.png/);
    assert.equal((await readFile(path.join(work, 'turn.png'))).subarray(1, 4).toString(), 'PNG');
    // Every view starts from the beginning, so the second has no open turn.
    const rows = async name => JSON.parse(await readFile(path.join(work, name), 'utf8')).perfetto.store[0].state['agentprof.profile.turns.responses'];
    assert.deepEqual([await rows('turn.json'), await rows('slowest.json')], [[slowest.id], undefined]);

    const page = path.join(work, 'page.html');
    await writeFile(page, '<h1>Views</h1><p><ap-link state="turn.json" label="Its turn"></ap-link> <ap-link state="slowest.json" label="The slowest"></ap-link></p>');
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const report = await context.newPage();
    await report.goto(pathToFileURL(makeReport(page, '--example', 'glimmer')).href);
    const [ui] = await Promise.all([context.waitForEvent('page'), report.getByRole('button', {name: 'Its turn'}).click()]);
    ui.setDefaultTimeout(60_000);
    ui.on('pageerror', error => errors.push(error.message));
    await ui.getByText('653 output tokens').waitFor();
    await ui.getByText('Prefill (EXTEND) #9982').waitFor();
    await report.getByRole('button', {name: 'The slowest'}).click();
    await seesEvent(ui, slowest.id);
    assert.equal(await ui.getByRole('dialog').count(), 0);
    await context.close();
  }

  assert.deepEqual(errors, []);
  console.log('PASS browser: links from reports');
} finally {
  await browser?.close();
  server?.kill();
  await rm(work, {recursive: true, force: true});
}

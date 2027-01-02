// SPDX-License-Identifier: Apache-2.0
// Save the state of the UI and open it again, in a real browser.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir, readdir, readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {runParallel} from './run-parallel.mjs';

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
  // They run side by side at the end.
  const checks = {};
  await mkdir('artifacts/screenshots', {recursive: true});
  const save = page => page.evaluate(() => window.app.commands.runCommand('dev.agentprof.SaveUiState', false));
  const open = (page, text) => page.evaluate(text => window.app.commands.runCommand('dev.agentprof.OpenUiState', text), text);
  // Scrolling is checked on its own, as rows can be off by a pixel.
  const withoutScroll = text => {
    const {scroll, ...state} = JSON.parse(text);
    return JSON.stringify(state, null, 2);
  };

  // Save the state of the UI, and open it in a browser that hasn't seen the trace.
  checks['saving and opening a file'] = async () => {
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

    // With an event selected, a page other than the timeline stays open. The
    // timeline shows the event once it's opened.
    const turns = await openExample('/agentprof/turns');
    const event = JSON.parse(saved).selectedEvent.id;
    await turns.evaluate(async id => {
      await window.app.trace.selection.selectSqlEvent('slice', id);
      const {trackUri} = window.app.trace.selection.selection;
      window.app.trace.currentWorkspace.getTrackByUri(trackUri).reveal();
    }, event);
    const behind = await command(turns, 'SaveUiState', false);
    assert.equal(JSON.parse(behind).page, '/agentprof/turns');
    assert.equal(JSON.parse(behind).selectedEvent.id, event);
    await turns.context().close();
    const again = await openExample('/agentprof');
    const staysOnTurns = async how => {
      await again.waitForFunction(id => window.app?.trace && !window.app.isLoadingTrace &&
        window.app.trace.selection.selection.eventId === id, event);
      await again.waitForTimeout(500);
      assert.equal(await again.evaluate(() => location.hash.split('?')[0]), '#!/agentprof/turns', how);
    };
    assert.deepEqual(await command(again, 'OpenUiState', behind), []);
    await staysOnTurns('after opening the state');
    await again.reload();
    await staysOnTurns('after reloading');
    await again.evaluate(() => {location.hash = '#!/viewer';});
    await again.waitForFunction(() => {
      const {trace} = window.app;
      const row = document.getElementById(
        trace.currentWorkspace.getTrackByUri(trace.selection.selection.trackUri).id)?.getBoundingClientRect();
      return row !== undefined && row.height > 0 && row.top >= 0 && row.bottom <= window.innerHeight;
    });
    await again.context().close();
  };

  // Links to the bundled UI states restore all of them. If a state differs after
  // a change to an example or to Perfetto, record it again with trace:states.
  checks['links to the saved states of examples'] = async () => {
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
      assert.equal(withoutScroll(now), withoutScroll(state.text), `${state.example}/${state.name} after ${how}`);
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
  };

  // What a user sets up on the overview pages looks the same after opening the
  // state in a new browser. Comparing the pages, not the files, shows that views
  // use what was saved.
  // `start` is a link to an example, or the path of a trace.
  const openPage = async start => {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const seen = new Set();
      window.loadScreens = 0;
      new MutationObserver(() => {
        for (const screen of document.querySelectorAll('.pf-pytorch-loading[role="status"]')) {
          if (!seen.has(screen)) window.loadScreens = seen.add(screen).size;
        }
      }).observe(document, {childList: true, subtree: true});
    });
    const isLink = start.startsWith('#');
    await page.goto(`http://127.0.0.1:10000/${isLink ? start : ''}`);
    if (!isLink) {
      await page.waitForFunction(() => window.app?.plugins !== undefined);
      await page.locator('input.trace_file').setInputFiles(resolve(start));
    }
    await settle(page);
    return page;
  };
  const settle = async page => {
    await page.waitForFunction(() => Boolean(window.app?.trace && !window.app.isLoadingTrace));
    await page.locator('.ap-page, .pf-pytorch-overview').first().waitFor();
    // Everything is loaded when the page and the queries are quiet.
    await page.evaluate(() => {window.quietSince = undefined;});
    await page.waitForFunction(() => {
      const busy = window.app.trace.engine.numRequestsPending > 0 ||
        document.querySelector('.pf-pytorch-loading[role="status"], .pf-spinner');
      window.quietSince = busy ? undefined : window.quietSince ?? performance.now();
      return window.quietSince !== undefined && performance.now() - window.quietSince > 600;
    });
  };
  // The text on the overview, and which of its controls are on.
  const seenOn = page => page.evaluate(() => {
    const root = document.querySelector('.ap-page, .pf-pytorch-overview');
    const states = ['aria-expanded', 'aria-pressed', 'aria-sort', 'aria-checked', 'aria-selected'];
    return {
      page: location.hash.split('?')[0],
      graphs: [...root.querySelectorAll('.pf-pytorch-cudagraph__canvas-wrap')].map(graph => graph.innerHTML),
      text: root.innerText.split('\n').filter(line => line.trim() !== ''),
      controls: [...root.querySelectorAll('button, th, summary, select, input, [aria-expanded]')].map(element =>
        [element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 80), element.value,
          ...states.map(name => element.getAttribute(name)), element.classList.contains('pf-active'),
          element.closest('details')?.open].filter(value => value != null && value !== false && value !== '').join(' | ')),
    };
  });
  // With tabs, compares all of them, and not only the one that is open.
  const roundTrip = (name, link, setUp, tabs = []) => {
    checks[name] = () => checkRoundTrip(name, link, setUp, tabs);
  };
  const checkRoundTrip = async (name, link, setUp, tabs) => {
    const seenOnTabs = async page => {
      const seen = [await seenOn(page)];
      for (const title of tabs) {
        await tab(page, title);
        await settle(page);
        seen.push(await seenOn(page));
      }
      return seen;
    };
    const page = await openPage(link);
    const start = await seenOn(page);
    await setUp(page);
    await settle(page);
    const before = await seenOnTabs(page);
    assert.notDeepEqual(before[0], start, `${name} changes the page`);
    const saved = await save(page);
    await page.context().close();
    const other = await openPage(link.replace(/^#![^?]*/, '#!/'));
    const loaded = await other.evaluate(() => window.loadScreens);
    assert.deepEqual(await other.evaluate(
      text => window.app.commands.runCommand('dev.agentprof.OpenUiState', text), saved), [], name);
    await settle(other);
    assert.deepEqual(await seenOn(other), before.at(-1), `${name} looks the same`);
    assert.deepEqual((await seenOnTabs(other)).slice(1), before.slice(1), `${name} looks the same on every tab`);
    assert.ok(await other.evaluate(() => window.loadScreens) - loaded <= 1, `${name} loads once`);
    assert.equal(withoutScroll(await save(other)), withoutScroll(saved), name);
    await other.context().close();
    return `${saved.length} bytes`;
  };
  const button = (page, name) => page.getByRole('button', {name}).first();
  const tab = (page, name) => page.locator('.pf-tab-strip__tab-title').getByText(name, {exact: true}).first().click();
  // Opens rows, also the ones that appear, and sorts by the last column. Opens
  // at most `most` rows, as calls of calls can go on for long.
  const openEverything = async (page, most) => {
    await page.evaluate(() => {
      const root = document.querySelector('.ap-page, .pf-pytorch-overview');
      for (const table of root.querySelectorAll('table')) [...table.querySelectorAll('th[aria-sort]')].at(-1)?.click();
      for (const button of root.querySelectorAll('.ap-show-all button')) button.click();
    });
    await settle(page);
    for (let left = most; left > 0;) {
      const opened = await page.evaluate(left => {
        const root = document.querySelector('.ap-page, .pf-pytorch-overview');
        const closed = [
          ...root.querySelectorAll('button[aria-expanded="false"]:not([aria-haspopup])'),
          ...root.querySelectorAll('.pf-accordion__item:not([open]) > summary'),
        ].filter(row => !row.closest('.pf-popup')).slice(0, left);
        for (const row of closed) row.click();
        return closed.length;
      }, left);
      if (opened === 0) return;
      left -= opened;
      await settle(page);
    }
  };
  const compareProfiles = async page => {
    await button(page, 'Set as baseline').click();
    await page.locator('.ap-profile-trigger').click();
    await page.getByRole('menuitemradio').nth(1).click();
    await settle(page);
    await page.locator('.ap-baseline-bar__modes').getByRole('button', {name: '%', exact: true}).click();
  };
  roundTrip('comparing two profiles next to the timeline', '#!/agentprof/tools?agentprof_example=comparison', async page => {
    await compareProfiles(page);
    await button(page, 'Open timeline').click();
  });
  roundTrip('a collapsed overview', '#!/agentprof/context?agentprof_example=claude', page =>
    button(page, 'Collapse overview').click());
  roundTrip('the steps of one response', '#!/agentprof/turns?agentprof_example=glimmer', async page => {
    await page.locator('.ap-disclosure-toggle').first().click();
    await page.getByRole('button', {name: /^Model response, SGLang/}).first().click();
    await page.getByRole('button', {name: /Explore inference for this response/}).first().click();
  });
  roundTrip('a PyTorch Profiler tab next to the timeline', '#!/pytorch?agentprof_example=sglang', async page => {
    await tab(page, 'Operators');
    await button(page, 'Open timeline').click();
  });

  roundTrip('an open turn on the second page', 'artifacts/examples/many-turns.pftrace', async page => {
    await tab(page, 'Turns');
    await button(page, 'Load more turns').click();
    await page.locator('.ap-turn').nth(200).waitFor();
    await settle(page);
    await page.locator('.ap-turn').nth(220).locator('.ap-turn-toggle').click();
  });
  const everyTab = (tabs, most) => async page => {
    for (const title of tabs) {
      await tab(page, title);
      await settle(page);
      await openEverything(page, most);
    }
  };
  for (const [example, tabs] of [
    ['glimmer', ['Turns', 'Tools', 'Context', 'Sessions', 'Summary']],
    ['comparison', ['Turns', 'Tools', 'Context', 'Sessions', 'System', 'Summary']],
    ['claude', ['Tools', 'System']],
  ]) {
    roundTrip(`open and sorted rows on all tabs of ${example}`, `#!/agentprof?agentprof_example=${example}`, everyTab(tabs, 100), tabs);
  }

  for (const [name, start, tabs] of [
    ['sglang', '#!/pytorch?agentprof_example=sglang', ['Functions', 'Operators', 'Tensors', 'Accelerator', 'Summary']],
    ['the Inference tab', '#!/agentprof/inference?agentprof_example=glimmer', ['Steps', 'Functions', 'Operators', 'Accelerator', 'Overview']],
    ['four ranks', 'artifacts/examples/four-ranks.pftrace',
      ['Workload', 'Ranks', 'Functions', 'Operators', 'Tensors', 'Steps', 'Memory', 'Accelerator', 'Summary']],
  ]) {
    roundTrip(`open and sorted rows on all tabs of ${name}`, start, everyTab(tabs, 40), tabs);
  }
  roundTrip('a zoomed and filtered CUDA graph', '#!/pytorch/accelerator?agentprof_example=sglang', async page => {
    await page.getByRole('button', {name: /CUDA graphs/}).first().click();
    await page.locator('.pf-pytorch-session-row button[aria-expanded]').first().click();
    await page.getByRole('button', {name: /Replay instances/}).first().click();
    await page.locator('.pf-pytorch-call-instances .pf-pytorch-session-row').first().click();
    await button(page, 'Critical path only').click();
    await page.locator('.pf-pytorch-cudagraph__search').first().fill('1');
    await page.locator('.pf-pytorch-cudagraph__canvas-wrap').first().focus();
    await page.keyboard.press('w', {delay: 300});
    await page.waitForTimeout(1000);
    await page.screenshot({path: 'artifacts/screenshots/agentprof-ui-state-graph.png'});
  });

  // Scrolling, a tab that the assistant made, and reloading.
  checks['scrolling, assistant tabs and reloading'] = async () => {
    const scrolled = page => page.evaluate(() => {
      const top = row => {
        let view = row?.parentElement;
        while (view && !(/auto|scroll/.test(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight + 1)) view = view.parentElement;
        return view;
      };
      return [top([...document.querySelectorAll('.ap-page tr')].at(-1)), top([...document.querySelectorAll('.pf-track')].at(-1))]
        .map(view => view?.scrollTop ?? 0);
    });
    // The same rows are at the top. The distance scrolled can differ, as tracks
    // get their height when they are first shown.
    const sameScroll = (now, wanted, name) => {
      for (const view of ['overview', 'timeline']) {
        const [a, b] = [now, wanted].map(text => JSON.parse(text).scroll?.[view]);
        assert.equal(a?.row, b?.row, `${name}: ${view}`);
        assert.ok(a === undefined || Math.abs(a.top - b.top) <= 2, `${name}: ${view} is at ${a?.top}, not ${b?.top}`);
      }
    };
    const page = await openPage('#!/agentprof/tools?agentprof_example=comparison');
    await openEverything(page, 60);
    await button(page, 'Open timeline').click();
    await settle(page);
    await page.evaluate(() => {
      for (const node of window.app.trace.defaultWorkspace.flatTracks) if (node.hasChildren) node.expand();
      window.app.raf.scheduleFullRedraw();
    });
    await settle(page);
    await page.locator('.ap-page').hover();
    await page.mouse.wheel(0, 700);
    await page.locator('.pf-track').last().hover();
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(500);
    const before = await scrolled(page);
    assert.ok(before.every(top => top > 100), `Both views are scrolled: ${before}`);
    const saved = JSON.parse(await save(page));
    assert.ok(saved.scroll.overview && saved.scroll.timeline);

    // Also in a window of another size: the same row is at the top.
    const other = await openPage('#!/?agentprof_example=comparison');
    assert.deepEqual(await open(other, JSON.stringify(saved)), []);
    await settle(other);
    await other.waitForTimeout(1_000);
    sameScroll(await save(other), JSON.stringify(saved), 'After opening the state');
    await other.setViewportSize({width: 1300, height: 700});
    assert.deepEqual(await open(other, JSON.stringify(saved)), []);
    await settle(other);
    await other.waitForTimeout(1_000);
    assert.equal(JSON.parse(await save(other)).scroll.overview.row, saved.scroll.overview.row);

    // Definitions of tabs are saved. Their queries wait for a click, as someone
    // else can have written them.
    const store = saved.perfetto.store.find(({id}) => id === 'dev.agentprof.Views').state;
    store['agentprof.custom.tabs'] = [{id: 'calls', title: 'Calls by tool', icon: 'build', cards: [
      {id: 'counts', kind: 'table', title: 'Counts', defaultLimit: 2,
        sql: 'INCLUDE PERFETTO MODULE dev.agentprof.tools; SELECT name AS tool, COUNT(*) AS calls FROM dev_agentprof_tool_calls GROUP BY name'}]}];
    store['agentprof.custom.cards.calls.counts.sort'] = 'calls';
    store['agentprof.layout.route'] = '/agentprof/custom:calls';
    delete saved.scroll;
    assert.deepEqual(await open(other, JSON.stringify(saved)), []);
    await settle(other);
    await other.getByText('check them before you run them').waitFor();
    assert.ok(await other.getByText('GROUP BY name').isVisible());
    assert.equal(await other.locator('.ap-custom-card tbody tr').count(), 0);
    await other.getByRole('button', {name: 'Run query'}).click();
    await other.locator('.ap-custom-card').filter({hasText: 'Showing 2 of'}).waitFor();
    assert.equal(await other.locator('.ap-custom-card tbody tr').count(), 2);
    assert.equal(await other.locator('.ap-custom-card th[aria-sort="descending"]').count(), 1);
    assert.deepEqual(JSON.parse(await save(other)).perfetto.store, saved.perfetto.store);
    await other.context().close();

    // A trace of one's own keeps everything on reload. Closing it forgets.
    await page.goto('about:blank');
    await page.goto('http://127.0.0.1:10000/');
    await page.locator('input.trace_file').setInputFiles('examples/claude-coding/coding.pftrace');
    await settle(page);
    await tab(page, 'Turns');
    await openEverything(page, 5);
    await button(page, 'Open timeline').click();
    await settle(page);
    await page.locator('.ap-page').hover();
    await page.mouse.wheel(0, 400);
    await page.evaluate(() => {
      const {trace} = window.app;
      trace.defaultWorkspace.flatTracks.find(node => node.uri && !node.hasChildren).pin();
      window.app.raf.scheduleFullRedraw();
    });
    await page.waitForTimeout(500);
    const [seen, text] = [await seenOn(page), await save(page)];
    assert.ok(JSON.parse(text).scroll.overview);
    await page.reload();
    await settle(page);
    await page.waitForTimeout(1_500);
    assert.deepEqual(await seenOn(page), seen, 'The page looks the same after reloading');
    assert.equal(withoutScroll(await save(page)), withoutScroll(text));
    sameScroll(await save(page), text, 'After reloading');
    assert.ok(await page.evaluate(() => window.loadScreens) <= 1, 'Reloading loads once');
    await page.context().close();
  };

  // The front page links to moments in the examples.
  checks['front page links'] = async () => {
    const page = await (await browser.newContext({viewport: {width: 1440, height: 1000}})).newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:10000/');
    const links = page.locator('.ap-home__moments a');
    await links.first().waitFor();
    await page.screenshot({path: 'artifacts/screenshots/agentprof-moments.png', fullPage: true});
    assert.ok(await links.count() >= 2);
    const hrefs = await links.evaluateAll(links => links.map(link => link.getAttribute('href')));
    for (const readme of ['README.md', 'examples/glimmer/README.md', 'examples/sglang/README.md', 'examples/harness-comparison/README.md']) {
      hrefs.push(...((await readFile(readme, 'utf8')).match(/#!\/\?agentprof_example=\w+&example_state=[\w-]+/g) ?? []));
    }
    for (const href of hrefs) {
      const [, example, state] = /agentprof_example=(\w+)&example_state=([\w-]+)/.exec(href);
      const directory = {comparison: 'harness-comparison'}[example] ?? example;
      await readFile(`examples/${directory}/states/${state}.json`);
    }
    await links.last().click();
    await page.waitForFunction(() => window.app.trace && !window.app.isLoadingTrace && location.hash.includes('/viewer?'));
    await page.getByRole('button', {name: 'More options'}).click();
    await page.getByRole('button', {name: 'Save UI state'}).waitFor();
    await page.goto('about:blank');
    await page.goto('http://127.0.0.1:10000/');
    await page.getByRole('button', {name: 'Open Pi vs Claude Code example'}).click();
    await page.waitForFunction(() => window.app.trace && !window.app.isLoadingTrace && location.hash === '#!/agentprof?agentprof_example=comparison');
    await page.getByRole('button', {name: 'Clear baseline'}).waitFor();
    await page.locator('.ap-baseline-bar').filter({hasText: 'claude-code'}).waitFor();
    await page.locator('.ap-session-summary .ap-session-label').filter({hasText: 'codemode'}).waitFor();
    await page.context().close();
  };

  await runParallel(checks);
  assert.deepEqual(errors, []);
  console.log('PASS browser: UI state files');
} finally {
  await browser?.close();
  server?.kill();
}

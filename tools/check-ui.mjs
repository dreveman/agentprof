// SPDX-License-Identifier: Apache-2.0
// Exercise the built UI and its WASM Trace Processor in a real browser.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir, readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(resolve('third_party/src/perfetto/ui/package.json'));
const {chromium} = require('@playwright/test');
const server = process.argv.includes('--existing-server') ? undefined : spawn('python3', ['-m', 'http.server', '10000', '--bind', '127.0.0.1',
  '--directory', resolve('third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
let browser;
let page;
try {
  for (let i = 0; i < 50; i++) {
    if (server && server.exitCode !== null) throw new Error('Test server failed; check whether port 10000 is occupied');
    try { if ((await fetch('http://127.0.0.1:10000/')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({headless: true});
  page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:10000/');
  const cookieButton = page.getByText('OK', {exact: true});
  if (await cookieButton.isVisible()) await cookieButton.click();
  const home = () => page.getByRole('heading', {name: 'See where your agent spends its time.', exact: true});
  const assertFavicon = async () => {
    await page.waitForFunction(() => document.querySelector('#favicon')?.getAttribute('href')?.endsWith('/assets/agentprof-icon.svg'));
    const icon = page.locator('#favicon');
    assert.equal(await icon.getAttribute('type'), 'image/svg+xml');
    const response = await page.request.get(await icon.getAttribute('href'));
    assert.ok(response.ok());
    assert.match(response.headers()['content-type'], /image\/svg\+xml/);
    assert.equal(await response.text(), await readFile('third_party/overlays/perfetto/ui/src/assets/agentprof-icon.svg', 'utf8'));
  };
  const openPopup = () => page.locator('.pf-popup:not(.pf-popup--closing)');
  const more = () => page.getByRole('button', {name: 'More options', exact: true}).click();
  const action = async name => {
    const direct = page.locator(`.ap-navigation-actions > button[aria-label="${name}"]`);
    if (await direct.isVisible()) return direct.click();
    await more();
    return openPopup().locator(`.pf-menu-item[aria-label="${name}"]`).click();
  };
  const nav = () => page.getByRole('navigation', {name: 'Main navigation'});
  // Check the actual hit target and visual state, not just an icon on a child.
  const checkDisclosure = async (row, expanded = false) => {
    const state = String(expanded);
    await row.locator(`.ap-disclosure-toggle[aria-expanded="${state}"]`).first().waitFor();
    assert.equal(await row.getAttribute('data-row-action'), expanded ? 'expanded' : 'collapsed');
    const icon = await row.locator('.ap-disclosure-toggle .pf-left-icon').first().textContent();
    assert.equal(icon, expanded ? 'expand_more' : 'chevron_right');
    await page.mouse.move(0, 0);
    const normal = await row.evaluate(el => getComputedStyle(el).backgroundColor);
    await row.hover();
    const hover = await row.evaluate(el => [getComputedStyle(el).cursor, getComputedStyle(el).backgroundColor]);
    assert.equal(hover[0], 'pointer');
    assert.notEqual(hover[1], normal);
  };
  const assertMainThreads = async expectedCount => {
    const result = await page.evaluate(async () => {
      const trace = window.app.trace;
      const captures = await trace.engine.query("SELECT track_id, utid FROM dev_agentprof_slices WHERE name IN ('profile (1)', 'prompt', 'attempt', 'turn')");
      const ids = [];
      for (const it = captures.iter({}); it.valid(); it.next())
        ids.push({id: Number(it.get('track_id')), utid: Number(it.get('utid'))});
      const captureUtids = new Set(ids.map(c => c.utid));
      const rows = trace.currentWorkspace.flatTracks.flatMap(node => {
        const track = node.uri && trace.tracks.getTrack(node.uri);
        return track?.tags?.utid === undefined || !captureUtids.has(track.tags.utid) || !track.tags.trackIds?.length ? [] : [{name: node.name, uri: node.uri,
          utid: track.tags.utid, trackIds: track.tags.trackIds}];
      });
      return {rows, ids};
    });
    assert.equal(result.rows.length, expectedCount, 'One native main-thread row per OS thread');
    assert.equal(new Set(result.rows.map(row => row.utid)).size, expectedCount);
    for (const row of result.rows) {
      assert.match(row.name, /^pi \d+$/);
      assert.ok(!row.uri.startsWith('dev.agentprof.Agentprof/'), 'Use the native thread renderer');
    }
    for (const capture of result.ids) assert.equal(result.rows.filter(row =>
      row.utid === capture.utid && row.trackIds.includes(capture.id)).length, 1,
      'Every capture and agent span must appear on exactly one main-thread row');
  };
  const assertTokenCounters = async expectedCount => {
    const counters = await page.evaluate(async () => {
      const trace = window.app.trace;
      const result = await trace.engine.query(`
        SELECT t.id, t.capture_id, cap.label, t.display_name AS name, COUNT(*) AS samples
        FROM dev_agentprof_counter_tracks t JOIN counter c ON c.track_id = t.id
        LEFT JOIN dev_agentprof_captures cap ON cap.capture_id = t.capture_id
        WHERE t.name IN ('llm.tokens.input', 'llm.tokens.output',
          'llm.context.estimated_tokens', 'llm.context.window_tokens')
        GROUP BY t.id ORDER BY t.id`);
      const recorded = [];
      for (const it = result.iter({}); it.valid(); it.next()) {
        recorded.push({id: Number(it.get('id')), capture: Number(it.get('capture_id')),
          label: it.get('label'), name: it.get('name'), samples: Number(it.get('samples'))});
      }
      const visible = [];
      const visit = (parent, captureLabel) => {
        if (/^(?:Session|Subagent session) /.test(parent.name ?? ''))
          captureLabel = parent.name.replace(/^(?:Session|Subagent session) /, '');
        for (const node of parent.children) {
          if (recorded.some(counter => counter.name === node.name)) {
            const track = trace.tracks.getTrack(node.uri);
            visible.push({id: track?.tags?.trackIds?.[0], captureLabel, name: node.name});
          }
          visit(node, captureLabel);
        }
      };
      visit(trace.currentWorkspace);
      return {recorded, visible: visible.sort((a, b) => a.id - b.id)};
    });
    assert.equal(counters.recorded.length, expectedCount);
    assert.ok(counters.recorded.every(counter => counter.samples > 0));
    assert.equal(counters.visible.length, counters.recorded.length,
      'Every sampled token counter appears once');
    for (const [index, visible] of counters.visible.entries()) {
      const recorded = counters.recorded[index];
      assert.equal(visible.id, recorded.id);
      assert.equal(visible.name, recorded.name);
      if (visible.captureLabel !== undefined) assert.equal(visible.captureLabel, recorded.label,
        'Shared-process counters appear under their own capture');
    }
  };
  const assertTopbarFits = async () => {
    await page.waitForTimeout(300); // Allow responsive transitions and ResizeObserver to settle.
    const boxes = await page.locator('.pf-topbar').evaluate(el => {
      const rect = node => {
        const r = node.getBoundingClientRect();
        return {left: r.left, right: r.right, top: r.top, bottom: r.bottom};
      };
      return {width: window.innerWidth, regions: [...el.children].map(rect),
        controls: [...el.querySelectorAll('.ap-navigation > *, .ap-navigation-actions > *')].map(rect)};
    });
    for (const r of [...boxes.regions, ...boxes.controls]) {
      assert.ok(r.left >= 0 && r.right <= boxes.width, 'Top bar extends outside the viewport');
    }
    const search = boxes.regions[1];
    for (const control of boxes.controls) {
      assert.ok(control.right <= search.left || control.left >= search.right ||
        control.bottom <= search.top || control.top >= search.bottom, 'A control overlaps search');
    }
    if (boxes.width > 720) {
      assert.ok(Math.abs((search.left + search.right) / 2 - boxes.width / 2) < 1, 'Search is not centered');
    } else {
      assert.equal(Math.round(search.right - search.left), 32, 'Phone search collapses to a 32px icon button when idle');
    }
    for (const [i, a] of boxes.regions.entries()) for (const b of boxes.regions.slice(i + 1)) {
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
        'Top bar controls overlap');
    }
  };
  await home().waitFor();
  await assertFavicon();
  assert.equal(await page.title(), 'Agent Profiler');
  assert.equal(await page.locator('.ap-home h1').evaluate(el => getComputedStyle(el).fontSize), '36px');
  assert.equal(await page.locator('.pf-omnibox input').evaluate(el => getComputedStyle(el).fontSize), '12px');
  assert.equal(await page.locator('.pf-sidebar').count(), 0);
  assert.equal(await nav().getByRole('button', {name: 'Overview', exact: true}).count(), 0);
  assert.equal(await page.locator('.ap-navigation-actions > button').count(), 1,
    'Home top bar shows only More options on the right');
  await action('Dark mode');
  await page.screenshot({path: 'artifacts/screenshots/agentprof-home-dark.png'});
  await more();
  assert.equal(await openPopup().locator('.pf-menu-item[aria-label="Dark mode"]').getAttribute('aria-checked'), 'true');
  assert.equal(await openPopup().locator('.pf-menu-item[aria-label="Docs"]').count(), 1);
  assert.equal(await openPopup().locator('.pf-menu-item[aria-label="Report a bug"]').count(), 1);
  assert.equal(await openPopup().locator('.pf-menu-item[aria-label="GitHub"]').count(), 0);
  await openPopup().locator('.pf-menu-item[aria-label="Dark mode"]').click();
  const footerLinks = await page.locator('.ap-home__footer a').evaluateAll(links =>
    links.map(a => [a.textContent?.trim(), a.getAttribute('href')]));
  assert.deepEqual(footerLinks, [
    ['Agent Profiler', 'https://agentprof.dev'],
    ['Docs', 'https://agentprof.dev/docs/'],
    ['GitHub', 'https://github.com/dreveman/agentprof'],
    ['Built on Perfetto', 'https://perfetto.dev'],
  ]);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-home.png'});
  for (const width of [1440, 1350, 1280, 1100, 1000, 900, 760, 390]) {
    await page.setViewportSize({width, height: 900});
    await assertTopbarFits();
    assert.equal(await page.locator('.ap-home').evaluate(el => el.scrollWidth > el.clientWidth), false);
  }
  // Verify phone search expands across the top bar when focused and collapses on blur.
  await page.locator('.pf-omnibox input').click();
  await page.waitForFunction(() => {
    const box = document.querySelector('.pf-topbar > .pf-omnibox');
    return box && box.getBoundingClientRect().width > 340;
  });
  assert.equal(await page.locator('.pf-omnibox input').evaluate(el => getComputedStyle(el).opacity), '1');
  await page.locator('.ap-home h1').click();
  await page.waitForFunction(() => {
    const box = document.querySelector('.pf-topbar > .pf-omnibox');
    return box && Math.round(box.getBoundingClientRect().width) === 32;
  });
  await page.screenshot({path: 'artifacts/screenshots/agentprof-home-narrow.png'});
  const recordingAgent = page.getByRole('group', {name: 'Recording agent'});
  assert.deepEqual(await recordingAgent.getByRole('button').allTextContents(), ['Pi', 'Claude Code', 'Codex', 'Muse Code', 'Antigravity']);
  assert.equal(await recordingAgent.getByRole('button', {name: 'Pi', exact: true}).getAttribute('aria-pressed'), 'true');
  await page.getByText('pi --tracing', {exact: true}).waitFor();
  assert.deepEqual(await page.locator('.ap-home__example-title').allTextContents(),
    ['Open end-to-end inference example', 'Open Pi vs Claude Code example']);
  // Tabs carry their harness logo; examples show who was recorded and the GPU vendor.
  const logos = scope => scope.locator('[data-harness], [data-vendor]').evaluateAll(icons => icons
    .map(icon => icon.querySelector('svg') && (icon.dataset.harness ?? icon.dataset.vendor)));
  assert.deepEqual(await logos(recordingAgent), ['pi', 'claude', 'codex', 'muse', 'antigravity']);
  assert.deepEqual(await logos(page.locator('.ap-home__example').nth(0)), ['pi', 'nvidia']);
  assert.deepEqual(await logos(page.locator('.ap-home__example').nth(1)), ['pi', 'claude']);
  await recordingAgent.getByRole('button', {name: 'Claude Code', exact: true}).click();
  await page.getByText('claude plugin install agentprof@agentprof', {exact: true}).waitFor();
  assert.deepEqual(await logos(page.locator('.ap-home__example')), ['claude']);
  assert.equal(await recordingAgent.getByRole('button', {name: 'Claude Code', exact: true}).getAttribute('aria-pressed'), 'true');
  assert.equal(await recordingAgent.getByRole('button', {name: 'Pi', exact: true}).getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await page.locator('.ap-home__example-title').allTextContents(), ['Open Claude Code example']);
  const recordStep = page.locator('.ap-home__step').filter({has: page.getByRole('heading', {name: 'Record your agent', exact: true})});
  assert.match(await recordStep.innerText(), /Start Claude normally/);
  assert.equal(await recordStep.locator('code').first().innerText(), 'claude');
  assert.match(await recordStep.getByRole('link', {name: 'Claude Code recording guide'}).getAttribute('href'), /packages\/claude-tracing\/README\.md$/);
  for (const width of [390, 760, 1440]) {
    await page.setViewportSize({width, height: 1000});
    assert.equal(await page.locator('.ap-home').evaluate(el => el.scrollWidth > el.clientWidth), false);
    for (const command of await page.locator('.ap-home__command').all()) {
      assert.equal(await command.evaluate(el => el.scrollWidth > el.clientWidth), false,
        'Recording commands must wrap without horizontal scrolling');
    }
    await page.screenshot({path: `artifacts/screenshots/agentprof-home-claude-${width}.png`});
  }
  await action('Dark mode');
  await recordingAgent.getByRole('button', {name: 'Claude Code', exact: true}).click();
  await page.getByText('claude plugin install agentprof@agentprof', {exact: true}).waitFor();
  await page.screenshot({path: 'artifacts/screenshots/agentprof-home-claude-dark.png'});
  await action('Dark mode');
  await recordingAgent.getByRole('button', {name: 'Codex', exact: true}).click();
  await page.getByText('codex plugin add agentprof@agentprof', {exact: true}).waitFor();
  await recordStep.getByRole('link', {name: 'Codex recording guide'}).waitFor();
  assert.match(await recordStep.innerText(), /Start Codex normally/);
  assert.equal(await recordStep.locator('code').first().innerText(), 'codex');
  assert.deepEqual(await page.locator('.ap-home__example-title').allTextContents(), ['Open Codex example']);
  await recordingAgent.getByRole('button', {name: 'Muse Code', exact: true}).click();
  await page.getByText('muse plugins install agentprof@agentprof', {exact: true}).waitFor();
  assert.equal(await recordStep.locator('code').first().innerText(), 'muse');
  await recordingAgent.getByRole('button', {name: 'Antigravity', exact: true}).click();
  await page.getByText('agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing', {exact: true}).waitFor();
  assert.match(await recordStep.getByRole('link', {name: 'Antigravity recording guide'}).getAttribute('href'), /packages\/agy-tracing\/README\.md$/);
  assert.equal(await recordStep.locator('code').first().innerText(), 'agy');
  assert.deepEqual(await page.locator('.ap-home__example-title').allTextContents(), ['Open Antigravity example']);
  assert.deepEqual(await logos(page.locator('.ap-home__example')), ['antigravity']);
  await page.setViewportSize({width: 390, height: 1000});
  assert.equal(await page.locator('.ap-home').evaluate(el => el.scrollWidth > el.clientWidth), false);
  await recordingAgent.getByRole('button', {name: 'Pi', exact: true}).click();
  await page.getByText('pi --tracing', {exact: true}).waitFor();
  await page.setViewportSize({width: 1440, height: 1000});
  for (const [agent, route, traceName, harness, model] of [
    ['Claude Code', 'claude', 'claude-code-coding', 'claude-code', 'claude-haiku-5-5'],
    ['Codex', 'codex', 'codex-coding', 'codex', 'gpt-6.1-sol'],
    ['Muse Code', 'muse', 'muse-code-coding', 'muse', 'muse-ember-1.1'],
    ['Antigravity', 'antigravity', 'antigravity-coding', 'antigravity', 'gemini-4-neon-low'],
  ]) {
    await recordingAgent.getByRole('button', {name: agent, exact: true}).click();
    await page.locator('.ap-home__example').filter({has: page.getByText(`Open ${agent} example`, {exact: true})}).click();
    await page.waitForURL(new RegExp(`agentprof_example=${route}`));
    await page.locator('.ap-banner').filter({hasText: `Recording ${traceName}`}).waitFor({timeout: 60000});
    await page.locator('.ap-session-summary tbody tr').waitFor();
    assert.equal(await page.locator('.ap-session-summary tbody tr').count(), 1);
    assert.equal(await page.locator('.ap-session-summary .ap-model-name').innerText(), model);
    const recordedHarness = await page.evaluate(async () => {
      const result = await window.app.trace.engine.query('SELECT DISTINCT harness FROM dev_agentprof_capture_runs');
      return result.iter({}).get('harness');
    });
    assert.equal(recordedHarness, harness);
    await page.reload();
    await page.locator('.ap-banner').filter({hasText: `Recording ${traceName}`}).waitFor({timeout: 60000});
    await page.locator('.ap-session-summary tbody tr').waitFor();
    await page.screenshot({path: `artifacts/screenshots/agentprof-${route}-example.png`});
    await page.getByRole('heading', {name: 'What filled the context?', exact: true}).waitFor();
    await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Context', {exact: true}).click();
    await page.locator('.ap-context-chart polygon').first().waitFor();
    assert.ok(await page.locator('.ap-context-category').count() > 0, `${agent} example includes context composition`);
    await page.locator('.ap-context-cache__chart').waitFor();
    assert.ok(await page.locator('.ap-context-cache__bar').count() > 0, `${agent} example shows prompt cache reuse strip`);
    if (agent === 'Claude Code') {
      assert.equal(await page.locator('.ap-context-linked-cache').count(), 0,
        'Claude telemetry snapshots have no deterministic response link');
    } else {
      await page.locator('.ap-context-linked-cache').waitFor();
    }
    await page.screenshot({path: `artifacts/screenshots/agentprof-${route}-context.png`});
    await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
    if (agent === 'Claude Code') {
      await page.getByRole('heading', {name: 'How did the host and processes perform?', exact: true}).waitFor();
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
      await page.getByRole('columnheader', {name: 'CPU time', exact: true}).waitFor();
      await page.getByRole('columnheader', {name: 'Child processes', exact: true}).waitFor();
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Turns', {exact: true}).click();
      await page.getByRole('button', {name: /^Expand turn /}).first().click();
      await page.locator('.ap-turn-system').first().waitFor();
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Sessions', {exact: true}).click();
      await page.locator('.ap-session-row').first().click();
      await page.getByText('Peak tree RSS', {exact: true}).waitFor();
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('System', {exact: true}).click();
      await page.getByRole('heading', {name: 'Companion system overview', exact: true}).waitFor();
      await page.getByRole('heading', {name: 'Harness and spawned processes', exact: true}).waitFor();
      await page.getByRole('heading', {name: 'Hot threads', exact: true}).waitFor();
      await page.getByRole('heading', {name: 'Tool system activity', exact: true}).waitFor();
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
    }
    if (agent === 'Muse Code') {
      const manifest = JSON.parse(await readFile('examples/muse-coding/recording.json', 'utf8'));
      if (manifest.unavailableChildren > 0) await page.getByText(`${manifest.unavailableChildren} child sessions have no retained recording. Their model work and token usage are unavailable.`, {exact: true}).waitFor();
      const captures = await page.evaluate(async () => {
        const result = await window.app.trace.engine.query('SELECT COUNT(*) AS n FROM dev_agentprof_capture_runs');
        return Number(result.iter({}).get('n'));
      });
      assert.equal(captures, manifest.recordings.length);
    }
    if (agent === 'Codex') {
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
      await page.locator('.ap-script-row').first().waitFor();
      const manifest = JSON.parse(await readFile('examples/codex-coding/recording.json', 'utf8'));
      assert.equal(await page.locator('.ap-script-row').count(), manifest.recording.scripts);
      await page.getByRole('button', {name: 'Expand script', exact: true}).first().click();
      await page.locator('.ap-script-expanded tbody tr').first().waitFor();
      await page.locator('.ap-script-expanded .ap-table-link').first().click();
      await page.waitForURL(/#!\/viewer.*agentprof_example=codex/);
      await page.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
    }
    await more();
    await page.getByRole('button', {name: 'Close recording', exact: true}).click();
    await home().waitFor();
  }
  await more();
  await page.getByRole('button', {name: 'Open inference serving example'}).click();
  await page.waitForURL(/#!\/pytorch.*agentprof_example=sglang/);
  await page.getByText('scheduler.run_batch', {exact: true}).first().waitFor();
  await page.reload();
  await page.getByText('scheduler.process_batch_result', {exact: true}).first().waitFor();
  // The profiler can render before startup finishes restoring the example route.
  await page.waitForFunction(() => !window.app.isLoadingTrace && location.hash.includes('agentprof_example=sglang'));
  await more();
  await page.getByRole('button', {name: 'Close recording', exact: true}).click();
  await home().waitFor();
  await page.waitForFunction(() => !window.app.trace && !location.hash.includes('agentprof_example='));
  assert.equal(await page.getByRole('button', {name: 'Open Pi comparison example'}).count(), 0);
  await more();
  await page.getByRole('button', {name: 'Open workflow example'}).click();
  await page.getByRole('heading', {name: 'What your trace says about agent activity'}).waitFor({timeout: 60000});
  await page.waitForURL(/agentprof_example=1/);
  const exampleCard = page.locator('.ap-card').filter({has: page.getByRole('heading',
    {name: 'What happened in this profile?', exact: true})});
  await exampleCard.locator('.ap-model-name').filter({hasText: 'claude-opus-5-6'}).waitFor();
  assert.deepEqual(await exampleCard.locator('.ap-model-name').allTextContents(), ['claude-opus-5-6']);
  assert.equal(await exampleCard.locator('tbody tr').count(), 1);
  const descriptionLines = await exampleCard.locator('p.ap-muted').first().evaluate(el =>
    el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight));
  assert.ok(descriptionLines < 1.5, 'Card description uses the available width');
  for (const width of [1440, 1350, 1280, 1201, 1200, 1100, 1000, 900, 760, 390]) {
    await page.setViewportSize({width, height: 1000});
    const overflow = await page.locator('.ap-page').evaluate(el => ({
      page: el.scrollWidth - el.clientWidth,
      tables: [...el.querySelectorAll('.ap-table-scroll')].map(table =>
        table.scrollWidth - table.clientWidth),
    }));
    assert.ok(overflow.page <= 1 && overflow.tables.every(extra => extra <= 1),
      `Overview has no horizontal overflow at ${width}px: ${JSON.stringify(overflow)}`);
  }
  for (const width of [390, 1201, 1440]) {
    await page.setViewportSize({width, height: 1000});
    for (const [tab, heading] of [
      ['Turns', 'Turns'],
      ['Tools', 'Tool summary'],
      ['Sessions', 'Captured sessions'],
    ]) {
      await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText(tab, {exact: true}).click();
      await page.getByRole('heading', {name: heading, exact: true}).waitFor();
      const overflow = await page.locator('.ap-page').evaluate(el => ({
        page: el.scrollWidth - el.clientWidth,
        tables: [...el.querySelectorAll('.ap-table-scroll')].map(table =>
          table.scrollWidth - table.clientWidth),
      }));
      assert.ok(overflow.page <= 1 && overflow.tables.every(extra => extra <= 1),
        `${tab} has no horizontal overflow at ${width}px: ${JSON.stringify(overflow)}`);
      if (tab === 'Turns') {
        await page.waitForFunction(() => document.querySelector('.ap-turn') || document.querySelector('.ap-recorded-responses'));
        if (await page.locator('.ap-turn').count()) {
          const expand = page.getByRole('button', {name: /^Expand turn /}).first();
          if (await expand.count()) await expand.click();
          await page.locator('.ap-turn-details').first().waitFor();
        } else {
          await page.locator('.ap-recorded-responses tbody tr').first().waitFor();
        }
        assert.equal(await page.locator('.ap-page').evaluate(el => el.scrollWidth > el.clientWidth), false);
      }
    }
  }
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
  await page.setViewportSize({width: 1440, height: 1000});
  await page.screenshot({path: 'artifacts/screenshots/agentprof-example-overview.png'});
  await page.reload();
  await assertFavicon();
  await exampleCard.locator('.ap-model-name').filter({hasText: 'claude-opus-5-6'}).waitFor({timeout: 60000});
  assert.equal(await exampleCard.locator('tbody tr').count(), 1);
  await page.getByRole('navigation', {name: 'Main navigation'})
    .getByRole('link', {name: 'Agent Profiler home', exact: true}).click();
  await home().waitFor();
  await more();
  await page.getByRole('button', {name: 'Open workflow example'}).click();
  const overview = () => page.getByRole('heading', {name: 'What your trace says about agent activity'});
  // The overview can render in the split pane before the imported trace's
  // initial route replaces the previous URL. A tab click then gets reset.
  const waitForImportRoute = () => page.waitForFunction(() => {
    const {trace, isLoadingTrace} = window.app;
    const key = new URLSearchParams(location.hash.split('?')[1] ?? '').get('local_cache_key');
    return !isLoadingTrace && trace && key === trace.traceInfo.uuid;
  }, undefined, {timeout: 60000});
  await overview().waitFor({timeout: 60000});
  await page.waitForURL(/agentprof_example=1/);
  assert.equal(await nav().getByRole('button', {name: 'Overview', exact: true}).getAttribute('aria-pressed'), 'true');
  await action('Timeline');
  await page.waitForURL(/#!\/viewer.*agentprof_example=1/);
  await page.locator('.ap-navigation-actions > button[aria-label="Timeline"][aria-pressed="true"]').waitFor();
  const tools = await page.evaluate(async () => {
    const trace = window.app.trace;
    const nodes = trace.currentWorkspace.flatTracks;
    const tools = nodes.filter(n => n.name === 'Tools').map(n => ({uri: n.uri,
      ids: trace.tracks.getTrack(n.uri).tags.trackIds}));
    const result = await trace.engine.query("SELECT DISTINCT track_id FROM dev_agentprof_slices WHERE kind='tool-execution'");
    const ids = [];
    for (const it = result.iter({}); it.valid(); it.next()) ids.push(Number(it.get('track_id')));
    return {tools, ids, names: nodes.map(n => n.name)};
  });
  assert.equal(tools.tools.length, 4, 'One tools row per process capture');
  assert.ok(tools.tools.every(t => t.uri.startsWith('/track_event_')), 'Use native merged tool renderers');
  assert.ok(tools.tools.some(t => t.ids.length > 1), 'Parallel tools share a visual row');
  assert.ok(tools.names.every(name => !/^(tools\.lane\.|workflow\.child\.)/.test(name)));
  for (const id of tools.ids) assert.equal(tools.tools.filter(t => t.ids.includes(id)).length, 1);
  const initialGroups = await page.evaluate(() => window.app.trace.currentWorkspace.children
    .filter(n => n.subtitle?.includes('session:'))
    .map(n => ({subtitle: n.subtitle, collapsed: n.collapsed})));
  assert.equal(initialGroups.filter(n => n.collapsed).length, 3, 'Subagent processes start collapsed');
  assert.equal(initialGroups.filter(n => !n.collapsed).length, 1, 'The parent process starts expanded');
  const diagnostics = await page.evaluate(() => window.app.trace.currentWorkspace.flatTracks
    .filter(n => !n.uri && (n.name === 'Runtime' || n.name === 'Tracing'))
    .map(n => ({name: n.name, collapsed: n.collapsed, children: n.children.map(c => c.name)})));
  assert.equal(diagnostics.length, 8, 'Each process capture has its own diagnostic groups');
  assert.ok(diagnostics.every(n => n.collapsed), 'Diagnostic groups start collapsed');
  for (const group of diagnostics) assert.deepEqual(group.children.sort(), group.name === 'Runtime'
    ? ['CPU time (interval)', 'JS heap', 'Resident memory'] : ['Dropped events', 'Lane overflows', 'Queue depth']);
  assert.ok(['Requests', 'Responses', 'Tools', 'Input tokens', 'Output tokens',
    'Context size', 'Context window']
    .every(name => tools.names.includes(name)), 'Readable track names are used throughout');
  assert.ok(!tools.names.includes('Agent'), 'No separate Agent track');
  const focusedLayout = await page.evaluate(() => window.app.trace.currentWorkspace.children
    .filter(n => n.subtitle?.includes('session:'))
    .map(n => n.children.map(c => ({name: c.name, collapsed: c.collapsed, children: c.children.map(t => t.name)}))));
  for (const tracks of focusedLayout) {
    assert.ok(tracks.some(t => /^pi \d+$/.test(t.name)), 'Main Pi thread is directly under its process');
    assert.ok(tracks.some(t => t.name === 'Requests'), 'Request track is directly under its process');
    assert.ok(['Responses', 'Tools', 'Context size', 'Context window',
      'Token usage', 'Runtime', 'Tracing'].every(name => tracks.some(t => t.name === name)));
    assert.ok(!tracks.some(t => t.name === 'Agent' || t.name === 'Details'));
    assert.ok(tracks.filter(t => ['Token usage', 'Context', 'Runtime', 'Tracing'].includes(t.name)).every(t => t.collapsed));
    assert.deepEqual(tracks.find(t => t.name === 'Token usage').children, ['Cost (USD)', 'Input tokens', 'Output tokens']);
  }
  await page.screenshot({path: 'artifacts/screenshots/agentprof-focused-timeline.png'});
  // Delegation uses native flows between processes within this one recording.
  const delegation = await page.evaluate(async () => {
    const trace = window.app.trace;
    const result = await trace.engine.query(`SELECT f.slice_out, f.slice_in FROM flow f
      JOIN slice src ON src.id=f.slice_out JOIN slice dst ON dst.id=f.slice_in
      WHERE src.name='subagent' AND dst.name='prompt-input'`);
    const links = [];
    for (const it = result.iter({}); it.valid(); it.next()) links.push({source: Number(it.get('slice_out')), target: Number(it.get('slice_in'))});
    if (links.length !== 3) throw new Error(`Expected 3 delegation flows, found ${links.length}`);
    await trace.selection.selectSqlEvent('slice', links[0].source);
    return links[0];
  });
  await page.waitForFunction(async link => {
    const trace = window.app.trace;
    const selection = trace.selection.selection;
    if (selection.kind !== 'track_event') return false;
    if (selection.eventId === link.target) return true;
    if (selection.eventId !== link.source) throw new Error('Flow navigation selected an unexpected slice');
    await trace.commands.runCommand('dev.perfetto.MoveNextFlow');
    return false;
  }, delegation);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-delegation-flow.png'});
  await page.waitForFunction(() => {
    const trace = window.app.trace;
    const selection = trace.selection.selection;
    if (selection.kind !== 'track_event') return false;
    const node = trace.currentWorkspace.flatTracks.find(t => t.uri === selection.trackUri);
    if (!node) return false;
    for (let parent = node.parent; parent; parent = parent.parent) if (parent.collapsed) return false;
    return true;
  });

  // Area selection must expose the existing Flow Events panel for our tracks.
  const expectedFlows = await page.evaluate(async () => {
    const trace = window.app.trace;
    const uris = new Set(trace.currentWorkspace.flatTracks.map(t => t.uri));
    const tracks = trace.tracks.getAllTracks().filter(t => uris.has(t.uri) && t.renderer.rootTableName === 'slice');
    if (!tracks.length || tracks.some(t => t.renderer.rootTableName !== 'slice'))
      throw new Error('Agent tracks must identify their root SQL table for area flows');
    trace.selection.selectArea({start: trace.traceInfo.start, end: trace.traceInfo.end,
      trackUris: tracks.map(t => t.uri)});
    const result = await trace.engine.query('SELECT COUNT(*) AS count FROM flow');
    return Number(result.iter({}).get('count'));
  });
  assert.ok(expectedFlows > 0);
  await page.getByText('Flow Events', {exact: true}).click();
  const flowGrid = page.locator('.pf-grid').filter({has: page.getByText('Flow Category', {exact: true})});
  assert.equal(await flowGrid.locator('.pf-grid-cell').nth(1).textContent(), String(expectedFlows));
  const showAll = flowGrid.locator('label.pf-checkbox').first();
  await showAll.click();
  assert.ok(await showAll.locator('input').isChecked());
  await page.screenshot({path: 'artifacts/screenshots/agentprof-flow-events.png'});
  await showAll.click();
  assert.ok(!await showAll.locator('input').isChecked());
  await page.evaluate(() => window.app.trace.selection.clearSelection());
  await action('Timeline');
  await overview().waitFor();
  await nav().getByRole('link', {name: 'Agent Profiler home', exact: true}).click();
  await home().waitFor();
  assert.equal(await page.locator('.pf-page-split__primary').isVisible(), false,
    'Welcome page never shows alongside a split primary pane');
  assert.equal(await page.locator('.pf-page-split__secondary').evaluate(el => Math.round(el.getBoundingClientRect().width)), 1440);
  await nav().getByRole('button', {name: 'Overview', exact: true}).click();
  await overview().waitFor();
  await page.reload();
  await overview().waitFor({timeout: 60000});
  const runSummary = page.locator('.ap-card').filter({has: page.getByRole('heading', {name: 'What happened in this profile?', exact: true})});
  await runSummary.locator('.ap-headline-label').nth(3).waitFor();
  assert.deepEqual(await runSummary.locator('.ap-headline-label').allTextContents(),
    ['TOKENS/S', 'WALL WINDOW', 'MODEL BUSY', 'PEAK RESPONSES', 'TOTAL COST']);
  const recorded = JSON.parse(await readFile('examples/pi-opus-5/recording.json', 'utf8'));
  assert.equal(await runSummary.locator('.ap-headline-metric').nth(3).locator('strong').textContent(), String(recorded.workflow.peakResponses));
  const assertRecordedRuns = async recordings => {
    const childIds = recordings.some(r => r.sessionId === recorded.workflow.parentSessionId)
      ? new Set(recorded.workflow.children.map(c => c.sessionId)) : new Set();
    const roots = recordings.filter(r => !childIds.has(r.sessionId)).map(r => {
      const family = r.sessionId === recorded.workflow.parentSessionId
        ? recordings.filter(c => c.sessionId === r.sessionId || childIds.has(c.sessionId)) : [r];
      const totals = {...r};
      for (const key of ['inputTokens', 'outputTokens', 'responses', 'toolCalls'])
        totals[key] = family.reduce((sum, c) => sum + c[key], 0);
      return totals;
    });
    const sessionPrompts = await page.evaluate(async () => {
      const result = await window.app.trace.engine.query(`
        INCLUDE PERFETTO MODULE dev.agentprof.sessions;
        SELECT session, prompt_tokens, cache_read_tokens FROM dev_agentprof_root_sessions`);
      const values = {};
      for (const it = result.iter({}); it.valid(); it.next()) {
        values[it.get('session')] = {
          promptTokens: Number(it.get('prompt_tokens')),
          cacheReadTokens: Number(it.get('cache_read_tokens')),
        };
      }
      return values;
    });
    for (const r of roots) {
      const row = runSummary.locator('tbody tr').filter({has: page.locator('td:nth-child(6)').filter({hasText: new RegExp(`^${r.outputTokens.toLocaleString('en-US')}$`)})});
      await row.waitFor();
      // Clock analysis can finish after the session totals appear.
      await row.locator('.ap-spark').waitFor();
      const cells = await row.locator('td').allTextContents();
      assert.equal(await row.getByRole('img', {name: 'Pi', exact: true}).count(), 1);
      assert.equal(await row.locator('.ap-prompt-link .pf-button__label').textContent(),
        'Fix summarizeIntervals in intervals.mjs...');
      assert.equal(await row.getByRole('button', {name: /^Open prompt:/}).count(), 1);
      assert.equal(cells[1], r.model + r.provider);
      assert.deepEqual(cells.slice(3, 6), [
        sessionPrompts[r.sessionId].promptTokens.toLocaleString('en-US'),
        sessionPrompts[r.sessionId].cacheReadTokens.toLocaleString('en-US'),
        r.outputTokens.toLocaleString('en-US'),
      ]);
      assert.match(cells[6], /^\$\d/);
      assert.ok(Number(cells[7]) > 0);
      assert.ok(parseFloat(cells[8]) > 0);
      assert.match(cells[9], / s$/);
      assert.match(cells[10], /^\d+\.\d%$/);
      assert.equal(await row.locator('.ap-spark__bar').count(), 48);
      const barWidths = await row.locator('.ap-cellbar--stacked .ap-cellbar__track')
        .evaluateAll(tracks => tracks.map(track => track.getBoundingClientRect().width));
      assert.equal(barWidths.length, 2);
      assert.ok(Math.abs(barWidths[0] - barWidths[1]) < 0.5);
      assert.ok(barWidths[0] < 120);
      assert.equal(await row.locator('.ap-cellbar--stacked .ap-cellbar__pct:first-child').count(), 2);
      assert.equal(cells.length, 11);
    }
    assert.equal(await runSummary.locator('tbody tr').count(), roots.length);
    assert.equal(await runSummary.getByRole('columnheader', {name: 'Session', exact: true}).count(), 1);
    for (const name of ['Capture', 'Provider', 'Effort', 'Peak responses', 'Turns',
      'Tool calls', 'Incomplete operations', 'Model responses', 'Peak context', 'Max context window']) {
      assert.equal(await runSummary.getByRole('columnheader', {name, exact: true}).count(), 0);
    }
    const starts = await page.evaluate(async () => {
      const result = await window.app.trace.engine.query('SELECT session, CAST(MIN(ts) AS TEXT) AS start_ns FROM dev_agentprof_slices GROUP BY capture_id, session');
      const values = {};
      for (const it = result.iter({}); it.valid(); it.next()) values[it.get('session')] = it.get('start_ns');
      return values;
    });
    for (const r of recordings) assert.ok(Math.abs(Number(starts[r.sessionId]) - Number(r.startNs)) < 12e6);
    if (recorded.workflow && recorded.workflow.children.every(child => recordings.some(r => r.sessionId === child.sessionId))) {
      const edges = await page.evaluate(async () => {
        const result = await window.app.trace.engine.query(`
          SELECT DISTINCT p.session AS parent, c.session AS child,
            EXTRACT_ARG(c.arg_set_id, 'debug.subagent_type') AS role
          FROM dev_agentprof_slices p JOIN dev_agentprof_slices c
            ON EXTRACT_ARG(p.arg_set_id, 'debug.child_session') = c.session
          WHERE EXTRACT_ARG(p.arg_set_id, 'debug.delegation') = 1 AND c.name IN ('profile (1)', 'child-start subagent')
            AND EXTRACT_ARG(c.arg_set_id, 'debug.parent_session') = p.session`);
        const rows = [];
        for (const it = result.iter({}); it.valid(); it.next())
          rows.push([it.get('parent'), it.get('child'), it.get('role')]);
        return rows.sort((a, b) => a[2].localeCompare(b[2]));
      });
      assert.deepEqual(edges, recorded.workflow.children.map(child =>
        [recorded.workflow.parentSessionId, child.sessionId, child.role]).sort((a, b) => a[2].localeCompare(b[2])));
    }
    assert.equal(await page.locator('.ap-error').count(), 0);
  };
  await assertRecordedRuns(recorded.recordings.filter(r => recorded.bundledFiles.includes(r.file)));
  await assertTokenCounters(16);
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Sessions', {exact: true}).click();
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  const capturedRows = page.locator('.ap-session-table:not(.ap-session-table--subagents) > tbody > .ap-session-row');
  const capturedRecordings = recorded.recordings.filter(r => recorded.bundledFiles.includes(r.file));
  const parent = capturedRecordings.find(r => !r.parentSessionId);
  await capturedRows.first().waitFor();
  assert.equal(await capturedRows.count(), 1);
  assert.equal(await page.locator('.ap-session-table:not(.ap-session-table--subagents) > thead th').last().textContent(), '');
  assert.equal(await capturedRows.first().getByRole('img', {name: 'Pi', exact: true}).count(), 1);
  assert.equal(await capturedRows.first().locator('.ap-model-name').textContent(), parent.model);
  assert.equal(await capturedRows.first().getByRole('button', {name: /^Open prompt:/}).count(), 1);
  await checkDisclosure(capturedRows.first());
  await capturedRows.first().getByRole('button', {name: /^Show details for session/}).click();
  assert.equal(await capturedRows.first().getByRole('button', {name: /^Hide details for session/})
    .getAttribute('aria-expanded'), 'true');
  const expandedParent = page.locator('.ap-session-table:not(.ap-session-table--subagents) > tbody > .ap-session-expanded');
  const detailColumns = () => expandedParent.locator('.ap-session-details').first()
    .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(await detailColumns(), 4);
  const fact = (scope, label) => scope.locator('.ap-session-fact').filter({has:
      page.getByText(label, {exact: true})}).locator('.ap-session-fact__value');
  assert.equal(await fact(expandedParent, 'Session ID').textContent(), parent.sessionId);
  assert.equal(await fact(expandedParent, 'Role').textContent(), 'Primary');
  const childRows = expandedParent.locator('.ap-session-table--subagents > tbody > .ap-session-row');
  assert.equal(await childRows.count(), capturedRecordings.length - 1);
  const detailPrompts = await page.evaluate(async () => {
    const result = await window.app.trace.engine.query(`
      INCLUDE PERFETTO MODULE dev.agentprof.sessions;
      SELECT session, prompt_tokens, cache_read_tokens FROM dev_agentprof_session_details`);
    const values = {};
    for (const it = result.iter({}); it.valid(); it.next()) {
      values[it.get('session')] = {
        promptTokens: Number(it.get('prompt_tokens')),
        cacheReadTokens: Number(it.get('cache_read_tokens')),
      };
    }
    return values;
  });
  for (const r of capturedRecordings.filter(r => r.parentSessionId)) {
    const child = childRows.filter({hasText: `Subagent · ${r.role}`});
    assert.equal(await child.count(), 1);
    assert.equal(await child.locator('.ap-model-name').textContent(), r.model);
    await child.getByRole('button', {name: /^Show details for session/}).click();
    const details = child.locator('xpath=following-sibling::tr[1]');
    assert.equal(await fact(details, 'Session ID').textContent(), r.sessionId);
    assert.equal(await fact(details, 'Prompt tokens').textContent(), detailPrompts[r.sessionId].promptTokens.toLocaleString('en-US'));
    assert.equal(await fact(details, 'Cache read').textContent(), detailPrompts[r.sessionId].cacheReadTokens.toLocaleString('en-US'));
    assert.equal(await fact(details, 'Output tokens').textContent(), r.outputTokens.toLocaleString('en-US'));
    assert.equal(await fact(details, 'Responses').textContent(), String(r.responses));
    assert.equal(await fact(details, 'Tool calls').textContent(), String(r.toolCalls));
    assert.equal(await child.locator('.ap-spark__bar').count(), 48);
  }
  await capturedRows.first().locator('td').nth(1).click();
  await capturedRows.first().getByRole('button', {name: /^Show details for session/}).waitFor();
  assert.equal(await expandedParent.count(), 0);
  await capturedRows.first().locator('td').nth(1).click();
  await expandedParent.waitFor();
  await page.setViewportSize({width: 390, height: 1000});
  assert.equal(await page.locator('.ap-page').evaluate(el => el.scrollWidth > el.clientWidth), false);
  assert.equal(await detailColumns(), 2);
  await page.setViewportSize({width: 1440, height: 1000});
  await page.evaluate(() => {
    window.sessionRowClicks = 0;
    document.querySelector('.ap-session-table:not(.ap-session-table--subagents) > tbody > .ap-session-row')
      .addEventListener('click', () => window.sessionRowClicks++);
  });
  await capturedRows.first().getByRole('button', {name: /^Open prompt:/}).click();
  await page.waitForURL(/viewer/);
  assert.equal(await page.evaluate(() => window.sessionRowClicks), 0);
  await action('Timeline');
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
  await overview().waitFor();
  await assertMainThreads(4);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-overview.png'});
  const realProcesses = await page.evaluate(() => window.app.trace.currentWorkspace.children
    .filter(node => node.subtitle?.includes('session:'))
    .map(node => ({name: node.name, uri: node.uri, subtitle: node.subtitle})));
  assert.equal(realProcesses.length, recorded.bundledFiles.length);
  assert.ok(realProcesses.every(group => /^pi \d+/.test(group.name) && group.uri.startsWith('/process_')));
  for (const r of recorded.recordings.filter(r => recorded.bundledFiles.includes(r.file))) {
    assert.ok(realProcesses.some(group => group.subtitle?.includes(`session:${r.sessionId}`)));
  }
  const recordedPromptId = await page.evaluate(async sessionId => {
    const result = await window.app.trace.engine.query(`SELECT id FROM dev_agentprof_slices
      WHERE name = 'prompt' AND session = '${sessionId}' LIMIT 1`);
    return Number(result.iter({}).get('id'));
  }, recorded.workflow.parentSessionId);
  await runSummary.locator('.ap-prompt-link').click();
  await page.waitForURL(/#!\/viewer/);
  await page.waitForFunction(id => {
    const selection = window.app.trace.selection.selection;
    return selection.kind === 'track_event' && selection.eventId === id;
  }, recordedPromptId);
  await action('Timeline');
  await overview().waitFor();

  // Independently exercise the file merger with the original real recordings.
  const previousEngine = await page.evaluate(() => window.app.trace.engine.engineId);
  const [recordedChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    action('Open trace files'),
  ]);
  const bundledRecordings = recorded.recordings.filter(r => recorded.bundledFiles.includes(r.file));
  await recordedChooser.setFiles(bundledRecordings.map(r => resolve('examples/pi-opus-5', r.file)));
  await page.getByText('All traces line up on the shared timeline.', {exact: true}).waitFor({timeout: 60000});
  await page.getByRole('button', {name: /Open Traces/}).click();
  await page.waitForFunction(id => window.app.trace && !window.app.isLoadingTrace && window.app.trace.engine.engineId !== id, previousEngine);
  await overview().waitFor({timeout: 60000});
  await assertRecordedRuns(bundledRecordings);
  await assertTokenCounters(16);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-real-merged.png'});

  // Keep deterministic coverage for overlap, missing usage, errors, and truncation.
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/synthetic.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'synthetic.pftrace'}).waitFor({timeout: 60000});
  await page.getByText('Up to 2 tools ran at once.', {exact: true}).waitFor();
  await runSummary.locator('.ap-prompt-link').waitFor();
  const runCells = await runSummary.locator('tbody tr td').allTextContents();
  assert.equal(runCells[2], 'Synthetic multi-cycle user requestopen_in_new');
  assert.deepEqual(runCells.slice(0, 2), ['', 'opus-5synthetic']);
  assert.deepEqual(runCells.slice(3, 8), ['360 (2/3 responses)', '80', '65', '50', '0.2%']);
  assert.match(runCells[9], /^\d+\.\d%$/);
  assert.equal(runCells.length, 10);
  assert.equal(await runSummary.locator('.ap-prompt-link').count(), 1);
  await assertTokenCounters(4);
  await assertMainThreads(1);
  assert.equal(await runSummary.getByRole('columnheader', {name: 'Incomplete operations', exact: true}).count(), 0);
  await page.getByRole('heading', {name: 'How responsive was the model?', exact: true}).waitFor();
  assert.equal(await page.getByRole('heading', {name: 'Run comparison', exact: true}).count(), 0);
  assert.equal(await page.locator('.ap-error').count(), 0);
  assert.equal(await page.getByText('Analysing', {exact: true}).count(), 0);
  assert.equal(await page.getByText('Region of interest', {exact: true}).count(), 0);
  await page.locator('#agentprof-profile').waitFor();
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Sessions', {exact: true}).click();
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  await page.locator('.ap-session-table > tbody > .ap-session-row').first()
    .getByRole('button', {name: /^Show details for session/}).click();
  const incompleteFact = page.locator('.ap-session-table > tbody > .ap-session-expanded .ap-session-fact')
    .filter({has: page.getByText('Incomplete operations', {exact: true})});
  await incompleteFact.waitFor();
  assert.equal(await incompleteFact.locator('.ap-session-fact__value').textContent(), '2');
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Turns', {exact: true}).click();
  await page.locator('.ap-content > .ap-turns > .ap-turn').first().waitFor();
  assert.equal(await page.locator('.ap-content .ap-card').count(), 0,
    'Turn list renders directly in the tab without additional summary cards');
  await page.getByRole('button', {name: /^Expand turn /}).first().click();
  await page.locator('.ap-turn-event-link').first().click();
  await page.getByText('pi-example 1001', {exact: true}).waitFor();
  await action('Timeline');
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).waitFor();
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
  await page.getByRole('button', {name: 'bash', exact: true}).first().click();
  await page.getByText('pi-example 1001', {exact: true}).waitFor();
  assert.equal(await page.evaluate(() => window.app.trace.currentWorkspace.flatTracks
    .find(t => t.name === 'Child workflows')?.parent?.name), 'pi-example 1001');
  await page.getByText('example-bash', {exact: true}).filter({visible: true}).first().waitFor();
  await page.waitForTimeout(1000);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-timeline.png'});
  await page.keyboard.press('Control+Shift+p');
  await page.getByPlaceholder('Filter commands...').fill('Agent Profiler: Slow tools');
  await page.keyboard.press('Enter');
  await page.getByText('example-bash', {exact: true}).filter({visible: true}).first().waitFor();
  await page.screenshot({path: 'artifacts/screenshots/agentprof-tools.png'});
  // A normal file import must also choose Overview by default.
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/synthetic.pftrace'));
  await overview().waitFor({timeout: 60000});
  await page.getByText('Up to 2 tools ran at once.', {exact: true}).waitFor();
  assert.equal(await page.locator('.ap-error').count(), 0);
  for (const width of [1440, 1350, 1280, 1100, 1000, 900, 760, 390]) {
    await page.setViewportSize({width, height: 900});
    await assertTopbarFits();
    await action('Settings');
    await page.waitForURL(/#!\/settings/);
    if (width <= 720) {
      await nav().getByRole('button', {name: 'Overview', exact: true}).click();
    } else {
      await action('Settings');
    }
    await overview().waitFor();
  }
  await page.setViewportSize({width: 900, height: 900});
  await page.screenshot({path: 'artifacts/screenshots/agentprof-overview-narrow.png'});
  assert.equal(await page.locator('.ap-page').evaluate(el => el.scrollWidth > el.clientWidth), false);
  await page.setViewportSize({width: 1440, height: 1000});
  const preComparisonEngineId = await page.evaluate(() => window.app.trace?.engine.engineId);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    action('Open trace files'),
  ]);
  await chooser.setFiles(['code-mode', 'classic', 'unknown'].map(name => resolve(`artifacts/examples/comparison/${name}.pftrace`)));
  await page.getByText('All traces line up on the shared timeline.', {exact: true}).waitFor({timeout: 60000});
  await page.getByRole('button', {name: /Open Traces/}).click();
  await page.waitForFunction(id => Boolean(window.app.trace && !window.app.isLoadingTrace && window.app.trace.engine.engineId !== id), preComparisonEngineId, {timeout: 60000});
  await overview().waitFor({timeout: 60000});
  const comparison = page.locator('.ap-card').filter({has: page.getByRole('heading', {name: 'What happened in this profile?', exact: true})});
  await page.locator('#agentprof-profile').waitFor({timeout: 60000});
  assert.equal(await page.locator('.ap-profile-count').textContent(), '3 profiles');
  const selectProfileByName = async pattern => {
    await page.locator('#agentprof-profile').click();
    await openPopup().getByRole('menuitemradio', {name: pattern}).click();
  };
  await selectProfileByName(/code-mode/);
  await comparison.getByText('model-0', {exact: true}).waitFor({timeout: 60000});
  assert.equal(await comparison.locator('tbody tr').count(), 1);
  await page.getByRole('heading', {name: 'How responsive was the model?', exact: true}).waitFor();
  assert.deepEqual(await comparison.locator('thead th').allTextContents().then(cells => cells.slice(0, 3)),
    ['Agent', 'Model', 'Session']);
  assert.deepEqual((await comparison.locator('tbody tr').first().locator('td').allTextContents()).slice(1, 8),
    ['model-0synthetic', 'comparison-sessi...', 'Not recorded', 'Not recorded', '20', 'Not recorded', '0.4%']);
  assert.equal(await comparison.locator('tbody tr').first().locator('td').nth(9).textContent(), 'Not recorded');
  assert.equal(await comparison.locator('.ap-spark').count(), 0);
  // Pin code-mode as baseline, then switch profiles to compare classic and unknown against it.
  await page.locator('.ap-baseline-hint').waitFor();
  await page.getByRole('button', {name: 'Set as baseline'}).click();
  await page.locator('.ap-baseline-bar').waitFor();
  assert.equal(await page.locator('.ap-baseline-bar__swatch').count(), 1);
  assert.ok((await page.locator('.ap-baseline-bar').textContent()).includes('Baseline profile:'));
  await selectProfileByName(/classic/);
  await comparison.getByText('model-1', {exact: true}).waitFor();
  const switchedTimings = page.locator('.ap-profile-load-timings');
  assert.equal(await switchedTimings.count(), 0,
    'Query timings are in the More options menu instead of the Overview footer');
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await openPopup().getByText(/^Query timings/).click();
  await switchedTimings.getByText(/Agent overview/).waitFor();
  // Discovery can check for links even when the profile has no linked inference to prepare.
  assert.equal(await switchedTimings.getByText(/Linked batches|Step markers|Model response steps/).count(), 0);
  assert.equal(await switchedTimings.locator('.pf-pytorch-loading__step--running').count(), 0);
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await openPopup().getByText(/^Query timings/).click();
  await switchedTimings.waitFor({state: 'detached'});
  assert.equal(await comparison.locator('tbody tr').count(), 1);
  await page.getByRole('heading', {name: 'How responsive were model responses?', exact: true}).waitFor();
  assert.deepEqual(await comparison.locator('tbody tr').first().locator('.ap-model-name').allTextContents(), ['model-1', 'model-2']);
  assert.ok((await page.locator('.ap-baseline-bar').textContent()).includes('Comparing against baseline:'));
  assert.ok(await comparison.locator('.ap-delta').count() > 0, 'Summary row shows deltas versus baseline profile');
  assert.ok(await comparison.locator('.ap-delta--better, .ap-delta--worse').count() > 0,
    'Directional metrics show green/red delta tones');
  assert.ok(await page.getByText(/not evidence that one run was better/).count() >= 1);
  // Check Sessions tab on classic profile: shows 1 profile row + sortable headers + expanded details with deltas.
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Sessions', {exact: true}).click();
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  const comparisonRows = page.locator('.ap-session-table:not(.ap-session-table--subagents) > tbody > .ap-session-row');
  await comparisonRows.first().waitFor();
  assert.equal(await comparisonRows.count(), 1);
  const durationHeader = page.locator('th.ap-sortable', {hasText: 'Recorded window'}).first();
  await durationHeader.click();
  await page.locator('th.ap-sortable[aria-sort="descending"]', {hasText: 'Recorded window'}).first().waitFor();
  await durationHeader.click();
  await page.locator('th.ap-sortable[aria-sort="ascending"]', {hasText: 'Recorded window'}).first().waitFor();
  const classicRow = comparisonRows.first();
  assert.deepEqual(await classicRow.locator('.ap-model-name').allTextContents(), ['model-1', 'model-2']);
  await classicRow.getByRole('button', {name: /^Show details for session/}).click();
  await classicRow.locator('xpath=following-sibling::tr[1]').locator('code').waitFor();
  assert.equal(await classicRow.locator('xpath=following-sibling::tr[1]').locator('code').count(), 1);
  assert.ok(await classicRow.locator('.ap-delta').count() > 0, 'session row shows deltas versus the baseline');
  assert.ok(await classicRow.locator('xpath=following-sibling::tr[1]').locator('.ap-delta').count() > 0,
    'expanded session details show deltas versus the baseline');
  assert.ok((await classicRow.locator('.ap-delta').first().textContent()).includes('vs base'));
  await page.getByRole('button', {name: 'Clear baseline'}).click();
  await page.locator('.ap-baseline-bar').waitFor({state: 'detached'});
  assert.equal(await page.locator('.ap-baseline-bar').count(), 0);
  assert.equal(await classicRow.locator('.ap-delta').count(), 0);
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
  await selectProfileByName(/unknown/);
  await comparison.getByText('other-session', {exact: true}).waitFor();
  assert.deepEqual((await comparison.locator('tbody tr').first().locator('td').allTextContents()).slice(1, 8),
    ['Not recorded', 'other-session', ...Array(5).fill('Not recorded')]);
  assert.equal(await page.locator('.ap-error').count(), 0);
  const actualStarts = await page.evaluate(async () => {
    const result = await window.app.trace.engine.query(`
      SELECT capture, CAST(MIN(ts) AS TEXT) AS start_ns
      FROM dev_agentprof_slices GROUP BY capture_id, capture`);
    const rows = {};
    for (const it = result.iter({}); it.valid(); it.next()) rows[it.get('capture')] = it.get('start_ns');
    return rows;
  });
  const expectedStarts = JSON.parse(await readFile('artifacts/examples/comparison/expected-starts.json', 'utf8'));
  for (const label of ['code-mode', 'classic', 'unknown']) {
    assert.ok(Math.abs(Number(actualStarts[label]) - Number(expectedStarts[label])) < 12e6,
      `${label}: browser clock alignment differs from the recorded real time`);
  }
  await page.screenshot({path: 'artifacts/screenshots/agentprof-multi-file.png'});
  await page.getByRole('button', {name: 'Open timeline'}).click();
  for (const label of ['code-mode', 'classic']) {
    await page.getByText(`Session ${label}`, {exact: true}).waitFor();
  }
  const processGroups = await page.evaluate(() => window.app.trace.currentWorkspace.children.map(node => ({
    name: node.name, uri: node.uri, subtitle: node.subtitle,
    captures: node.children.filter(child => /^(?:Session|Subagent session) /.test(child.name)).map(child => ({name: child.name, uri: child.uri})),
  })));
  assert.equal(processGroups.length, 2, 'Three captures on two processes must have two process rows');
  assert.ok(processGroups.every(group => group.uri.startsWith('/process_')));
  assert.equal(processGroups.flatMap(group => group.captures).length, 2);
  assert.ok(processGroups.flatMap(group => group.captures).every(capture => capture.uri === undefined));
  await assertTokenCounters(8);
  await assertMainThreads(2);
  // Multiple sessions in one protobuf file use the same summary automatically.
  await page.locator('input.trace_file').setInputFiles({
    name: 'sessions.pftrace', mimeType: 'application/octet-stream',
    buffer: Buffer.concat(await Promise.all(['code-mode', 'classic', 'unknown'].map(name =>
      readFile(`artifacts/examples/comparison/${name}.pftrace`)))),
  });
  await page.locator('.ap-banner').filter({hasText: 'sessions.pftrace'}).waitFor({timeout: 60000});
  await page.waitForFunction(() => Boolean(window.app.trace && !window.app.isLoadingTrace));
  await overview().waitFor({timeout: 60000});
  await page.locator('#agentprof-profile').waitFor({timeout: 60000});
  assert.equal(await page.locator('.ap-profile-count').textContent(), '3 profiles');
  await comparison.locator('tbody tr').first().waitFor({timeout: 60000});
  assert.equal(await comparison.locator('tbody tr').count(), 1);
  const modelLabel = label => ({'code-mode': 'model-0', classic: 'model-1,model-2', unknown: 'Not recorded'})[label];
  for (const label of ['code-mode', 'classic', 'unknown']) {
    await selectProfileByName(new RegExp(label));
    await comparison.locator('.ap-model-name').filter({hasText: new RegExp(`^${modelLabel(label).split(',')[0]}$`)}).waitFor();
    const cells = await comparison.locator('tbody tr').first().locator('td').allTextContents();
    assert.equal((await comparison.locator('tbody tr').first().locator('.ap-model-name').allTextContents()).join(','), modelLabel(label));
    assert.equal(cells.length, 10);
  }
  assert.equal(await page.locator('.ap-error').count(), 0);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-sessions.png'});
  // One session can switch models or have no model metadata at all.
  for (const label of ['classic', 'unknown']) {
    const prevEngineId = await page.evaluate(() => window.app.trace?.engine.engineId);
    await page.locator('input.trace_file').setInputFiles(resolve(`artifacts/examples/comparison/${label}.pftrace`));
    await page.waitForFunction(id => Boolean(window.app.trace && !window.app.isLoadingTrace && window.app.trace.engine.engineId !== id), prevEngineId);
    await page.locator('.ap-banner').filter({hasText: `${label}.pftrace`}).waitFor({timeout: 60000});
    await overview().waitFor({timeout: 60000});
    await comparison.locator('.ap-model-name').filter({hasText: new RegExp(`^${modelLabel(label).split(',')[0]}$`)}).waitFor();
    assert.equal(await comparison.locator('tbody tr').count(), 1);
    await page.getByRole('heading', {name: 'How responsive were model responses?', exact: true}).waitFor();
    assert.equal(await page.getByRole('heading', {name: 'How responsive was the model?', exact: true}).count(), 0);
  }
  // Two logical agents on one host process are generic children of one real process.
  const preSharedEngineId = await page.evaluate(() => window.app.trace?.engine.engineId);
  await page.locator('input.trace_file').setInputFiles(['agent-a', 'agent-b'].map(name =>
    resolve(`artifacts/examples/logical-agents/${name}.pftrace`)));
  await page.getByRole('button', {name: /Open Traces/}).click();
  await page.waitForFunction(id => Boolean(window.app.trace && !window.app.isLoadingTrace && window.app.trace.engine.engineId !== id), preSharedEngineId);
  await overview().waitFor({timeout: 60000});
  await page.locator('#agentprof-profile').waitFor();
  assert.equal(await page.locator('.ap-profile-count').textContent(), '2 profiles');
  await comparison.locator('tbody tr').first().waitFor();
  const shared = await page.evaluate(() => window.app.trace.currentWorkspace.children.map(node => ({
    uri: node.uri, name: node.name, subtitle: node.subtitle,
    captures: node.children.filter(child => /^Session /.test(child.name))
      .map(child => ({name: child.name, uri: child.uri, subtitle: child.subtitle})),
  })));
  assert.equal(shared.length, 1);
  assert.equal(shared[0].name, 'shared-host 4321');
  assert.ok(shared[0].uri.startsWith('/process_'));
  assert.equal(shared[0].subtitle, undefined);
  assert.deepEqual(shared[0].captures.map(c => c.name).sort(), ['Session agent-a', 'Session agent-b']);
  assert.ok(shared[0].captures.every(c => c.uri === undefined));
  await action('Timeline');
  await page.getByText('Session agent-a', {exact: true}).waitFor();
  await page.screenshot({path: 'artifacts/screenshots/agentprof-shared-process.png'});
  // A process containing both a root and workers stays expanded; only its
  // subagent capture groups start collapsed, including nested workers.
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/logical-agents/hierarchy.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'hierarchy.pftrace'}).waitFor({timeout: 60000});
  await page.waitForFunction(() => Boolean(window.app.trace && !window.app.isLoadingTrace));
  await overview().waitFor();
  await page.locator('#agentprof-profile').waitFor({timeout: 60000});
  assert.equal(await page.locator('.ap-profile-count').textContent(), '7 profiles');
  await selectProfileByName(/root-0/);
  await comparison.getByText('parent-model', {exact: true}).waitFor();
  assert.equal(await comparison.locator('tbody tr').count(), 1);
  assert.deepEqual(await comparison.locator('.ap-session-label').allTextContents(), ['plan', 'sandbox, network-off']);
  const hierarchyGroups = await page.evaluate(() => window.app.trace.currentWorkspace.children.map(n => ({
    name: n.name, collapsed: n.collapsed,
    captures: n.children.filter(c => /^(?:Subagent session|Session) /.test(c.name))
      .map(c => ({name: c.name, collapsed: c.collapsed,
      groups: c.children.filter(g => ['Runtime', 'Tracing'].includes(g.name))
        .map(g => ({name: g.name, collapsed: g.collapsed, children: g.children.map(t => t.name)}))})),
  })));
  assert.equal(hierarchyGroups.length, 1);
  assert.equal(hierarchyGroups[0].collapsed, false);
  assert.equal(hierarchyGroups[0].captures.length, 10);
  for (const [i, name] of ['root', 'child', 'grandchild', 'unknown-usage'].entries()) {
    assert.equal(hierarchyGroups[0].captures.find(c => c.name === `${i > 0 ? 'Subagent session' : 'Session'} ${name}-${i}`).collapsed, i > 0);
  }
  const legacyGroups = hierarchyGroups[0].captures.find(c => c.name === 'Session root-0').groups;
  assert.deepEqual(legacyGroups, [
    {name: 'Runtime', collapsed: true, children: ['Resident memory']},
    {name: 'Tracing', collapsed: true, children: ['Dropped events']},
  ], 'Old flat diagnostic counters receive the same display names and grouping');
  // An agent with no OS process association must not gain a process row.
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/logical-agents/unattached.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'unattached.pftrace'}).waitFor({timeout: 60000});
  await page.waitForFunction(() => Boolean(window.app.trace && !window.app.isLoadingTrace));
  await overview().waitFor({timeout: 60000});
  const unattached = await page.evaluate(() => window.app.trace.currentWorkspace.children
    .filter(node => /^Session /.test(node.name)).map(node => ({
    uri: node.uri, name: node.name, subtitle: node.subtitle,
  })));
  assert.deepEqual(unattached, [{uri: undefined, name: 'Session unattached', subtitle: 'Session unattached-agent · Capture unattached'}]);
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/import-error.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'import-error.pftrace'}).waitFor({timeout: 60000});
  await page.locator('.pf-topbar__error-box button').waitFor({timeout: 60000});
  await waitForImportRoute();
  assert.ok(await page.evaluate(() => window.app.trace.traceInfo.importErrors > 0));
  await page.locator('.pf-topbar__error-box button').click();
  await page.waitForURL(/#!\/info/);
  await page.getByText('Import Errors', {exact: true}).first().click();
  await page.getByText('clock_sync_failure_unknown_source_clock', {exact: true}).first().waitFor();
  await page.locator('input.trace_file').setInputFiles({
    name: 'ordinary-trace.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({traceEvents: [
      {name: 'ordinary work', cat: 'test', ph: 'X', ts: 0, dur: 1000, pid: 1, tid: 1},
    ]})),
  });
  await page.waitForURL(/#!\/viewer/);
  await page.getByRole('button', {name: /workspaces/}).waitFor();
  assert.equal(await page.locator('.ap-page').count(), 0);
  assert.equal(await nav().getByRole('button', {name: 'Overview', exact: true}).count(), 0);
  await page.locator('.ap-navigation-actions > button[aria-label="Timeline"][aria-pressed="true"]').waitFor();
  await action('Query (SQL)');
  await page.waitForURL(/#!\/query/);
  await more();
  await page.getByRole('button', {name: 'Close recording', exact: true}).click();
  await home().waitFor();
  assert.equal(await page.locator('.ap-navigation-actions > button[aria-label="Timeline"]').count(), 0);
  await page.reload();
  await home().waitFor();
  await recordingAgent.getByRole('button', {name: 'Pi', exact: true}).click();
  await page.getByRole('button', {name: 'Open Pi vs Claude Code example'}).click();
  await page.waitForURL(/agentprof_example=comparison/);
  await overview().waitFor({timeout: 60000});
  await page.locator('.ap-banner').filter({hasText: 'Recording pi-vs-claude-code'}).waitFor();
  await page.locator('.ap-session-summary .ap-session-label').first().waitFor();
  assert.equal(await page.locator('.ap-profile-count').textContent(), '2 profiles');
  assert.deepEqual(await page.locator('.ap-session-summary .ap-session-label').allTextContents(),
    ['codemode']);
  // The main Pi vs Claude Code link opens Pi's Summary with Claude Code pinned as baseline.
  await page.locator('.ap-baseline-bar').filter({hasText: 'claude-code'}).waitFor({timeout: 60000});
  await page.locator('.ap-compare-bars-stack').first().waitFor({timeout: 60000});
  assert.ok(await page.locator('.ap-delta--better').count() > 0, 'Default comparison opens with baseline deltas');
  // Verify comparison on Turns and System tabs.
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Turns', {exact: true}).click();
  await page.getByRole('heading', {name: 'How do turns compare?', exact: true}).waitFor({timeout: 60000});
  await page.locator('.ap-turn-activity-compare').first().waitFor({timeout: 60000});
  assert.ok(await page.locator('.ap-turn-duration-group .ap-delta').count() > 0, 'Turn header renders duration delta');
  await page.locator('.ap-turn .ap-turn-toggle').first().click();
  await page.locator('.ap-turn-baseline-note').first().waitFor({timeout: 60000});
  assert.ok(await page.locator('.ap-turn-system .ap-delta').count() > 0, 'Turn system summary renders deltas');
  await page.screenshot({path: 'artifacts/screenshots/agentprof-comparison-turns.png'});
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('System', {exact: true}).click();
  await page.getByRole('heading', {name: 'Processes by program', exact: true}).waitFor({timeout: 60000});
  await page.getByRole('heading', {name: 'Tool system summary', exact: true}).waitFor({timeout: 60000});
  await page.locator('.ap-compare-bars-stack').first().waitFor({timeout: 60000});
  assert.ok(await page.locator('.ap-delta--better').count() > 0, 'System tab renders baseline deltas');
  await page.screenshot({path: 'artifacts/screenshots/agentprof-comparison-system.png'});
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Summary', {exact: true}).click();
  await page.locator('.ap-session-summary .ap-session-label').first().waitFor();
  assert.equal(await page.getByText('Classic', {exact: true}).count(), 0);
  assert.equal(await page.locator('.ap-session-summary tbody tr').count(), 1);
  const harnessExample = await page.evaluate(async () => {
    const result = await window.app.trace.engine.query(`SELECT harness, session_labels, COUNT(*) AS sessions
      FROM dev_agentprof_capture_runs GROUP BY harness, session_labels ORDER BY harness, session_labels`);
    const sessions = [];
    for (const it = result.iter({}); it.valid(); it.next()) sessions.push({harness: it.get('harness'),
      labels: JSON.parse(it.get('session_labels') ?? '[]'), count: Number(it.get('sessions'))});
    const errors = await window.app.trace.engine.query("SELECT COUNT(*) AS n FROM stats WHERE severity='error' AND value>0");
    return {sessions, errors: Number(errors.iter({}).get('n'))};
  });
  assert.deepEqual(harnessExample, {sessions: [
    {harness: 'claude-code', labels: [], count: 1},
    {harness: 'pi', labels: ['codemode'], count: 1},
  ], errors: 0});
  await page.screenshot({path: 'artifacts/screenshots/agentprof-comparison.png'});
  await page.reload();
  await overview().waitFor({timeout: 60000});
  await page.locator('.ap-session-summary .ap-session-label').first().waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('.ap-session-summary tbody tr').length === 1,
    undefined, {timeout: 60000});
  assert.equal(await page.locator('.ap-session-summary tbody tr').count(), 1);
  assert.equal(await page.locator('.ap-profile-count').textContent(), '2 profiles');
  // Pin Pi as baseline and switch to Claude Code to verify color-coded deltas and parallel comparison bars.
  await page.getByRole('button', {name: 'Set as baseline'}).click();
  await page.locator('.ap-baseline-bar__swatch').waitFor();
  await page.locator('#agentprof-profile').click();
  await openPopup().getByRole('menuitemradio', {name: /Profile 2/}).click();
  await page.locator('.ap-compare-bars-stack').first().waitFor({timeout: 60000});
  await page.locator('.ap-work-cell .ap-cellbar__fill--baseline').first().waitFor({timeout: 60000});
  assert.ok(await page.locator('.ap-delta--better').count() > 0, 'Better metrics show green deltas');
  assert.ok(await page.locator('.ap-delta--worse').count() > 0, 'Worse metrics show red deltas');
  assert.ok(await page.locator('.ap-cellbar__fill--baseline').count() >= 6,
    'Headline, session, and tool share cells render parallel baseline bars');
  assert.equal(await page.locator('.ap-compare-bars-stack').count(), 3,
    'Activity split, cost breakdown, and context composition render parallel current/baseline bars');
  await page.getByRole('button', {name: 'Clear baseline'}).click();
  await page.locator('.ap-baseline-bar').waitFor({state: 'detached'});
  await page.locator('#agentprof-profile').click();
  await openPopup().getByRole('menuitemradio', {name: /Profile 1/}).click();
  await page.locator('.ap-session-summary .ap-session-label').first().waitFor();
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
  await page.getByRole('heading', {name: 'Scripted tool use', exact: true}).waitFor();
  await page.locator('.ap-script-row').first().waitFor();
  const exampleManifest = JSON.parse(await readFile('examples/harness-comparison/recording.json', 'utf8'));
  assert.equal(await page.locator('.ap-script-row').count(), exampleManifest.recordings.find(r => r.harness === 'pi').scriptCalls);
  for (const title of ['Scripted tool use', 'Slow and incomplete calls']) {
    const card = page.locator('.ap-card').filter({has: page.getByRole('heading', {name: title, exact: true})});
    assert.equal(await card.getByRole('columnheader', {name: 'Session', exact: true}).count(), 0);
    assert.equal(await card.getByRole('columnheader', {name: 'Description', exact: true}).count(), 1);
  }
  for (const description of await page.locator('.ap-script-row .ap-tool-description').allTextContents()) {
    assert.match(description, /^JavaScript · [1-9][0-9]* lines?$/);
  }
  await page.getByRole('button', {name: 'Expand script', exact: true}).first().click();
  await page.locator('.ap-script-expanded tbody tr').first().waitFor();
  assert.ok(await page.locator('.ap-script-expanded tbody tr').count() > 0);
  assert.ok((await page.locator('.ap-script-expanded .ap-tool-description').allTextContents()).every(text => text.length > 0));
  await page.getByRole('button', {name: 'Collapse script', exact: true}).click();
  await page.locator('.ap-script-row').nth(1).getByRole('button', {name: 'Expand script', exact: true}).click();
  await page.locator('.ap-script-expanded tbody tr').first().waitFor();
  assert.ok(await page.locator('.ap-script-expanded tbody tr').count() > 0);
  assert.ok((await page.locator('.ap-script-expanded .ap-tool-description').allTextContents()).every(text => text.length > 0));
  await page.screenshot({path: 'artifacts/screenshots/agentprof-comparison-tools.png'});
  for (const width of [1440, 1100, 760, 390]) {
    await page.setViewportSize({width, height: 1000});
    const overflow = await page.locator('.ap-page').evaluate(el => ({
      page: el.scrollWidth - el.clientWidth,
      tables: [...el.querySelectorAll('.ap-table-scroll')].map(t => t.scrollWidth - t.clientWidth),
    }));
    assert.ok(overflow.page <= 1 && overflow.tables.every(extra => extra <= 1),
      `Comparison fits ${width}px: ${JSON.stringify(overflow)}`);
  }
  await page.setViewportSize({width: 1440, height: 1000});
  await page.locator('.ap-script-expanded .ap-table-link').first().click();
  await page.waitForURL(/#!\/viewer.*agentprof_example=comparison/);
  await page.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/codemode/scripts.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'scripts.pftrace'}).waitFor({timeout: 60000});
  await waitForImportRoute();
  await overview().waitFor({timeout: 60000});
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
  await page.locator('.ap-script-row').first().waitFor();
  assert.equal(await page.locator('.ap-script-row').count(), 2);
  assert.equal(await page.locator('.ap-script-row .ap-tool-description').first().textContent(), 'Inspect tracing hooks');
  assert.equal(await page.locator('.ap-script-row .ap-tool-description').last().textContent(), 'JavaScript · 1 line');
  await page.getByRole('button', {name: 'Expand script', exact: true}).first().click();
  await page.locator('.ap-script-expanded .ap-tool-description').first().waitFor();
  assert.deepEqual(await page.locator('.ap-script-expanded .ap-tool-description').allTextContents(),
    ['src/index.ts · offset 10 · limit 20', 'pi.on in src']);
  const emptyScript = page.locator('.ap-script-row').last();
  assert.equal(await emptyScript.locator('[aria-expanded]').count(), 0);
  assert.equal(await emptyScript.getAttribute('data-row-action'), null);
  await emptyScript.hover();
  assert.notEqual(await emptyScript.evaluate(el => getComputedStyle(el).cursor), 'pointer');
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/codex.pftrace'));
  await page.locator('.ap-banner').filter({hasText: 'codex.pftrace'}).waitFor({timeout: 60000});
  await waitForImportRoute();
  await overview().waitFor({timeout: 60000});
  await page.waitForURL(/#!\/agentprof/);
  const codexCard = page.locator('.ap-card').filter({has: page.getByRole('heading', {name: 'What happened in this profile?', exact: true})});
  await codexCard.locator('tbody tr').first().waitFor();
  assert.equal(await codexCard.locator('tbody tr').count(), 1, 'Codex child usage rolls into the primary session');
  await codexCard.getByRole('img', {name: 'Codex', exact: true}).waitFor();
  assert.equal(await codexCard.locator('.ap-model-name').textContent(), 'fixture-model');
  assert.match(await codexCard.innerText(), /260/);
  await page.screenshot({path: 'artifacts/screenshots/agentprof-codex.png'});
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Tools', {exact: true}).click();
  await page.locator('.ap-script-row').waitFor();
  assert.equal(await page.locator('.ap-script-row .ap-tool-description').textContent(), 'JavaScript · 1 line');
  await page.getByRole('button', {name: 'Expand script', exact: true}).click();
  await page.locator('.ap-script-expanded .ap-tool-description').waitFor();
  assert.equal(await page.locator('.ap-script-expanded .ap-tool-description').textContent(), 'exit 7');
  await page.locator('.ap-script-expanded .ap-table-link').first().click();
  await page.waitForURL(/#!\/viewer/);
  await page.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
  await action('Timeline');
  await page.waitForURL(/#!\/agentprof/);
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Context', {exact: true}).click();
  await page.getByText('Category breakdown not recorded. Showing total context usage.', {exact: true}).waitFor();
  await more();
  await page.getByRole('button', {name: 'Close recording', exact: true}).click();
  await home().waitFor();
  await recordingAgent.getByRole('button', {name: 'Pi', exact: true}).click();
  await page.locator('.ap-home__example').filter({has: page.getByText('Open Pi vs Claude Code example', {exact: true})}).click();
  await page.waitForURL(/agentprof_example=comparison/);
  await overview().waitFor({timeout: 60000});
  await page.getByRole('heading', {name: 'What filled the context?', exact: true}).waitFor();
  const contextCard = page.locator('.ap-card').filter({has: page.getByRole('heading', {name: 'What filled the context?', exact: true})});
  await contextCard.getByRole('img', {name: 'Aggregated estimated context composition', exact: true}).waitFor();
  assert.equal(await contextCard.locator('.ap-context-chart, .ap-context-table, select, .ap-select-trigger').count(), 0);
  const cardTitles = await page.locator('.ap-card-header h2').allTextContents();
  assert.equal(cardTitles.indexOf('Where did the money go?'), cardTitles.indexOf('Where was time spent?') + 1);
  assert.equal(cardTitles.indexOf('What filled the context?'), cardTitles.indexOf('Where did the money go?') + 1);
  const latestContextByProfile = await page.evaluate(async () => {
    const result = await window.app.trace.engine.query(`INCLUDE PERFETTO MODULE dev.agentprof.context;
      SELECT root_capture_id, SUM(estimated_tokens) AS total FROM dev_agentprof_context_latest
      GROUP BY root_capture_id ORDER BY root_capture_id`);
    const totals = [];
    for (const it = result.iter({}); it.valid(); it.next()) totals.push(Number(it.get('total')));
    return totals;
  });
  const displayedContextTotal = (await contextCard.locator('.ap-context-category strong').allTextContents())
    .reduce((sum, text) => sum + Number(text.replaceAll(',', '')), 0);
  assert.equal(displayedContextTotal, latestContextByProfile[0], 'Summary shows the selected profile’s latest breakdown');
  for (const width of [1440, 768, 480]) {
    await page.setViewportSize({width, height: 1000});
    const extra = await contextCard.evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(extra <= 1, `Aggregate context fits ${width}px`);
  }
  await page.setViewportSize({width: 1440, height: 1000});
  await page.getByRole('button', {name: /Explore context/}).click();
  await page.locator('.ap-context-chart polygon').first().waitFor();
  await page.getByLabel('Include baseline and removals').check();
  await page.locator('.ap-context-table tbody tr').first().waitFor();
  const addition = page.locator('.ap-context-table tbody tr').first();
  await checkDisclosure(addition);
  await addition.locator('.ap-disclosure-toggle').press('Enter');
  await page.locator('.ap-context-detail').waitFor();
  // Switching profiles on the Context tab shows each harness's own composition.
  for (const profilePattern of [/Profile 2/, /Profile 1/]) {
    await page.locator('#agentprof-profile').click();
    await openPopup().getByRole('menuitemradio', {name: profilePattern}).click();
    await page.locator('.ap-context-chart polygon').first().waitFor();
    // Every harness exposes measured composition. The new profile may still load.
    await page.locator('.ap-context-category').first().waitFor();
    const selectedLabel = await page.getByRole('button', {name: 'Context session', exact: true})
      .evaluate(el => el.getAttribute('title')?.trim() ?? '');
    assert.ok(selectedLabel.length > 0, 'Context session selector keeps an active option after profile switch');
  }
  // Comparing on the Context tab shows headline deltas, baseline trajectory overlay, and parallel category bars.
  await page.getByRole('button', {name: 'Set as baseline'}).click();
  await page.locator('#agentprof-profile').click();
  await openPopup().getByRole('menuitemradio', {name: /Profile 2/}).click();
  await page.locator('.ap-context-compare-row').waitFor({timeout: 60000});
  await page.locator('.ap-context-chart__baseline-line').waitFor({timeout: 60000});
  assert.equal(await page.locator('.ap-context-compare-row .ap-headline-metric').count(), 4);
  await page.locator('.ap-context-cache__compare').waitFor();
  assert.equal(await page.locator('.ap-context .ap-compare-bars-stack .ap-context-capacity').count(), 2);
  assert.ok(await page.locator('.ap-context-category--compare').count() > 0, 'Context categories show parallel comparison bars');
  assert.ok(await page.locator('.ap-context .ap-delta--better').count() > 0, 'Context comparison shows green better deltas');
  assert.ok(await page.locator('.ap-context .ap-delta--worse').count() > 0, 'Context comparison shows red worse deltas');
  for (const width of [1440, 1024, 768, 480]) {
    await page.setViewportSize({width, height: 1000});
    const extra = await page.locator('.ap-context').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(extra <= 1, `Context comparison fits ${width}px without horizontal scrolling`);
  }
  await page.setViewportSize({width: 1440, height: 1000});
  await page.getByRole('button', {name: 'Clear baseline'}).click();
  await page.locator('.ap-baseline-bar').waitFor({state: 'detached'});
  await page.locator('#agentprof-profile').click();
  await openPopup().getByRole('menuitemradio', {name: /Profile 1/}).click();
  await page.locator('.ap-context-chart polygon').first().waitFor();
  await page.getByRole('button', {name: 'Context category', exact: true}).click();
  await openPopup().getByRole('menuitemradio', {name: 'Tool results', exact: true}).click();
  await page.getByRole('button', {name: 'Context order', exact: true}).click();
  await openPopup().getByRole('menuitemradio', {name: 'Time', exact: true}).click();
  await page.getByLabel('Selected observation only').check();
  await page.getByLabel('Selected observation only').uncheck();
  await page.getByRole('button', {name: 'Context category', exact: true}).click();
  await openPopup().getByRole('menuitemradio', {name: 'All categories', exact: true}).click();
  for (const width of [1440, 1024, 768, 480]) {
    await page.setViewportSize({width, height: 1000});
    const extra = await page.locator('.ap-context').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(extra <= 1, `Context fits ${width}px without horizontal scrolling`);
  }
  await page.setViewportSize({width: 1440, height: 1000});
  await page.screenshot({path: 'artifacts/screenshots/agentprof-context.png'});
  await page.locator('.ap-context-table .ap-table-link').first().click();
  await page.waitForURL(/#!\/viewer/);
  await page.waitForFunction(() => window.app.trace.selection.selection.kind === 'track_event');
  // Split view keeps Overview mounted alongside Timeline on wide viewports,
  // adapts Overview layout via container queries, and collapses to a rail.
  await page.locator('.pf-page-split__primary .ap-page').waitFor();
  await page.locator('.pf-page-split__secondary').waitFor();
  const splitOverflow = await page.locator('.pf-page-split__primary .ap-page').evaluate(el => ({
    page: el.scrollWidth - el.clientWidth,
    width: el.clientWidth,
  }));
  assert.ok(splitOverflow.width >= 320 && splitOverflow.width < 800,
    `Overview renders in a split pane (${splitOverflow.width}px)`);
  assert.ok(splitOverflow.page <= 1, `Split-pane Overview has no horizontal overflow: ${JSON.stringify(splitOverflow)}`);
  await page.locator('.ap-tabs .pf-tab-strip__tab-title').getByText('Sessions', {exact: true}).click();
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  assert.equal(await page.locator('.pf-page-split__secondary').count(), 1,
    'Switching Overview tabs keeps the Timeline split pane open');
  await page.getByRole('button', {name: 'Collapse overview', exact: true}).click();
  await page.locator('.ap-page--collapsed').waitFor();
  await page.screenshot({path: 'artifacts/screenshots/agentprof-web-collapsed.png'});
  const collapsedMetrics = await page.locator('.ap-page--collapsed').evaluate(el => {
    const bubbles = [...el.querySelectorAll('.ap-collapsed-bubble')].map(b => b.getBoundingClientRect());
    const iconSize = getComputedStyle(el.querySelector('.ap-collapsed-btn .pf-icon')).fontSize;
    const borderRight = getComputedStyle(el).borderRightWidth;
    return {
      width: el.closest('.pf-page-split__primary').getBoundingClientRect().width,
      bubbleWidths: bubbles.map(b => Math.round(b.width)),
      iphoneClass: el.classList.contains('ap-page--collapsed-iphone'),
      iconSize,
      borderRight,
    };
  });
  assert.ok(Math.abs(collapsedMetrics.width - 44) <= 2, `Web collapsed Overview rail is 44px wide (got ${collapsedMetrics.width})`);
  assert.deepEqual(collapsedMetrics.bubbleWidths, [32, 32]);
  assert.equal(collapsedMetrics.iphoneClass, false);
  assert.equal(collapsedMetrics.iconSize, '18px');
  assert.equal(collapsedMetrics.borderRight, '1px');
  assert.equal(await page.locator('.ap-page--collapsed').getByRole('button', {name: 'Sessions', exact: true}).getAttribute('aria-pressed'), 'true');
  await page.locator('.ap-page--collapsed').getByRole('button', {name: 'Expand overview', exact: true}).click();
  await page.getByRole('heading', {name: 'Captured sessions', exact: true}).waitFor();
  await action('Settings');
  await page.waitForURL(/#!\/settings/);
  await page.getByRole('button', {name: 'Close settings', exact: true}).waitFor();
  await page.getByRole('button', {name: 'Close settings', exact: true}).click();
  await page.waitForURL(/#!\/agentprof\/sessions/);
  await page.locator('.pf-page-split__secondary').waitFor({state: 'detached'});
  assert.equal(await page.locator('.pf-page-split__secondary').count(), 0);

  // Recent traces (including multi-file comparison archives) appear on Home.
  await more();
  await page.getByRole('button', {name: 'Close recording', exact: true}).click();
  await home().waitFor();
  await page.locator('.ap-home__recent-item').first().waitFor();
  if (await page.locator('.ap-home__recent-toggle').count() > 0) {
    await page.locator('.ap-home__recent-toggle').click();
  }
  await page.locator('.ap-home__recent-count').first().waitFor();
  assert.ok(await page.locator('.ap-home__recent-count').count() >= 1,
    'Multi-file comparison imports retain their file count in Recent traces');
  const recentBeforeDelete = await page.locator('.ap-home__recent-item').count();
  await page.locator('.ap-home__recent-delete').first().click();
  await page.waitForFunction(expected => document.querySelectorAll('.ap-home__recent-item').length === expected,
    recentBeforeDelete - 1);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).webkitTextSizeAdjust), '100%');

  // Exercise the iOS host bridge (`window.agentprofHost`) in a fresh context.
  const iosPage = await browser.newPage({viewport: {width: 932, height: 430}});
  iosPage.on('pageerror', error => errors.push(error.message));
  await iosPage.addInitScript(() => {
    window.__iosState = {actions: [], openedRecent: []};
    window.agentprofHost = {
      platform: 'ios',
      nativeBar: true,
      nativeBarWidth: 62,
      recentTraces: [
        {id: 'ios-1', title: 'run-a.pftrace', files: ['run-a.pftrace', 'run-b.pftrace'], sizeBytes: 24500},
      ],
      setActions(actions) { window.__iosState.actions = actions; },
      onOpenRecentTrace(id) { window.__iosState.openedRecent.push(id); },
    };
  });
  await iosPage.goto('http://127.0.0.1:10000/?testing=1');
  await iosPage.getByRole('heading', {name: 'Open agent recordings', exact: true}).waitFor();
  assert.equal(await iosPage.locator('.ap-home__shortcuts').count(), 0, 'Touch/iOS hides desktop shortcuts');
  assert.equal(await iosPage.locator('.ap-home__example').count(), 9, 'iOS home lists all bundled examples directly');
  assert.equal(await iosPage.locator('.ap-home__example-title').first().textContent(), 'Open end-to-end inference example');
  assert.equal(await iosPage.locator('details.ap-home__cli-details').evaluate(el => el.open), false);
  await iosPage.locator('.ap-home__recent-open').first().click();
  assert.deepEqual(await iosPage.evaluate(() => window.__iosState.openedRecent), ['ios-1']);
  assert.equal(await iosPage.locator('.pf-ui-main > .pf-topbar').isVisible(), false,
    'Web topbar hides while the iOS native bar owns navigation');
  const [iosChooser] = await Promise.all([
    iosPage.waitForEvent('filechooser'),
    iosPage.getByRole('button', {name: 'Open recordings', exact: true}).click(),
  ]);
  assert.equal(await iosPage.locator('input.trace_file').getAttribute('accept'), 'application/octet-stream');
  await iosChooser.setFiles(resolve('artifacts/examples/synthetic.pftrace'));
  await iosPage.getByRole('heading', {name: 'What your trace says about agent activity'}).waitFor({timeout: 60000});
  const iosActionIds = await iosPage.evaluate(() => window.__iosState.actions.map(a => a.id));
  assert.ok(['home', 'search', 'overview', 'timeline', 'query', 'open', 'settings'].every(id => iosActionIds.includes(id)));
  await iosPage.evaluate(() => window.agentprofHost.onRunAction('timeline'));
  await iosPage.waitForURL(/#!\/viewer/);
  await iosPage.evaluate(() => window.agentprofHost.onRunAction('overview'));
  await iosPage.locator('.ap-page--collapsed').waitFor();
  await iosPage.screenshot({path: 'artifacts/screenshots/agentprof-ios-collapsed.png'});
  const iosCollapsedMetrics = await iosPage.locator('.ap-page--collapsed').evaluate(el => {
    const bubbles = [...el.querySelectorAll('.ap-collapsed-bubble')].map(b => b.getBoundingClientRect());
    return {
      width: el.closest('.pf-page-split__primary').getBoundingClientRect().width,
      bubbleWidths: bubbles.map(b => Math.round(b.width)),
      bottomAligned: bubbles.length === 2 && bubbles[1].bottom >= el.getBoundingClientRect().bottom - 26,
      iphoneClass: el.classList.contains('ap-page--collapsed-iphone'),
      iconSize: getComputedStyle(el.querySelector('.ap-collapsed-btn .pf-icon')).fontSize,
      borderRight: getComputedStyle(el).borderRightWidth,
    };
  });
  assert.ok(Math.abs(iosCollapsedMetrics.width - 62) <= 2, `Collapsed rail matches nativeBarWidth=62 (got ${iosCollapsedMetrics.width})`);
  assert.deepEqual(iosCollapsedMetrics.bubbleWidths, [48, 48]);
  assert.equal(iosCollapsedMetrics.bottomAligned, true);
  assert.equal(iosCollapsedMetrics.iphoneClass, true);
  assert.equal(iosCollapsedMetrics.iconSize, '24px');
  assert.equal(iosCollapsedMetrics.borderRight, '0px');
  await iosPage.evaluate(() => window.agentprofHost.onRunAction('home'));
  await iosPage.getByRole('heading', {name: 'Open agent recordings', exact: true}).waitFor();
  assert.equal(await iosPage.locator('.pf-page-split__primary').isVisible(), false,
    'iOS Welcome page renders full width without the collapsed Overview rail');
  assert.equal(await iosPage.locator('.pf-page-split__secondary').evaluate(el => Math.round(el.getBoundingClientRect().width)), 932);
  await iosPage.evaluate(() => window.agentprofHost.onRunAction('overview'));
  await iosPage.getByRole('heading', {name: 'What your trace says about agent activity'}).waitFor();
  await iosPage.evaluate(() => window.agentprofHost.onRunAction('search'));
  assert.equal(await iosPage.locator('.pf-ui-main > .pf-topbar').isVisible(), true,
    'Tapping native Search reveals the omnibox');
  const streamedBytes = Array.from(await readFile('artifacts/examples/synthetic.pftrace'));
  const streamedTitle = await iosPage.evaluate(async bytes => {
    if (typeof window.agentprofHost.onOpenTrace !== 'function') {
      throw new Error('window.agentprofHost.onOpenTrace was not registered');
    }
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
    try {
      await window.agentprofHost.onOpenTrace({url, name: 'ios-streamed.pftrace'});
      return window.app.trace?.traceInfo.traceTitle ?? '';
    } finally {
      URL.revokeObjectURL(url);
    }
  }, streamedBytes);
  assert.ok(streamedTitle.includes('ios-streamed.pftrace'), `Streamed trace loaded (${streamedTitle})`);
  await iosPage.close();

  // Verify PyTorch Profiler trace coexistence under Agent Profiler branding:
  // importing a PyTorch Kineto trace opens /pytorch with its tabs, split
  // Timeline navigation, and topbar Overview toggle while keeping AgentProf branding.
  await page.setViewportSize({width: 1440, height: 1000});
  await page.locator('input.trace_file').setInputFiles(resolve('artifacts/examples/pytorch-synthetic.pftrace'));
  await page.waitForURL(/#!\/pytorch/, {timeout: 60000});
  await page.getByRole('heading', {name: 'What work was captured in this profile?', exact: true}).waitFor({timeout: 60000});
  assert.match(await page.title(), /Agent Profiler$/);
  assert.equal(await page.locator('.pf-pytorch-overview__header h1').count(), 0,
    'PyTorch Overview header omits redundant Overview h1 to match AgentProf');
  assert.equal(await page.locator('label[for="pytorch-profiler-span"]').textContent(), 'Profile',
    'PyTorch Overview uses Profile terminology matching AgentProf');
  assert.equal(await page.locator('.pf-pytorch-overview__actions').getByText(/Query timings/).count(), 0,
    'Query timings is in the More options menu instead of the PyTorch header toolbar');
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await page.locator('.pf-popup:not(.pf-popup--closing)').getByText(/^Query timings/).click();
  await page.getByRole('heading', {name: 'Profile query timings', exact: true}).waitFor();
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await page.locator('.pf-popup:not(.pf-popup--closing)').getByText(/^Query timings/).click();
  await page.getByRole('heading', {name: 'Profile query timings', exact: true}).waitFor({state: 'detached'});
  await page.getByText('NVIDIA H100', {exact: false}).first().waitFor();
  await page.locator('.pf-pytorch-overview__tabs .pf-tab-strip__tab-title').getByText('Operators', {exact: true}).click();
  await page.getByText('aten::mm', {exact: true}).first().waitFor();
  await page.locator('.pf-pytorch-overview__tabs .pf-tab-strip__tab-title').getByText('Memory', {exact: true}).click();
  await page.getByText('Peak usage by device', {exact: true}).waitFor();
  await page.locator('.pf-pytorch-overview__tabs .pf-tab-strip__tab-title').getByText('Accelerator', {exact: true}).click();
  await page.getByText('Device kernels', {exact: true}).waitFor();
  const deviceHeader = page.locator('.pf-pytorch-device-kernels-header').first();
  await checkDisclosure(deviceHeader);
  await deviceHeader.click();
  await page.getByText('gemm_bf16', {exact: true}).first().waitFor();
  const deviceKernel = page.locator('.pf-pytorch-kernel-row').first();
  await checkDisclosure(deviceKernel);
  await deviceKernel.locator('td').nth(2).click();
  await checkDisclosure(deviceKernel, true);
  await deviceKernel.locator('.pf-pytorch-prompt-link').click();
  await checkDisclosure(deviceKernel);
  await deviceKernel.locator('.pf-pytorch-prompt-link').press('Space');
  await checkDisclosure(deviceKernel, true);
  await page.locator('.pf-pytorch-overview__actions').getByRole('button', {name: 'Open timeline'}).click();
  await page.waitForURL(/#!\/viewer/);
  assert.equal(await page.locator('.pf-page-split__primary .pf-pytorch-overview').isVisible(), true,
    'PyTorch Overview stays mounted in the left split pane alongside Timeline');
  await page.locator('.pf-pytorch-overview__actions').getByRole('button', {name: 'Close timeline'}).waitFor();
  await nav().getByRole('button', {name: 'Overview', exact: true}).click();
  await page.locator('.pf-pytorch-overview--collapsed').waitFor();
  const pytorchCollapsedMetrics = await page.locator('.pf-pytorch-overview--collapsed').evaluate(el => {
    const bubbles = [...el.querySelectorAll('.pf-pytorch-collapsed-bubble')].map(b => b.getBoundingClientRect());
    const iconSize = getComputedStyle(el.querySelector('.pf-pytorch-collapsed-btn .pf-icon')).fontSize;
    return {
      width: el.getBoundingClientRect().width,
      bubbleWidths: bubbles.map(b => Math.round(b.width)),
      iconSize,
      borderRight: getComputedStyle(el).borderRightWidth,
    };
  });
  assert.ok(Math.abs(pytorchCollapsedMetrics.width - 44) <= 2,
    `PyTorch collapsed Overview rail matches AgentProf 44px width (got ${pytorchCollapsedMetrics.width})`);
  assert.deepEqual(pytorchCollapsedMetrics.bubbleWidths, [32, 32]);
  assert.equal(pytorchCollapsedMetrics.iconSize, '18px');
  assert.equal(pytorchCollapsedMetrics.borderRight, '1px');
  assert.equal(
    await page.locator('.pf-pytorch-overview--collapsed').getByRole('button', {name: 'Accelerator', exact: true}).getAttribute('aria-pressed'),
    'true',
  );
  await page.locator('.pf-pytorch-overview--collapsed').getByRole('button', {name: 'Operators', exact: true}).click();
  await page.locator('.pf-pytorch-overview__tabs').waitFor();
  await page.getByText('aten::mm', {exact: true}).first().waitFor();
  await page.locator('.pf-pytorch-overview__actions').getByRole('button', {name: 'Close timeline'}).click();
  await page.waitForURL(/#!\/pytorch/);

  // Several plugins offer a start page for the Glimmer example. However it is
  // opened, only the winning page may load, and only once.
  {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const startPage = await context.newPage();
    startPage.setDefaultTimeout(120_000);
    startPage.on('pageerror', error => errors.push(error.message));
    await startPage.addInitScript(() => {
      const seen = new Set();
      window.loadScreens = [];
      new MutationObserver(() => {
        for (const screen of document.querySelectorAll('.pf-pytorch-loading[role="status"]')) {
          if (seen.has(screen)) continue;
          seen.add(screen);
          window.loadScreens.push(screen.closest('.ap-page') ? 'Agent Profiler' : 'PyTorch Profiler');
        }
      }).observe(document, {childList: true, subtree: true});
    });
    const loaded = async (route, how, plugin = 'Agent Profiler') => {
      await startPage.waitForFunction(id => Boolean(window.app?.trace && !window.app.isLoadingTrace) &&
        (id === null || location.hash.includes(`agentprof_example=${id}`)), route ?? null);
      await startPage.locator('.ap-tabs, .pf-pytorch-overview__tabs').first().waitFor();
      assert.deepEqual(await startPage.evaluate(() => window.loadScreens.splice(0)), [plugin],
        `One loading screen when the ${route ?? 'cached'} example is opened by ${how}`);
    };
    const open = async (name, route, how) => {
      await startPage.evaluate(id => {void window.app.commands.runCommand(id);}, `dev.agentprof.Agentprof.${name}`);
      await loaded(route, how);
    };
    await startPage.goto('http://127.0.0.1:10000/');
    await startPage.locator('.ap-home__example').first().waitFor();
    await open('OpenEndToEndExample', 'glimmer', 'choosing it on the front page');
    await startPage.reload();
    await loaded('glimmer', 'reloading');
    // Reload a cached recording on its PyTorch page. Loading ends on the start page.
    const cacheKey = await startPage.evaluate(() => {
      const {cached, uuid} = window.app.trace.traceInfo;
      return cached ? uuid : undefined;
    });
    assert.ok(cacheKey, 'The example is cached');
    await startPage.goto('about:blank');
    await startPage.goto(`http://127.0.0.1:10000/#!/pytorch?local_cache_key=${cacheKey}`);
    await startPage.waitForURL(/#!\/agentprof\?local_cache_key=/);
    await loaded(undefined, 'reloading on its PyTorch page');
    await open('OpenClaudeExample', 'claude', 'replacing another recording');
    await open('OpenEndToEndExample', 'glimmer', 'replacing another recording');
    // A link to an example opens the page it names, also after a reload.
    for (const [route, example, selected, plugin] of [
      ['/agentprof/turns', 'glimmer', 'Turns'],
      ['/agentprof/tools', 'claude', 'Tools'],
      ['/viewer', 'glimmer', 'Summary'],
      ['/pytorch/functions', 'sglang', 'Functions', 'PyTorch Profiler'],
    ]) {
      const link = `#!${route}?agentprof_example=${example}`;
      await startPage.goto('about:blank');
      await startPage.goto(`http://127.0.0.1:10000/${link}`);
      for (const how of [`the link ${link}`, `reloading ${link}`]) {
        await loaded(example, how, plugin);
        await startPage.waitForFunction(hash => location.hash === hash, link);
        await startPage.locator('.pf-tab-strip__tab--active').getByText(selected, {exact: true}).waitFor();
        if (how.startsWith('the')) await startPage.reload();
      }
    }
    await startPage.goto('about:blank');
    await startPage.goto('http://127.0.0.1:10000/#!/agentprof?agentprof_example=glimmer');
    await loaded('glimmer', 'its link');
    // The split view is on by default. Turning it off must survive a reload.
    const splitView = () => startPage.evaluate(() => window.app.settings.get('splitSecondaryPages').get());
    assert.equal(await splitView(), true);
    await startPage.evaluate(() => window.app.settings.get('splitSecondaryPages').set(false));
    await startPage.reload();
    await loaded('glimmer', 'reloading without the split view');
    assert.equal(await splitView(), false);
    assert.equal(await startPage.locator('.pf-page-split').count(), 0);
    await context.close();
  }

  // The Glimmer example opens three recordings and preloads the steps of one response.
  page.setDefaultTimeout(120_000);
  await more();
  // Loading is too quick to wait for its progress, so keep what it showed.
  await page.evaluate(() => {
    window.loadProgress = new Set();
    window.loadObserver = new MutationObserver(() => {
      const progress = document.querySelector('.ap-loading-profile .pf-pytorch-loading');
      if (progress?.querySelector('[role="progressbar"][aria-valuenow]')) window.loadProgress.add(progress.textContent);
    });
    window.loadObserver.observe(document.body, {subtree: true, childList: true, characterData: true, attributes: true});
  });
  await page.getByRole('button', {name: 'Open end-to-end inference example'}).click();
  await page.waitForURL(/#!\/agentprof\?.*agentprof_example=glimmer/);
  await overview().waitFor();
  const progress = await page.evaluate(() => {
    window.loadObserver.disconnect();
    return [...window.loadProgress].join('\n');
  });
  assert.match(progress, /Step \d+ of 21 · \d+%/);
  // The profiler's steps are listed like they are in the PyTorch Profiler.
  for (const label of ['Linked batches & stage totals', 'CPU operators', 'Recording waterfall', 'Model response steps']) {
    assert.ok(progress.includes(label), `Loading lists ${label}`);
  }
  await page.reload();
  await page.waitForFunction(() => Boolean(window.app.trace && !window.app.isLoadingTrace));
  await page.waitForURL(/#!\/agentprof\?.*agentprof_example=glimmer/);
  await overview().waitFor();
  // GPU data must reach the rows that the recording describes, whichever of
  // the GPU and TrackEvent plugins loads first.
  const gpuTracks = await page.evaluate(() => {
    const {trace} = window.app;
    const gpu = trace.defaultWorkspace.tracks.children.find(node => node.name === 'NVIDIA H100');
    return gpu?.children.map(node => [node.name, node.children.filter(child =>
      trace.tracks.getTrack(child.uri)?.tags?.trackIds?.length).length]);
  });
  assert.deepEqual(gpuTracks, [['Frequency', 0], ['Memory', 0], ['Channels', 3], ['Counters', 4]]);
  // Each CUDA stream shows its annotations and GPU events in one row, and
  // selecting either one leads to a visible row.
  const streams = await page.evaluate(async () => {
    const {trace} = window.app;
    const rows = [];
    for (const node of trace.defaultWorkspace.flatTracks) {
      if (!node.name.startsWith('Stream #')) continue;
      const dataset = trace.tracks.getTrack(node.uri).renderer.getDataset();
      const result = await trace.engine.query(`SELECT COUNT(*) AS slices,
        SUM(category = 'gpu_user_annotation') AS annotations,
        MIN(CASE WHEN category = 'gpu_user_annotation' THEN id END) AS annotation,
        MIN(CASE WHEN category IS NOT 'gpu_user_annotation' THEN id END) AS event
        FROM (${dataset.query()})`);
      const row = result.iter({});
      const visible = [];
      for (const column of ['annotation', 'event']) {
        const id = row.get(column);
        const match = id === null ? undefined : await trace.selection.resolveSqlEvent('slice', Number(id));
        visible.push(match !== undefined && trace.defaultWorkspace.getTrackByUri(match.trackUri) !== undefined);
      }
      rows.push([node.name, node.children.length, Number(row.get('annotations')), Number(row.get('slices')), ...visible]);
    }
    return rows;
  });
  assert.deepEqual(streams, [
    ['Stream #13', 0, 118, 3431, true, true],
    ['Stream #29', 0, 5, 31, true, true],
    ['Stream #37', 0, 3, 6, true, true],
  ]);
  // Groups that lost all rows to the agent groups must not stay behind.
  assert.deepEqual(await page.evaluate(() => window.app.trace.defaultWorkspace.flatTracks
    .filter(node => node.isSummary && !node.hasChildren).map(node => node.fullPath.join(' / '))), []);
  const profileSummary = page.locator('.ap-card').filter({has: page.getByRole('heading',
    {name: 'What happened in this profile?', exact: true})});
  const inferenceSummary = profileSummary.getByRole('region', {name: 'SGLang inference'});
  await inferenceSummary.getByText('1 matched response · 3 recorded steps').waitFor();
  const agentTimings = page.locator('.ap-profile-load-timings');
  assert.equal(await agentTimings.count(), 0);
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await openPopup().getByText(/^Query timings/).click();
  await agentTimings.getByRole('heading', {name: 'Profile query timings'}).waitFor();
  await agentTimings.getByText(/Model response steps/).waitFor();
  await agentTimings.getByText(/Recording waterfall/).waitFor();
  await agentTimings.getByText(/CPU operators/, {exact: false}).first().waitFor();
  await page.locator('.ap-navigation-actions').getByRole('button', {name: 'More options', exact: true}).click();
  await openPopup().getByText(/^Query timings/).click();
  await agentTimings.waitFor({state: 'detached'});
  await inferenceSummary.locator('[data-vendor="nvidia"] svg').waitFor();
  await inferenceSummary.getByRole('button', {name: /Open Accelerator: .*H100/}).click();
  await page.waitForURL(/#!\/agentprof\/inference\/accelerator/);
  await page.getByText('Device kernels', {exact: true}).first().waitFor();
  await page.reload();
  await page.waitForFunction(() => Boolean(window.app.trace && !window.app.isLoadingTrace));
  await page.getByText('Device kernels', {exact: true}).first().waitFor();
  await page.evaluate(() => {
    const engine = window.app.trace.engine;
    const original = engine.query.bind(engine);
    window.lateInferenceQueries = 0;
    engine.query = sql => {
      if (sql.includes('dev_agentprof_step_evidence') || sql.includes('dev_agentprof_profile_steps') ||
          sql.includes('dev_agentprof_message_steps')) {
        window.lateInferenceQueries++;
      }
      return original(sql);
    };
    window.restoreInferenceQueries = () => {engine.query = original;};
  });
  const hybridTabs = page.locator('.ap-tabs > .pf-tab-strip .pf-tab-strip__tab-title');
  const inferenceTabs = page.locator('.ap-inference-tabs > .pf-tab-strip .pf-tab-strip__tab-title');
  await hybridTabs.getByText('Inference', {exact: true}).waitFor();
  for (const label of ['Overview', 'Steps', 'Functions', 'Operators', 'Tensors', 'Accelerator']) {
    assert.equal(await hybridTabs.getByText(label, {exact: true}).count(), 0);
    await inferenceTabs.getByText(label, {exact: true}).waitFor();
  }
  const profileTitle = await page.locator('#agentprof-profile').innerText();
  await hybridTabs.getByText('Summary', {exact: true}).click();
  await inferenceSummary.getByRole('button', {name: 'Explore inference', exact: true}).click();
  await page.waitForURL(/#!\/agentprof\/inference\?/);
  const work = page.locator('.ap-engine-analysis .ap-inference-work');
  await work.getByRole('columnheader', {name: 'Prefill (EXTEND) · summed GPU work'}).waitFor();
  await work.getByRole('columnheader', {name: 'Decode · summed GPU work'}).waitFor();
  const inferenceHeadings = await page.locator('.ap-inference-tabs .pf-card h2').allTextContents();
  assert.equal(inferenceHeadings[0], 'What inference work was captured in this profile?');
  const acceleration = inferenceHeadings.indexOf('How well was this workload accelerated?');
  assert.ok(acceleration > 0);
  assert.equal(inferenceHeadings[acceleration + 1], 'How was GPU work distributed across inference stages?');
  await page.getByRole('button', {name: 'Explore steps'}).click();
  await page.waitForURL(/#!\/agentprof\/inference\/steps/);
  await page.getByRole('button', {name: 'Prefill (EXTEND) #5497'}).waitFor();
  assert.equal(await page.locator('.ap-engine-analysis .ap-inference-step').count(), 3);
  const firstInfStep = page.locator('.ap-engine-analysis .ap-inference-step').first();
  await firstInfStep.getByText('New tokens 336', {exact: true}).waitFor();
  await firstInfStep.getByText('Total KV 2,276', {exact: true}).waitFor();
  await firstInfStep.getByText(/ms batch GPU/).waitFor();
  await firstInfStep.locator('.ap-step-stages-bar').waitFor();
  await inferenceTabs.getByText('Functions', {exact: true}).click();
  await page.waitForURL(/#!\/agentprof\/inference\/functions/);
  await page.getByRole('heading', {name: 'Recorded functions', exact: true}).waitFor();
  assert.equal(await page.locator('#agentprof-profile').innerText(), profileTitle);
  assert.equal(await page.locator('.pf-pytorch-overview__header').count(), 0);
  assert.equal(await page.locator('.ap-toolbar-actions').getByRole('button', {name: 'Open timeline'}).count(), 1);
  await hybridTabs.getByText('Summary', {exact: true}).click();
  await inferenceSummary.getByRole('button', {name: 'Explore SGLang inference in Turns'}).click();
  await page.waitForURL(/#!\/agentprof\/turns.*agentprof_example=glimmer/);
  await page.getByRole('button', {name: /^Expand turn /}).first().click();
  const models = page.getByRole('button', {name: 'Model response, SGLang · 3 steps captured', exact: true});
  const model = models.first();
  await model.waitFor();
  assert.equal(await models.count(), 1);
  assert.equal(await model.getAttribute('aria-expanded'), 'false');
  const responseRow = page.locator('.ap-turn-event[data-row-action]').filter({has: models}).first();
  const inferencePreview = responseRow.locator('.ap-response-inference');
  const engineBadge = responseRow.locator('.ap-response-actions .ap-response-engine');
  await engineBadge.locator('[data-vendor="nvidia"] svg').waitFor();
  await inferencePreview.getByText('1 prefill · 2 decode', {exact: true}).waitFor();
  await inferencePreview.getByText('Server: 2,276 in / 2 out', {exact: true}).waitFor();
  // The prompt is visible; reply text stays hidden until the response row is expanded.
  await page.getByText(/^Fix lru\.py so test_lru\.py passes\./).waitFor();
  assert.equal(await page.locator('.ap-turn-reply').count(), 0, 'Replies stay hidden while response rows are collapsed');
  await checkDisclosure(responseRow);
  // Only one response was profiled. The others have their reply.
  const plain = page.getByRole('button', {name: 'Model response', exact: true}).first();
  await plain.click();
  await page.locator('.ap-turn-reply').getByText(/inspecting the implementation and tests/).waitFor();
  await plain.click();
  await responseRow.getByText('SGLang · 3 steps captured', {exact: true}).click();
  await page.getByRole('button', {name: 'Model response, SGLang · 3 steps captured', expanded: true}).waitFor();
  await page.getByRole('button', {name: 'Explore inference for this response'}).click();
  await page.waitForURL(/#!\/agentprof\/inference\/steps/);
  const responseFilter = page.locator('.ap-engine-analysis').getByRole('button', {name: 'Inference response', exact: true});
  assert.match(await responseFilter.getAttribute('title') ?? '', /^Model response #\d+$/);
  await page.getByRole('button', {name: 'Prefill (EXTEND) #5497'}).waitFor();
  assert.equal(await page.locator('.ap-engine-analysis .ap-inference-step').count(), 3);
  await hybridTabs.getByText('Turns', {exact: true}).click();
  // The turn and the response are still open, framed inside .ap-turn-response--open, without a Matched by box and with stage bars on step rows.
  await page.locator('.ap-turn-response--open > .ap-turn-response-body').first().waitFor();
  await page.locator('.ap-inference-metric').filter({hasText: 'Server prompt tokens'}).waitFor();
  assert.equal(await page.locator('.ap-inference-metric').filter({hasText: 'Matched by'}).count(), 0);
  assert.equal(await page.locator('.ap-inference-step').count(), 3);
  await page.locator('.ap-inference-step .ap-step-stages-bar').first().waitFor();
  await page.locator('.ap-inference-step .ap-inference-step-gpu').first().waitFor();
  const step = page.locator('.ap-inference-step').first();
  const prefill = step.getByRole('button', {name: 'Prefill (EXTEND) #5497', exact: true});
  await checkDisclosure(step.locator('.ap-inference-summary').first());
  await prefill.click();
  await step.getByRole('button', {name: 'Prefill (EXTEND) #5497', expanded: true}).waitFor();
  assert.equal(await step.getByRole('button', {name: /Stage breakdown|linked kernels/}).count(), 0);
  const measured = step.locator('.ap-stage-section').first();
  await measured.getByText('Measured batch work', {exact: true}).waitFor();
  const stageNames = async () => (
    await measured.locator('> .pf-pytorch-workload-table-wrap > table > tbody > tr.ap-stage-line > td:first-child').allTextContents()
  ).map((t) => t.replace(/^(chevron_right|expand_more)/, '').trim());
  assert.deepEqual(
    await stageNames(),
    ['Embedding', 'Attention', 'Dense FFN', 'LM head', 'Unattributed'],
    'Expanded step stages default to execution order with Unattributed last',
  );
  await measured.getByRole('columnheader', {name: 'Summed GPU work'}).click();
  await measured.locator('th[aria-sort="descending"]', {hasText: 'Summed GPU work'}).waitFor();
  assert.equal((await stageNames())[0], 'Dense FFN', 'Clicking Summed GPU work sorts largest GPU work first');
  await measured.getByRole('columnheader', {name: 'First seen'}).click();
  await measured.locator('th[aria-sort="ascending"]', {hasText: 'First seen'}).waitFor();
  assert.deepEqual(
    await stageNames(),
    ['Embedding', 'Attention', 'Dense FFN', 'LM head', 'Unattributed'],
    'Clicking First seen returns to execution order with Unattributed last',
  );
  assert.equal(await page.evaluate(() => window.lateInferenceQueries), 0,
    'Opening the prepared inference views and the first prefill step uses cached results');
  await page.evaluate(() => window.restoreInferenceQueries());
  for (const [label, count] of [['Attention', 715], ['Dense FFN', 312], ['LM head', 8], ['Unattributed', 20]]) {
    const row = measured.locator('.ap-stage-line').filter({has: page.getByText(label, {exact: true})});
    await row.getByText(String(count), {exact: true}).waitFor();
  }
  await measured.getByText(/Stage labels cover .* of summed GPU work/).waitFor();
  await measured.getByText('Unattributed', {exact: true}).click();
  await measured.getByText('No enclosing stage or operation', {exact: true}).click();
  await measured.locator('.pf-pytorch-kernel-row').first().waitFor();
  await measured.getByText('Unattributed', {exact: true}).click();
  for (const label of ['Dense FFN', 'gate_up_proj']) {
    await measured.getByText(label, {exact: true}).click();
  }
  const groups = measured.locator('.pf-pytorch-kernel-row');
  await groups.first().waitFor();
  assert.equal(await groups.count(), 1);
  await checkDisclosure(groups.first());
  await groups.first().click();
  await checkDisclosure(groups.first(), true);
  const launches = measured.locator('.pf-pytorch-call-instances').first();
  await checkDisclosure(launches.locator('.pf-pytorch-device-row'));
  assert.equal(await responseRow.evaluate(el => el.matches(':hover')), false);
  // One launch per layer. Layers are a column instead of a level.
  await launches.getByText('52 launches', {exact: true}).waitFor();
  await launches.getByRole('button', {name: 'Launch instances', exact: true}).click();
  await launches.getByText('10 of 52 launches', {exact: true}).waitFor();
  await launches.getByRole('columnheader', {name: 'Layer'}).click();
  assert.deepEqual(await launches.locator('tbody td[data-label="Layer"]').allTextContents(),
    Array.from({length: 10}, (_, layer) => String(layer)));
  const instance = measured.locator('.pf-pytorch-call-instances .pf-pytorch-session-row').first();
  await checkDisclosure(instance);
  await instance.locator('td').nth(2).click();
  await measured.getByRole('button', {name: 'Open CPU launch in timeline'}).waitFor();
  const decode = page.locator('.ap-inference-step').nth(1);
  const decodeButton = decode.getByRole('button', {name: 'DECODE #5498', exact: true});
  await decodeButton.click();
  const decodeStages = decode.locator('.ap-stage-section').first();
  await decodeStages.getByText('Attention', {exact: true}).click();
  await decodeStages.getByText('radix_attention', {exact: true}).click();
  await decode.locator('.pf-pytorch-kernel-row').nth(5).waitFor();
  assert.equal(await decode.locator('.pf-pytorch-kernel-row').count(), 6);
  await decodeButton.click();
  await decode.getByRole('button', {name: 'DECODE #5498', expanded: false}).waitFor();
  const kernelId = Number(await instance.getAttribute('data-slice-id'));
  await instance.locator('.pf-pytorch-timeline-link').click();
  await page.waitForFunction(id => {
    const trace = window.app.trace;
    const selection = trace.selection.selection;
    if (selection.kind !== 'track_event' || selection.eventId !== id) return false;
    const track = trace.defaultWorkspace.getTrackByUri(selection.trackUri);
    if (!track || trace.currentWorkspace !== trace.defaultWorkspace) return false;
    for (let node = track.parent; node; node = node.parent) if (node.collapsed) return false;
    return true;
  }, kernelId);
  assert.equal(await page.evaluate(() => {
    const trace = window.app.trace;
    return trace.workspaces.all.length === 1 && trace.workspaces.all[0] === trace.defaultWorkspace;
  }), true, 'Combined traces use only the default workspace');
  assert.equal(await page.evaluate(async () => {
    const trace = window.app.trace;
    const result = await trace.engine.query("SELECT id FROM slice WHERE name = 'sglang.step' AND category = 'user_annotation' LIMIT 1");
    const event = await trace.selection.resolveSqlEvent('slice', Number(result.iter({}).get('id')));
    return event !== undefined && trace.defaultWorkspace.getTrackByUri(event.trackUri) !== undefined;
  }), true, 'SGLang CPU annotations also have a track in Default');

  assert.deepEqual(errors, [], 'Browser reported JavaScript errors');
  console.log('PASS browser: real harness examples, recorded-file merge, overview, reload, model/tool drill-down, file import, narrow layout, session summaries, native process labels, context composition and filters across four harnesses, timeline links and older trace fallback');
} catch (error) {
  if (page) {
    await mkdir('artifacts/screenshots', {recursive: true});
    await page.screenshot({path: 'artifacts/screenshots/agentprof-failure.png'});
    console.error(await page.locator('body').innerText());
  }
  throw error;
} finally {
  await browser?.close();
  server?.kill();
}

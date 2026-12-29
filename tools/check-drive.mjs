// SPDX-License-Identifier: Apache-2.0
// Google Drive support in a real browser, with a simulated Google.
import {createRequire} from 'node:module';
import {spawn, spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {encode} from '../third_party/overlays/perfetto/ui/src/agentprof_report/codec.ts';
import {FakeGoogle} from './fake-google.mjs';

const require = createRequire(resolve('third_party/src/perfetto/ui/package.json'));
const {chromium} = require('@playwright/test');
const server = process.argv.includes('--existing-server') ? undefined : spawn('python3', ['-m', 'http.server', '10000', '--bind', '127.0.0.1',
  '--directory', resolve('third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
const URL_ROOT = 'http://127.0.0.1:10000/';
const CLIENT_ID = '123456789012-abc123.apps.googleusercontent.com';
const API_KEY = 'AIza-made-up-key-for-tests-0123456789ab';
const work = await mkdtemp(join(tmpdir(), 'agentprof-drive-'));
let browser;
try {
  for (let i = 0; i < 50; i++) {
    if (server && server.exitCode !== null) throw new Error('Test server failed; check whether port 10000 is occupied');
    try { if ((await fetch(URL_ROOT)).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({headless: true});
  await mkdir('artifacts/screenshots', {recursive: true});
  const errors = [];
  // Someone's browser. Requests to Google that aren't simulated fail the check.
  const person = async (google, account, behavior = {}) => {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block',
      permissions: ['clipboard-read', 'clipboard-write']});
    const outside = [];
    await context.route(url => url.protocol !== 'file:' && url.hostname !== '127.0.0.1', route => {
      outside.push(route.request().url());
      return route.abort();
    });
    await google.install(context, {account, blockPopups: true, ...behavior});
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', error => errors.push(error.message));
    return {page, context, outside};
  };
  const run = (page, command, ...args) => page.evaluate(([command, args]) => {
    void window.app.commands.runCommand(command, ...args);
  }, [command, args]);
  const ready = page => page.waitForFunction(() => window.app?.commands?.hasCommand('dev.agentprof.SetUpGoogleDrive'));

  // Setting up: nothing from Google before the values are there, and the test
  // names the step that is wrong.
  {
    const google = new FakeGoogle();
    const {page, context, outside} = await person(google, 'ann@example.com');
    await page.goto(URL_ROOT);
    await ready(page);
    await run(page, 'dev.agentprof.SetUpGoogleDrive');
    const dialog = page.locator('.ap-drive');
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => window.google), undefined, 'No Google scripts without a project');
    const [client, key] = [dialog.getByLabel('Client ID'), dialog.getByLabel('API key')];
    const test = async expected => {
      await dialog.getByRole('button', {name: 'Test connection'}).click();
      await dialog.locator('.ap-drive__steps').getByText(expected).waitFor();
    };
    await client.fill('wrong');
    await test('The client ID should look like');
    await client.fill(CLIENT_ID);
    await key.fill(API_KEY);
    await page.waitForFunction(() => window.google?.picker);
    google.keyProblem = {status: 403, reason: 'API_KEY_HTTP_REFERRER_BLOCKED'};
    await test('The API key doesn’t allow this page');
    await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-setup.png'});
    google.keyProblem = undefined;
    await test('API key');
    await dialog.getByText('This works.').waitFor();
    assert.equal(await page.evaluate(() => window.fakeGoogle.clientId), CLIENT_ID);
    await page.reload();
    await ready(page);
    assert.equal(await page.evaluate(() => window.google), undefined, 'Nothing is loaded until it is used');
    await run(page, 'dev.agentprof.SetUpGoogleDrive');
    assert.equal(await dialog.getByLabel('Client ID').inputValue(), CLIENT_ID, 'The values are kept');
    assert.deepEqual(outside, []);
    await context.close();
    console.log('  setting up');
  }

  // A recording and a UI state that Ann saved.
  const TRACE = await readFile('examples/claude-coding/coding.pftrace');
  const opened = page => page.waitForFunction(() => window.app?.trace && !window.app.isLoadingTrace);
  const save = page => page.evaluate(() => window.app.commands.runCommand('dev.agentprof.SaveUiState', false));
  let saved;
  {
    const {page, context} = await person(new FakeGoogle(), 'ann@example.com');
    await page.goto(URL_ROOT);
    await ready(page);
    await page.locator('input.trace_file').setInputFiles({name: 'coding.pftrace', mimeType: 'application/octet-stream', buffer: TRACE});
    await opened(page);
    await page.locator('.pf-tab-strip__tab-title').getByText('Turns', {exact: true}).click();
    await page.locator('.ap-disclosure-toggle').first().click();
    await page.locator('.ap-turn-event').first().waitFor();
    saved = await save(page);
    await context.close();
  }
  // The page, open rows and timeline are as saved. Titles come from Drive.
  const looksSaved = async page => {
    await opened(page);
    await page.locator('.ap-turn-event').first().waitFor();
    const {trace, scroll, ...now} = JSON.parse(await save(page));
    const {trace: _, scroll: __, ...before} = JSON.parse(saved);
    assert.deepEqual(now, before);
  };
  const linkTo = (ids, project = true) => `${URL_ROOT}?${new URLSearchParams({state: JSON.stringify({ids}),
    ...(project && {drive_client: CLIENT_ID, drive_key: API_KEY})})}`;
  const click = (page, name) => page.getByRole('button', {name, exact: true}).click();
  const shared = permissions => {
    const google = new FakeGoogle();
    const file = {owner: 'ann@example.com', permissions};
    const ids = [google.add({...file, name: 'coding.pftrace', data: TRACE}), google.add({...file, name: 'coding.ui-state.json', data: saved})];
    return {google, ids};
  };
  const BOB = {type: 'user', role: 'reader', emailAddress: 'bob@example.com'};
  const ANYONE = {type: 'anyone', role: 'reader'};

  // A public link needs no Google account and no Google scripts. The user agrees
  // to the project once.
  {
    const {google, ids} = shared([ANYONE]);
    const {page, context, outside} = await person(google, 'bob@example.com');
    await page.goto(linkTo(ids));
    await page.getByText('123456789012').waitFor();
    assert.deepEqual(google.requests, [], 'Nothing goes to Google before the user agrees');
    await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-ask.png'});
    await click(page, 'Continue');
    await looksSaved(page);
    assert.equal(await page.evaluate(() => window.app.trace.traceInfo.traceTitle), 'coding.pftrace');
    assert.equal(await page.evaluate(() => window.google), undefined);
    assert.equal(new URL(page.url()).search, '', 'The link leaves the address bar once the trace is open');
    await page.reload();
    await looksSaved(page);
    await page.goto('about:blank');
    await page.goto(linkTo(ids));
    await looksSaved(page);
    assert.deepEqual(outside, []);
    await context.close();
    console.log('  public link');
  }

  // A private link: sign in, then select both files at once.
  {
    const {google, ids} = shared([BOB]);
    const {page, context} = await person(google, 'bob@example.com');
    await page.goto(linkTo(ids));
    // The click on Continue also allows the sign-in window.
    await click(page, 'Continue');
    await page.getByText('both files: the recording and its UI state').waitFor();
    await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-pick.png'});
    await click(page, 'Select files');
    await looksSaved(page);
    const {signIns, pickers} = await page.evaluate(() => window.fakeGoogle);
    assert.equal(signIns, 1);
    assert.deepEqual(pickers.map(({ids, setAppId}) => ({ids, setAppId})), [{ids, setAppId: '123456789012'}]);
    // From now on, the cached token opens the link directly without signing in again
    // or loading Google's scripts.
    await page.goto('about:blank');
    await page.goto(linkTo(ids));
    await looksSaved(page);
    assert.equal(await page.evaluate(() => window.google), undefined);

    // Once the cached token expires (or is rejected with 401), the UI asks to sign in again.
    await page.evaluate(() => {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith('agentprof-drive-token:')) localStorage.removeItem(key);
      }
    });
    await page.goto('about:blank');
    await page.goto(linkTo(ids));
    await click(page, 'Sign in');
    await looksSaved(page);
    await context.close();
    console.log('  private link');
  }

  // What can go wrong says so, and trying again works.
  {
    const {google, ids} = shared([BOB]);
    const {page, context} = await person(google, 'bob@example.com', {signInError: 'popup_closed'});
    const problem = async text => {
      await page.getByText(text).waitFor();
      await click(page, 'OK');
    };
    await page.goto(linkTo(ids));
    await click(page, 'Continue');
    await problem('closed before sign-in finished');
    assert.equal(page.url(), linkTo(ids), 'The link stays for another try');

    await page.reload();
    await page.evaluate(() => {window.fakeGoogle.signInError = undefined; window.fakeGoogle.picks = ['cancel'];});
    await click(page, 'Sign in');
    await click(page, 'Select files');
    await page.getByText('If the picker is empty').waitFor();
    await click(page, 'Cancel');
    await problem('its files were not selected');

    // Only the recording is selected (reuses the cached sign-in token).
    await page.reload();
    await page.evaluate(() => {window.fakeGoogle.signInError = undefined; window.fakeGoogle.picks = ['first'];});
    await click(page, 'Select files');
    await page.getByText('Select the UI state').waitFor();
    await click(page, 'Open without the UI state');
    await opened(page);
    await problem('its file could not be opened');
    assert.equal(await page.evaluate(() => window.app.trace.traceInfo.traceTitle), 'coding.pftrace');
    await context.close();

    // Not shared with this person at all.
    const other = await person(google, 'eve@example.com', {blockPopups: false});
    await other.page.goto(linkTo(ids));
    await click(other.page, 'Continue');
    await click(other.page, 'Select files');
    await other.page.getByText('may not be shared with this Google account').waitFor();
    assert.equal(await other.page.evaluate(() => Boolean(window.app.trace)), false);
    await other.context.close();

    // No network, and no project.
    google.problem = google.keyProblem = {status: 500, reason: 'backendError'};
    const offline = await person(google, 'bob@example.com', {blockPopups: false});
    await offline.page.goto(linkTo(ids));
    await click(offline.page, 'Continue');
    await offline.page.getByText('Simulated: backendError').waitFor();
    await offline.page.goto('about:blank');
    await offline.page.goto(linkTo(ids, false));
    await offline.page.getByText('needs a Google Cloud project').waitFor();
    await offline.context.close();
    console.log('  problems');
  }

  // Choosing files in Drive, in any order. Home page gains a button once Drive is enabled.
  {
    const {google, ids} = shared([]);
    const {page, context} = await person(google, 'ann@example.com', {browse: [...ids].reverse()});
    await page.goto(URL_ROOT);
    await ready(page);
    assert.equal(await page.locator('.ap-home__open-drive').count(), 0, 'Home Drive button is hidden before setup');
    await page.getByRole('button', {name: 'More options'}).click();
    await page.getByRole('button', {name: 'Open from Google Drive'}).click();
    const dialog = page.locator('.ap-drive');
    await dialog.getByLabel('Client ID').fill(CLIENT_ID);
    await dialog.getByLabel('API key').fill(API_KEY);
    await click(page, 'Done');
    const homeDriveButton = page.locator('.ap-home__open-drive');
    await homeDriveButton.waitFor();
    await homeDriveButton.click();
    await click(page, 'Select files');
    await looksSaved(page);
    await context.close();
    console.log('  choosing files');
  }

  // Ann shares what she sees, and Bob opens the link.
  {
    const google = new FakeGoogle();
    const ann = await person(google, 'ann@example.com');
    const {page} = ann;
    await page.goto(URL_ROOT);
    await ready(page);
    await page.evaluate(([clientId, apiKey]) => {
      const {settings} = window.app;
      settings.get('dev.agentprof.Agentprof#DriveClientId').set(clientId);
      settings.get('dev.agentprof.Agentprof#DriveApiKey').set(apiKey);
    }, [CLIENT_ID, API_KEY]);
    await page.locator('input.trace_file').setInputFiles({name: 'coding.pftrace', mimeType: 'application/octet-stream', buffer: TRACE});
    await opened(page);
    await page.locator('.pf-tab-strip__tab-title').getByText('Turns', {exact: true}).click();
    await page.locator('.ap-disclosure-toggle').first().click();
    await page.locator('.ap-turn-event').first().waitFor();
    const share = async setUp => {
      await page.locator('.ap-navigation-actions > button[aria-label="Share with Google Drive"]').click();
      const dialog = page.locator('.ap-drive');
      await dialog.getByText('It can contain prompts').waitFor();
      await setUp?.(dialog);
      await dialog.getByRole('button', {name: 'Upload and create link'}).click();
      await dialog.getByRole('button', {name: 'Copy link'}).waitFor();
      return dialog;
    };
    const uploads = () => google.requests.filter(request => request.startsWith('POST /upload')).length;

    // Nothing is uploaded before the click.
    let dialog = await share(async dialog => {
      assert.deepEqual(google.requests, []);
      await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-share.png'});
    });
    assert.equal(uploads(), 2);
    assert.deepEqual([...google.files.values()].map(({name}) => name), ['coding.pftrace', 'coding.pftrace.ui-state.json']);
    assert.ok([...google.files.values()][0].data.equals(TRACE), 'The recording is uploaded as it is');
    await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-link.png'});
    await dialog.getByRole('button', {name: 'Copy link'}).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(await dialog.getByLabel('Link').inputValue(), link);
    await dialog.getByRole('button', {name: 'Choose who can open it'}).click();
    const [recording, state] = google.files.keys();
    assert.deepEqual(await page.evaluate(() => window.fakeGoogle.shared), [[recording, state]], "Google's dialog shares both files");
    for (const file of google.files.values()) file.permissions.push({...BOB, id: 'bob'});

    const bob = await person(google, 'bob@example.com');
    await bob.page.goto(link);
    await click(bob.page, 'Continue');
    await click(bob.page, 'Select files');
    await looksSaved(bob.page);
    await bob.context.close();

    // Sharing again uploads only the new state, with the same readers. Another
    // reload doesn't change that.
    await page.reload();
    await opened(page);
    dialog = await share();
    assert.equal(uploads(), 3);
    const third = [...google.files.values()].at(-1);
    assert.deepEqual(third.permissions.map(({role, emailAddress}) => [role, emailAddress]),
      [['owner', 'ann@example.com'], ['reader', 'bob@example.com']]);
    await click(page, 'Close');

    // For anyone with the link. This uploads another copy of the recording, so
    // that the first one stays private.
    const isPublic = () => [...google.files.values()].map(({permissions}) => permissions.some(({type}) => type === 'anyone'));
    dialog = await share(dialog => dialog.getByText('Anyone with the link').click());
    assert.equal(uploads(), 5);
    assert.deepEqual(isPublic(), [false, false, false, true, true]);
    const open = await dialog.getByLabel('Link').inputValue();
    const eve = await person(google, 'eve@example.com');
    await eve.page.goto(open);
    await click(eve.page, 'Continue');
    await looksSaved(eve.page);
    assert.equal(await eve.page.evaluate(() => window.google), undefined);
    await eve.context.close();
    await click(page, 'Close');

    // Both copies are used again, and a private link stays private.
    await share(dialog => dialog.getByText('Anyone with the link').click());
    await click(page, 'Close');
    await share();
    await click(page, 'Close');
    assert.deepEqual(isPublic(), [false, false, false, true, true, true, false]);

    // A recording that was deleted in Drive is uploaded again.
    google.files.delete(recording);
    await share();
    assert.equal(uploads(), 9);
    await click(page, 'Close');

    // A failed upload says why, and can be tried again.
    google.problem = {status: 403, reason: 'storageQuotaExceeded'};
    await page.locator('.ap-navigation-actions > button[aria-label="Share with Google Drive"]').click();
    dialog = page.locator('.ap-drive');
    await dialog.getByRole('button', {name: 'Upload and create link'}).click();
    await dialog.getByRole('alert').getByText('storageQuotaExceeded').waitFor();
    google.problem = undefined;
    await dialog.getByRole('button', {name: 'Try again'}).click();
    await dialog.getByRole('button', {name: 'Copy link'}).waitFor();
    assert.deepEqual(ann.outside, []);
    await ann.context.close();
    console.log('  sharing');
  }

  // A report made from a recording in Drive. Its views and events are in the
  // report, so the recording is the only file there.
  {
    const TOOL = 'Bash';
    await writeFile(join(work, 'view.json'), saved);
    await writeFile(join(work, 'page.html'), `<h1>Tools</h1><p><ap-link state="view.json" label="See the first turn"></ap-link></p>
      <ap-tool-calls></ap-tool-calls>`);
    await writeFile(join(work, 'drive.json'), JSON.stringify({webClientId: CLIENT_ID, apiKey: API_KEY, uiOrigin: URL_ROOT}));
    const makeReport = trace => {
      const made = spawnSync(process.execPath, ['artifacts/report/agentprof-report.mjs', '--stdlib', 'stdlib',
        '--trace-processor', process.env.PERFETTO_TRACE_PROCESSOR ?? 'third_party/src/perfetto/tools/trace_processor',
        '--drive-config', join(work, 'drive.json'), '--drive-trace-id', trace, '--trace', 'examples/claude-coding/coding.pftrace',
        '--out', join(work, 'report.html'), '--out', join(work, 'report.md'), join(work, 'page.html')], {encoding: 'utf8'});
      assert.equal(made.status, 0, made.stderr);
    };
    // Someone opens the report, and follows its links in one tab.
    const read = async (google, account, behavior) => {
      const {page: report, context, outside} = await person(google, account, behavior);
      await report.goto(pathToFileURL(join(work, 'report.html')).href);
      let ui;
      const follow = async name => {
        const link = report.getByRole('button', {name}).first();
        if (ui !== undefined) return link.click();
        [ui] = await Promise.all([context.waitForEvent('page'), link.click()]);
        ui.setDefaultTimeout(30_000);
        ui.on('pageerror', error => errors.push(error.message));
        return ui;
      };
      return {report, context, outside, follow};
    };
    const seesEvent = page => page.waitForFunction(() =>
      window.app?.trace?.selection.selection.kind === 'track_event' && location.hash.startsWith('#!/viewer'));
    const downloads = google => google.requests.filter(request => /^GET .*\/files\/[^/]+/.test(request)).length;
    const store = permissions => {
      const google = new FakeGoogle();
      return {google, id: google.add({name: 'coding.pftrace', data: TRACE, owner: 'ann@example.com', permissions})};
    };

    // Anyone can open it: one question, no Google account.
    {
      const {google, id} = store([ANYONE]);
      makeReport(id);
      const {report, context, outside, follow} = await read(google, 'bob@example.com');
      const ui = await follow('See the first turn');
      await ui.getByText('123456789012').waitFor();
      assert.deepEqual(google.requests, [], 'Nothing goes to Google before the user agrees');
      await click(ui, 'Continue');
      await looksSaved(ui);
      assert.equal(await ui.evaluate(() => window.google), undefined);
      const before = downloads(google);
      await follow(TOOL);
      await seesEvent(ui);
      await follow('See the first turn');
      await ui.waitForFunction(() => location.hash.startsWith('#!/agentprof'));
      await looksSaved(ui);
      assert.equal(downloads(google), before, 'The recording is downloaded once');
      assert.equal(await ui.getByRole('dialog').count(), 0);
      assert.equal(context.pages().length, 2);
      assert.deepEqual(outside, []);
      // People who only have the text can open the recording too.
      const text = await readFile(join(work, 'report.md'), 'utf8');
      const address = /^ui_link: (.*)$/m.exec(text)[1];
      assert.equal(await report.getByRole('link', {name: 'Open recording'}).getAttribute('href'), address);
      const other = await person(google, 'eve@example.com');
      await other.page.goto(address);
      await click(other.page, 'Continue');
      await opened(other.page);
      await other.context.close();
      await context.close();
    }

    // Shared with Bob: he signs in and selects the one file.
    {
      const {google, id} = store([BOB]);
      makeReport(id);
      const {context, follow} = await read(google, 'bob@example.com');
      const ui = await follow(TOOL);
      await click(ui, 'Continue');
      await ui.getByText('Select the recording.').waitFor();
      await click(ui, 'Select files');
      await seesEvent(ui);
      assert.deepEqual(await ui.evaluate(() => window.fakeGoogle.pickers.map(({ids}) => ids)), [[id]]);
      await context.close();

      // Someone who can't open it can still choose the file.
      const eve = await read(google, 'eve@example.com');
      const page = await eve.follow('See the first turn');
      await click(page, 'Cancel');
      await page.getByText('choose the recording that it was made from').waitFor();
      await click(page, 'Cancel');
      await eve.follow('See the first turn');
      await click(page, 'Continue');
      await click(page, 'Select files');
      await page.getByText('may not be shared with this Google account').waitFor();
      await click(page, 'Cancel');
      await page.getByText('It could not be opened from Google Drive. The recording was not opened').waitFor();
      await page.screenshot({path: 'artifacts/screenshots/agentprof-drive-report.png'});
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Choose file')]);
      await chooser.setFiles(resolve('examples/claude-coding/coding.pftrace'));
      await looksSaved(page);
      await eve.context.close();
    }

    // The file in Drive was replaced by another recording.
    {
      const {google, id} = store([ANYONE]);
      makeReport(id);
      google.files.get(id).data = await readFile('examples/codex-coding/coding.pftrace');
      const {context, follow} = await read(google, 'bob@example.com');
      const ui = await follow('See the first turn');
      await click(ui, 'Continue');
      await ui.getByText('The file there is another recording.').waitFor();
      await context.close();
    }
    console.log('  links from a report');
  }

  // Evidence reports in Drive open directly in the UI using trusted element renderers (no untrusted script execution).
  {
    const google = new FakeGoogle();
    const traceId = google.add({name: 'coding.pftrace', data: TRACE, owner: 'ann@example.com', permissions: [ANYONE]});
    const traceUrl = linkTo([traceId]);
    const reportData = encode({
      items: {
        e1: {
          name: 'value',
          request: {params: {digits: '1', unit: ' s'}, body: 'SELECT 42.5'},
          data: 42.5,
        },
      },
      tables: new Map(),
      links: {
        ui: URL_ROOT,
        recording: {id: 'coding', file: 'coding.pftrace', drive: new URL(traceUrl).search},
        events: '',
      },
    });
    const reportHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<script type="text/markdown" id="agent-report"># Drive report summary</script>
<title>Drive Evidence Report</title>
</head>
<body>
<main class="report">
<p class="report-note" id="report-needs-script">Needs script</p>
<h1>Drive Evidence Report</h1>
<p>Measured duration: <span data-ap="e1">42.5 s</span>.</p>
<img src="https://evil.example/tracker.png" alt="blocked">
<script>window.__untrustedReportScript = true;</script>
<footer class="report-source"><a class="report-link" href="${traceUrl.replace(/&/g, '&amp;')}" target="_blank" rel="noopener">Open recording</a></footer>
</main>
<script type="application/json" id="report-data">${reportData}</script>
<script>window.__untrustedReportScript = true;</script>
</body>
</html>`;
    const reportId = google.add({name: 'evidence.html', data: reportHtml, owner: 'ann@example.com', permissions: [ANYONE]});
    const privateReportId = google.add({name: 'private-report.html', data: reportHtml, owner: 'ann@example.com', permissions: []});
    const fakeHtmlId = google.add({name: 'not-a-report.html', data: '<!doctype html><html><body><h1>Not a report</h1></body></html>', owner: 'ann@example.com', permissions: [ANYONE]});

    // Public report link opens directly in #!/report, renders trusted elements, strips untrusted tags, and survives reload.
    const {page, context, outside} = await person(google, 'bob@example.com');
    await page.goto(linkTo([reportId]));
    await click(page, 'Continue');
    await page.locator('.ap-report-viewer__body .report-value').getByText('42.5 s').waitFor();
    await page.locator('.ap-report-viewer__title').getByText('Drive Evidence Report').waitFor();
    await page.getByRole('button', {name: 'Open recording'}).waitFor();
    await page.getByRole('button', {name: 'Download HTML'}).waitFor();
    assert.equal(await page.evaluate(() => window.__untrustedReportScript), undefined, 'Untrusted scripts must never run');
    assert.equal(await page.locator('.ap-report-viewer__body img, .ap-report-viewer__body script, #report-needs-script').count(), 0);
    assert.ok(new URL(page.url()).search.includes('state='), 'Report link stays in the address bar so reload re-opens it');
    await page.reload();
    await page.locator('.ap-report-viewer__body .report-value').getByText('42.5 s').waitFor();
    await click(page, 'Close');
    await page.locator('.ap-report-viewer__body').waitFor({state: 'hidden'});
    assert.equal(new URL(page.url()).search, '', 'Closing the report clears the Drive link');

    // Arbitrary non-report HTML files are rejected.
    await page.goto(linkTo([fakeHtmlId]));
    await page.getByText('not an Agent Profiler evidence report').waitFor();
    await click(page, 'OK');
    assert.equal(await page.locator('.ap-report-viewer__body').isVisible(), false);
    assert.deepEqual(outside, []);
    await context.close();

    // Private report picked via "Open from Google Drive" opens directly in the viewer.
    const ann = await person(google, 'ann@example.com', {browse: [privateReportId]});
    await ann.page.goto(URL_ROOT);
    await ready(ann.page);
    await ann.page.evaluate(([clientId, apiKey]) => {
      const {settings, raf} = window.app;
      settings.get('dev.agentprof.Agentprof#DriveClientId').set(clientId);
      settings.get('dev.agentprof.Agentprof#DriveApiKey').set(apiKey);
      raf.scheduleFullRedraw();
    }, [CLIENT_ID, API_KEY]);
    await ann.page.locator('.ap-home__open-drive').click();
    await click(ann.page, 'Select files');
    await ann.page.locator('.ap-report-viewer__body .report-value').getByText('42.5 s').waitFor();
    assert.deepEqual(ann.outside, []);
    await ann.context.close();
    console.log('  evidence reports');
  }

  assert.deepEqual(errors, []);
  console.log('PASS browser: Google Drive');
} finally {
  await browser?.close();
  server?.kill();
  await rm(work, {recursive: true, force: true});
}

// SPDX-License-Identifier: Apache-2.0
// Google Drive support in a real browser, with a simulated Google.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {FakeGoogle} from './fake-google.mjs';

const require = createRequire(resolve('third_party/src/perfetto/ui/package.json'));
const {chromium} = require('@playwright/test');
const server = process.argv.includes('--existing-server') ? undefined : spawn('python3', ['-m', 'http.server', '10000', '--bind', '127.0.0.1',
  '--directory', resolve('third_party/src/perfetto/out/agentprof/ui/dist')], {stdio: 'ignore'});
const URL_ROOT = 'http://127.0.0.1:10000/';
const CLIENT_ID = '123456789012-abc123.apps.googleusercontent.com';
const API_KEY = 'AIza-made-up-key-for-tests-0123456789ab';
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
    await context.route(url => url.hostname !== '127.0.0.1', route => {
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

  assert.deepEqual(errors, []);
  console.log('PASS browser: Google Drive');
} finally {
  await browser?.close();
  server?.kill();
}

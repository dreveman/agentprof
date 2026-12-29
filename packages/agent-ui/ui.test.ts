// SPDX-License-Identifier: Apache-2.0
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserCandidates} from './browser.ts';
import {parseViews, routeToHash} from './views.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, {recursive: true, force: true});
});

test('reads the steps to each view', () => {
  const steps = [['navigate', {page: '/viewer'}], ['look'], ['click', 'Expand turn 1'], ['click', 'Model response', 2], ['clear_selection']];
  expect(parseViews(JSON.stringify({'first.json': steps, 'empty.json': []}))).toEqual([
    {file: 'first.json', steps: steps as never},
    {file: 'empty.json', steps: []},
  ]);
});

test('says everything that is wrong with the views', () => {
  const problems = (views: unknown) => {
    try {
      parseViews(typeof views === 'string' ? views : JSON.stringify(views));
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  };
  expect(problems('{')).toContain('not valid JSON');
  expect(problems([])).toContain('must be an object');
  expect(problems({})).toContain('must be an object');
  // Only next to the page.
  for (const name of ['../up.json', '/etc/x.json', 'a/b.json', 'view', '.json']) expect(problems({[name]: []})).toContain('without a folder');
  const text = problems({'a.json': 'x', 'b.json': [['look', 1], ['click'], ['click', 'x', 0], ['navigate', '/viewer'], 'look', ['navigate', {page: '/viewer'}]]});
  expect(text.split('\n')).toHaveLength(6);
  expect(text).toContain('"b.json", step 3 ["click","x",0] takes a name and a number from 1.');
});

test('routes become what the UI takes', () => {
  expect(routeToHash('/agentprof/turns')).toBe('#!/agentprof/turns');
  expect(routeToHash('#!/viewer')).toBe('#!/viewer');
});

test('an own browser comes first, then installed ones, then the newest of Playwright', () => {
  const home = mkdtempSync(join(tmpdir(), 'agentprof-ui-test-'));
  directories.push(home);
  const cache = join(home, '.cache/ms-playwright');
  for (const file of ['chromium-900/chrome-linux/chrome', 'chromium-1208/chrome-linux64/chrome',
    'chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell', 'firefox-1/firefox/firefox']) {
    mkdirSync(join(cache, file, '..'), {recursive: true});
    writeFileSync(join(cache, file), '');
  }
  const found = browserCandidates('linux', {PATH: '/a:/b', CHROME_PATH: '/own'}, home);
  expect(found[0]).toBe('/own');
  expect(found.slice(1, 3)).toEqual(['/a/google-chrome', '/b/google-chrome']);
  const order = ['chromium-1208/chrome-linux64/chrome', 'chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
    'chromium-900/chrome-linux/chrome'].map((file) => found.indexOf(join(cache, file)));
  expect(order.every((position) => position > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(found.some((file) => file.includes('firefox'))).toBe(false);
  expect(browserCandidates('darwin', {}, home)[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  expect(browserCandidates('win32', {PROGRAMFILES: 'C:/Programs'}, home)[0]).toContain('chrome.exe');
});

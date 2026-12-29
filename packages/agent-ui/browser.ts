// SPDX-License-Identifier: Apache-2.0
// Starts an installed Chrome, Chromium or Edge without a window, and controls it
// over its debugging pipe. That needs no package and opens no port.
import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import type {Readable, Writable} from 'node:stream';

type Environment = Readonly<Record<string, string | undefined>>;

function inPath(names: readonly string[], env: Environment): string[] {
  const directories = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return names.flatMap((name) => directories.map((directory) => path.join(directory, name)));
}

/** Browsers that Playwright downloaded, the newest first. */
function fromPlaywright(platform: NodeJS.Platform, env: Environment, home: string): string[] {
  const cache = env.PLAYWRIGHT_BROWSERS_PATH ?? {
    darwin: path.join(home, 'Library/Caches/ms-playwright'),
    win32: path.join(env.LOCALAPPDATA ?? home, 'ms-playwright'),
  }[platform as string] ?? path.join(home, '.cache/ms-playwright');
  const list = (directory: string) => (existsSync(directory) ? readdirSync(directory) : []);
  const revision = (name: string) => Number(/\d+$/.exec(name)?.[0]);
  return list(cache).filter((name) => /^chromium(_headless_shell)?-\d+$/.test(name))
    .sort((a, b) => revision(b) - revision(a) || a.length - b.length)
    .flatMap((name) => list(path.join(cache, name)).flatMap((build) => {
      const directory = path.join(cache, name, build);
      return ['chrome', 'chrome.exe', 'chrome-headless-shell', 'chrome-headless-shell.exe', 'headless_shell',
        'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']
        .map((file) => path.join(directory, file));
    }));
}

/** Where browsers can be, the preferred ones first. */
export function browserCandidates(platform: NodeJS.Platform = process.platform, env: Environment = process.env, home = homedir()): string[] {
  const apps = ['Google Chrome', 'Chromium', 'Microsoft Edge'];
  const installed = platform === 'darwin'
    ? ['/Applications', path.join(home, 'Applications')].flatMap((folder) => apps.map((app) => `${folder}/${app}.app/Contents/MacOS/${app}`))
    : platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((folder) => folder !== undefined)
        .flatMap((folder) => ['Google/Chrome', 'Chromium', 'Microsoft/Edge'].map((app) =>
          path.join(folder, app, 'Application', app.endsWith('Edge') ? 'msedge.exe' : 'chrome.exe')))
      : inPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'microsoft-edge'], env);
  return [...(env.CHROME_PATH ? [env.CHROME_PATH] : []), ...installed, ...fromPlaywright(platform, env, home)];
}

export function findBrowser(): string | undefined {
  return browserCandidates().find((file) => existsSync(file));
}

interface Answer {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: {readonly message: string};
}

/** A browser with one page. */
export class Browser {
  private readonly waiting = new Map<number, {resolve(value: unknown): void; reject(error: Error): void}>();
  private session?: string;
  private lastId = 0;
  private log = '';
  private failure?: Error;

  private constructor(private readonly child: ChildProcess, private readonly profile: string) {
    child.stderr!.on('data', (data: Buffer) => {this.log = (this.log + data.toString()).slice(-4000);});
    let rest = '';
    (child.stdio[4] as Readable).setEncoding('utf8').on('data', (data: string) => {
      const messages = (rest + data).split('\0');
      rest = messages.pop()!;
      for (const message of messages) this.receive(JSON.parse(message) as Answer);
    });
    (child.stdio[3] as Writable).on('error', () => {});
    const stop = (reason: string) => {
      const detail = this.log.split('\n').filter((line) => /error|fatal|sandbox/i.test(line)).at(-1);
      this.failure = new Error(`${reason}${detail ? `: ${detail.trim()}` : ''}`);
      for (const {reject} of this.waiting.values()) reject(this.failure);
      this.waiting.clear();
    };
    child.on('error', (error) => stop(`The browser could not be started (${error.message})`));
    child.on('exit', (code) => stop(`The browser stopped (exit code ${code})`));
  }

  static async start(executable: string, {sandbox = true} = {}): Promise<Browser> {
    const profile = mkdtempSync(path.join(tmpdir(), 'agentprof-ui-'));
    const child = spawn(executable, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run',
      '--no-default-browser-check', '--disable-extensions', '--window-size=1440,1000', '--hide-scrollbars', '--mute-audio',
      ...(sandbox ? [] : ['--no-sandbox']), 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']});
    const browser = new Browser(child, profile);
    try {
      const {targetId} = await browser.send<{targetId: string}>('Target.createTarget', {url: 'about:blank', width: 1440, height: 1000});
      browser.session = (await browser.send<{sessionId: string}>('Target.attachToTarget', {targetId, flatten: true})).sessionId;
      await browser.send('Page.enable');
      return browser;
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  private receive({id, result, error}: Answer): void {
    if (id === undefined) return;
    const call = this.waiting.get(id);
    this.waiting.delete(id);
    if (error) call?.reject(new Error(error.message));
    else call?.resolve(result);
  }

  /** Sends a command of the Chrome DevTools Protocol. */
  send<T = unknown>(method: string, params: object = {}): Promise<T> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const id = ++this.lastId;
    return new Promise<unknown>((resolve, reject) => {
      this.waiting.set(id, {resolve, reject});
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({id, method, params, sessionId: this.session})}\0`);
    }) as Promise<T>;
  }

  /** Runs a script in every page before its own scripts. */
  async beforeLoad(script: () => void): Promise<void> {
    await this.send('Page.addScriptToEvaluateOnNewDocument', {source: `(${script})()`});
  }

  async open(url: string): Promise<void> {
    const {errorText} = await this.send<{errorText?: string}>('Page.navigate', {url});
    if (errorText) throw new Error(`Could not open ${url}: ${errorText}`);
  }

  /** Runs a function in the page. It can only use its arguments, which are sent as JSON. */
  async run<A extends unknown[], R>(action: (...args: A) => R | Promise<R>, ...args: A): Promise<R> {
    const {result, exceptionDetails} = await this.send<{
      result: {value: R};
      exceptionDetails?: {text: string; exception?: {description?: string}};
    }>('Runtime.evaluate', {
      expression: `(${action})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (exceptionDetails) {
      const text = exceptionDetails.exception?.description ?? exceptionDetails.text;
      throw new Error(text.split('\n')[0]!.replace(/^(Uncaught )?Error: /, ''));
    }
    return result.value;
  }

  /** Chooses a file in a file input. */
  async chooseFile(selector: string, file: string): Promise<void> {
    const {root} = await this.send<{root: {nodeId: number}}>('DOM.getDocument');
    const {nodeId} = await this.send<{nodeId: number}>('DOM.querySelector', {nodeId: root.nodeId, selector});
    await this.send('DOM.setFileInputFiles', {nodeId, files: [file]});
  }

  async screenshot(): Promise<Buffer> {
    const {data} = await this.send<{data: string}>('Page.captureScreenshot', {format: 'png'});
    return Buffer.from(data, 'base64');
  }

  async close(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null && this.child.pid !== undefined) {
      const stopped = new Promise((resolve) => this.child.once('exit', resolve));
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 5000);
      this.session = undefined;
      this.send('Browser.close').catch(() => {});
      await stopped;
      clearTimeout(timer);
    }
    // Its helper processes can still be writing for a moment.
    rmSync(this.profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  }
}

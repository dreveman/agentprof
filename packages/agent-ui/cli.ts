// SPDX-License-Identifier: Apache-2.0
// Saves views of a recording for links in evidence reports. It opens the
// recording in Agent Profiler, in a browser without a window, and calls the
// tools that the UI offers to agents through WebMCP.
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {Browser, findBrowser} from './browser.ts';
import {parseViews, routeToHash, type View} from './views.ts';

const USAGE = `Saves views of a recording in Agent Profiler, for <ap-link state="..."> in evidence reports.

Usage: node agentprof-ui.mjs --trace TRACE VIEWS.json
       node agentprof-ui.mjs --trace TRACE --tools

VIEWS.json has the steps to each view. Every view starts from the freshly opened
recording, and is saved next to VIEWS.json, with a screenshot (.png):

  {
    "slowest-response.json": [
      ["navigate", {"page": "/viewer"}],
      ["select_sql_event", {"table": "slice", "id": 114942}]
    ],
    "first-turn.json": [
      ["navigate", {"page": "/agentprof/turns"}],
      ["click", "Expand turn 1"]
    ]
  }

A step is a tool of the UI (--tools lists them), or one of these:
  ["click", "NAME"]     Click the button, tab or row with this name. Add a number to
                        click another one with the same name: ["click", "NAME", 2]
  ["look"]              Print the names of everything that can be clicked

  --trace FILE          Trace or recording archive. It stays on this machine
  --ui URL              Address of Agent Profiler (default: https://ui.agentprof.dev)
  --browser FILE        Chrome, Chromium or Edge to use (default: CHROME_PATH, or an
                        installed one, or one that Playwright downloaded)
  --no-sandbox          Start the browser without its sandbox. Some containers need it
  --timeout SECONDS     Give up opening the recording after this long (default 300)
  --tools               List the tools of the UI and their arguments
  --help                Show this text
`;

/** A mistake to tell the user about, without a stack trace. */
class Problem extends Error {}

// The functions from here to `Ui` run in the page.

interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {readonly properties?: Record<string, {type?: string; description?: string}>; readonly required?: string[]};
  execute(args: object): Promise<string>;
}

interface PageWindow {
  agentprofTools: Map<string, Tool>;
  quietSince?: number;
  app?: {
    isLoadingTrace: boolean;
    commands: {runCommand(id: string, ...args: unknown[]): Promise<unknown>};
    trace?: {
      engine: {numRequestsPending: number};
      selection: {selection: {kind: string; eventId?: number; trackUri?: string}};
      currentWorkspace: {getTrackByUri(uri: string): {findClosestVisibleAncestor(): unknown} | undefined};
    };
  };
}

// The UI registers its tools with the browser's WebMCP, which is off by default
// and still changes. Stand in for it, and keep the tools.
function collectTools(): void {
  const tools = new Map<string, Tool>();
  (window as unknown as PageWindow).agentprofTools = tools;
  Object.defineProperty(document, 'modelContext', {configurable: true, value: {
    async registerTool(tool: Tool, options?: {signal?: AbortSignal}) {
      tools.set(tool.name, tool);
      options?.signal?.addEventListener('abort', () => {
        if (tools.get(tool.name) === tool) tools.delete(tool.name);
      });
    },
  }});
}

/** What the page is doing, or what went wrong. */
function status(): {ready: boolean; hasInput: boolean; problem?: string} {
  const page = window as unknown as PageWindow;
  const busy = !page.app?.trace || page.app.isLoadingTrace || page.app.trace.engine.numRequestsPending > 0 ||
    document.querySelector('.pf-pytorch-loading[role="status"], .pf-spinner') !== null;
  page.quietSince = busy ? undefined : page.quietSince ?? performance.now();
  return {
    ready: page.quietSince !== undefined && performance.now() - page.quietSince > 500,
    hasInput: page.app !== undefined && document.querySelector('input.trace_file') !== null,
    problem: document.querySelector<HTMLElement>('[role="dialog"]')?.innerText.replace(/\s+/g, ' ').slice(0, 500),
  };
}

async function callTool(name: string, args: object): Promise<string> {
  const tool = (window as unknown as PageWindow).agentprofTools.get(`perfetto_${name}`);
  if (tool === undefined) throw new Error(`There is no tool "${name}". --tools lists them.`);
  return String(await tool.execute(args));
}

function listTools() {
  return [...(window as unknown as PageWindow).agentprofTools.values()].map(({name, description, inputSchema}) => ({
    name: name.replace(/^perfetto_/, ''),
    description,
    args: Object.entries(inputSchema.properties ?? {}).map(([arg, {type, description: about}]) =>
      ({name: arg, type: type ?? 'any', about: about ?? '', required: inputSchema.required?.includes(arg) ?? false})),
  }));
}

/** Clicks the control with this name. Without a name, returns all names. */
function click(name?: string, nth = 1): {names: string[]; clicked?: string; matches: number} {
  // Icons are words in an icon font, not part of a name.
  const text = (element: Element) => {
    const copy = element.cloneNode(true) as Element;
    for (const icon of copy.querySelectorAll('.pf-icon, svg')) icon.remove();
    return copy.textContent ?? '';
  };
  const root = document.querySelector('[role="dialog"]') ?? document;
  const controls = [...root.querySelectorAll<HTMLElement>(
    'button, a[href], summary, th[aria-sort], [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"]')]
    .filter((element) => element.getClientRects().length > 0 && !(element as HTMLButtonElement).disabled)
    .map((element) => ({element, name: (element.getAttribute('aria-label') ?? (text(element).trim() || element.title)).replace(/\s+/g, ' ').trim()}))
    .filter((control) => control.name !== '');
  const names = controls.map((control) => control.name);
  if (name === undefined) return {names, matches: 0};
  const wanted = name.toLowerCase();
  const rules = [(own: string) => own === wanted, (own: string) => own.startsWith(wanted), (own: string) => own.includes(wanted)];
  const found = rules.map((rule) => controls.filter((control) => rule(control.name.toLowerCase()))).find((list) => list.length > 0) ?? [];
  const control = found[nth - 1];
  control?.element.click();
  return {names, clicked: control?.name, matches: found.length};
}

function shown(): {page: string; event?: number; visible: boolean} {
  const {trace} = (window as unknown as PageWindow).app!;
  const {kind, eventId, trackUri} = trace!.selection.selection;
  const track = trackUri === undefined ? undefined : trace!.currentWorkspace.getTrackByUri(trackUri);
  return {
    page: location.hash.slice(2).split('?')[0]!,
    event: kind === 'track_event' ? eventId : undefined,
    visible: track !== undefined && track.findClosestVisibleAncestor() === track,
  };
}

const openState = (state: string) =>
  (window as unknown as PageWindow).app!.commands.runCommand('dev.agentprof.OpenUiState', state) as Promise<string[] | undefined>;

/** The UI with the recording. */
class Ui {
  constructor(private readonly browser: Browser, private readonly timeout: number) {}

  async open(address: string, trace: string): Promise<void> {
    await this.browser.beforeLoad(collectTools);
    await this.browser.open(address);
    await this.until(({hasInput}) => hasInput, `${address} didn’t load, or isn’t Agent Profiler.`);
    await this.browser.chooseFile('input.trace_file', path.resolve(trace));
    await this.settle();
  }

  private async until(done: (now: ReturnType<typeof status>) => boolean, problem: string): Promise<void> {
    const end = Date.now() + this.timeout * 1000;
    for (;;) {
      const now = await this.browser.run(status);
      if (done(now)) return;
      if (now.problem && !now.ready) throw new Problem(`Agent Profiler says: ${now.problem}`);
      if (Date.now() > end) throw new Problem(problem);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Waits until the recording is open and nothing is loading. */
  private async settle(): Promise<void> {
    // Before now, it may have been quiet because nothing had started.
    await this.browser.run(() => {(window as unknown as PageWindow).quietSince = undefined;});
    await this.until(({ready}) => ready, `The recording didn’t open in ${this.timeout} seconds. Use --timeout for a large one.`);
  }

  tools(): Promise<ReturnType<typeof listTools>> {
    return this.browser.run(listTools);
  }

  async save(): Promise<string> {
    const names = (await this.tools()).map(({name}) => name);
    if (!names.includes('save_ui_state')) {
      throw new Problem('This Agent Profiler is too old to save views for agents. Use another one with --ui, or leave these links out.');
    }
    return this.browser.run(callTool, 'save_ui_state', {});
  }

  async restore(state: string): Promise<void> {
    await this.browser.run(openState, state);
    await this.settle();
  }

  /** Does one step, and returns a line about it. */
  async step(action: string, args: readonly unknown[]): Promise<string> {
    if (action === 'look' || action === 'click') {
      const [name, nth] = args as [string?, number?];
      const {names, clicked, matches} = await this.browser.run(click, ...(name === undefined ? [] : [name, nth ?? 1]) as []);
      if (action === 'look') return names.join(' · ');
      if (clicked === undefined) {
        throw new Problem(matches > 0 ? `Only ${matches} have the name "${name}".`
          : `Nothing to click has the name "${name}". These have one: ${names.join(' · ')}`);
      }
      await this.settle();
      return matches > 1 ? `${clicked} (${nth ?? 1} of ${matches})` : clicked;
    }
    const input = {...args[0] as object} as {page?: string; id?: number};
    if (action === 'navigate' && typeof input.page === 'string') input.page = routeToHash(input.page);
    const answer = await this.browser.run(callTool, action, input);
    await this.settle();
    // The tool also says OK when there is no such event.
    if (action === 'select_sql_event' && (await this.browser.run(shown)).event !== input.id) {
      throw new Problem(`Event ${input.id} is not in the timeline.`);
    }
    return answer.length > 1500 ? `${answer.slice(0, 1500)}…` : answer;
  }

  async describe(): Promise<string> {
    const {page, event, visible} = await this.browser.run(shown);
    return `Shows ${page}${event === undefined ? '' : `, event ${event} selected${visible ? '' : ' in a closed track group'}`}`;
  }

  screenshot(): Promise<Buffer> {
    return this.browser.screenshot();
  }
}

function readViews(file: string): View[] {
  let views: View[];
  try {
    views = parseViews(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Problem((error as Error).message);
  }
  if (views.some((view) => view.file === path.basename(file))) throw new Problem(`A view can't be saved as ${path.basename(file)}, which has the steps.`);
  return views;
}

async function saveViews(ui: Ui, views: readonly View[], directory: string): Promise<number> {
  const first = await ui.save();
  let failed = 0;
  for (const [index, {file, steps}] of views.entries()) {
    console.log(file);
    try {
      if (index > 0) await ui.restore(first);
      for (const [action, ...args] of steps) {
        console.log(`  ${action}: ${(await ui.step(action, args)).replace(/\n/g, '\n    ')}`);
      }
      const state = await ui.save();
      const target = path.join(directory, file);
      const image = target.replace(/\.json$/, '.png');
      writeFileSync(image, await ui.screenshot());
      writeFileSync(target, state);
      console.log(`  ${await ui.describe()}. Saved, with ${path.basename(image)}`);
    } catch (error) {
      failed++;
      console.log(`  Not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failed;
}

async function main(): Promise<void> {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {
      'trace': {type: 'string'},
      'ui': {type: 'string', default: 'https://ui.agentprof.dev'},
      'browser': {type: 'string'},
      'no-sandbox': {type: 'boolean', default: false},
      'timeout': {type: 'string', default: '300'},
      'tools': {type: 'boolean', default: false},
      'help': {type: 'boolean', default: false},
    },
  });
  if (values.help) return void console.log(USAGE);
  const [file, extra] = positionals;
  if (values.trace === undefined || extra !== undefined || (file === undefined) !== values.tools) throw new Problem(USAGE);
  for (const name of [values.trace, ...(file === undefined ? [] : [file])]) {
    if (!existsSync(name)) throw new Problem(`File not found: ${name}`);
  }
  if (!/^https?:\/\/[^/\s]+/i.test(values.ui)) {
    throw new Problem(`--ui must be a web address such as https://ui.agentprof.dev, not ${values.ui}.`);
  }
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) throw new Problem(`--timeout must be a number of seconds, not ${values.timeout}.`);
  const views = file === undefined ? [] : readViews(file);
  const executable = values.browser ?? findBrowser();
  if (executable === undefined || !existsSync(executable)) {
    throw new Problem(executable === undefined
      ? 'No Chrome, Chromium or Edge found. Install one, or set --browser or CHROME_PATH. Reports work without these views.'
      : `Browser not found: ${executable}`);
  }

  // As root, Chrome only starts without its sandbox.
  const sandbox = !values['no-sandbox'] && process.getuid?.() !== 0;
  const browser = await Browser.start(executable, {sandbox}).catch((error: Error) => {
    throw new Problem(`${error.message}${sandbox ? '\nIf the sandbox is the problem, for example in a container, try --no-sandbox.' : ''}`);
  });
  try {
    const ui = new Ui(browser, timeout);
    await ui.open(values.ui, values.trace);
    if (values.tools) {
      for (const {name, description, args} of await ui.tools()) {
        console.log([`${name}: ${description.replace(/\s+/g, ' ').slice(0, 300)}`,
          ...args.map((arg) => `    ${arg.name} (${arg.type}${arg.required ? '' : ', optional'}): ${arg.about.replace(/\s+/g, ' ').slice(0, 160)}`)].join('\n'));
      }
    } else if (await saveViews(ui, views, path.dirname(path.resolve(file!))) > 0) {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Problem || (error instanceof Error && /^Could not open/.test(error.message)) ? error.message : error);
  process.exitCode = 1;
});

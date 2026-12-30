// SPDX-License-Identifier: Apache-2.0
// Helpers for tests of views that both the UI and evidence reports draw.
import m from 'mithril';
import {vi} from 'vitest';
import type {Trace} from '../../public/trace';
import {createTraceHosts, type ViewHost} from './agentprof_view_host';

export interface DrawnView {
  readonly host: ViewHost;
  readonly root: HTMLElement;
  /** Draws again, after pending queries have finished. */
  redraw(): Promise<void>;
  /** Clicks the first button or header with this name, then draws again. */
  click(name: string | RegExp): Promise<void>;
  /** Opens all rows, including the ones inside opened rows. */
  openAllRows(): Promise<void>;
  /** Every visible text and button name, without icons. */
  content(): string[];
}

/** A host as the open trace provides it. Its trace records what views ask for. */
export function liveHost(query: ViewHost['engine']['query'] = async () => {
  throw new Error('No query expected');
}) {
  const trace = {
    engine: {query: vi.fn(query)},
    timeline: {panSpanIntoView: vi.fn()},
    selection: {selectSqlEvent: vi.fn()},
  };
  const navigate = vi.fn();
  const host = createTraceHosts(navigate)(trace as unknown as Trace);
  return {host, trace, navigate};
}

/** A host as a report provides it: saved queries only, and no timeline. */
export function reportHost(query: ViewHost['engine']['query'] = async () => {
  throw new Error('Not included');
}) {
  return {
    engine: {query: vi.fn(query)},
    live: false,
    open: vi.fn(),
    openPage: vi.fn(),
  } satisfies ViewHost;
}

const nameOf = (element: Element) =>
  element.getAttribute('aria-label') ?? textWithoutIcons(element);

function textWithoutIcons(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll('.pf-icon').forEach((icon) => icon.remove());
  return (copy.textContent ?? '').trim();
}

export function drawView(host: ViewHost, view: () => m.Children): DrawnView {
  const root = document.createElement('div');
  const draw = () => m.render(root, view());
  draw();
  const redraw = async () => {
    // Drawing may start a query. Show its result as well.
    draw();
    await new Promise((resolve) => setTimeout(resolve));
    draw();
  };
  return {
    host,
    root,
    redraw,
    async click(name) {
      const target = [...root.querySelectorAll<HTMLElement>('button, th, summary')].find((element) =>
        typeof name === 'string' ? nameOf(element) === name : name.test(nameOf(element)));
      if (target === undefined) throw new Error(`Nothing to click named ${name}`);
      target.click();
      await redraw();
    },
    async openAllRows() {
      const opened = new Set<Element>();
      for (;;) {
        const next = [...root.querySelectorAll<HTMLElement>('button[aria-expanded="false"]:not([aria-haspopup])')].find((element) => !opened.has(element));
        if (next === undefined) return;
        opened.add(next);
        next.click();
        await redraw();
        if (opened.size > 500) throw new Error('Rows keep appearing');
      }
    },
    content() {
      const found: string[] = [];
      const visit = (node: Node) => {
        if (node instanceof Element) {
          if (node.matches('.pf-icon')) return;
          if (node.matches('button')) {
            found.push(`[${nameOf(node)}]`);
            return;
          }
          if (node instanceof HTMLInputElement) found.push(`[input ${nameOf(node)}]`);
          node.childNodes.forEach(visit);
        } else if (node.textContent?.trim()) {
          found.push(node.textContent.trim());
        }
      };
      visit(root);
      return found;
    },
  };
}

/** What `a` has and `b` doesn't, each once. Counts matter: a missing copy is a difference. */
export function onlyIn(a: readonly string[], b: readonly string[]): string[] {
  const rest = [...b];
  const missing = a.filter((text) => {
    const index = rest.indexOf(text);
    if (index >= 0) rest.splice(index, 1);
    return index < 0;
  });
  return [...new Set(missing)];
}

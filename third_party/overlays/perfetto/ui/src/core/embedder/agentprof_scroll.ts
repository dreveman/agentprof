// SPDX-License-Identifier: Apache-2.0
// The scroll position of the overview and the timeline in UI state files. It's
// saved as the row at the top, because a distance in pixels means something
// else in a window of another size.
import {z} from 'zod';

const zPosition = z.object({
  /** The start of the row's text, or the path of the track. */
  row: z.string().max(400),
  /** Which one, if several rows have the same text. */
  nth: z.number().int().nonnegative(),
  /** Distance from the top of the view, in pixels. */
  top: z.number().int().nonnegative(),
});

export const SCROLL_SCHEMA = z.object({
  overview: zPosition.optional(),
  timeline: zPosition.optional(),
});

type Scroll = z.infer<typeof SCROLL_SCHEMA>;
type Position = z.infer<typeof zPosition>;

interface View {
  /** Elements that can be the row at the top. */
  readonly rows: string;
  readonly name: (row: Element) => string;
}

const textOf = (row: Element) =>
  (row.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

const inOverview = (selector: string) =>
  `:is(.ap-page, .pf-pytorch-overview) :is(${selector})`;

const VIEWS: Readonly<Record<keyof Scroll, View>> = {
  overview: {
    rows: inOverview(
      'h1, h2, h3, p, tbody > tr, .ap-turn-summary, .ap-turn-event',
    ),
    name: textOf,
  },
  timeline: {
    rows: '.pf-track[ref]',
    name: (row) => row.getAttribute('ref')!.slice(0, 400),
  },
};

const NAMES = Object.keys(VIEWS) as Array<keyof Scroll>;

function scrollerOf(row: Element | undefined): Element | undefined {
  for (let element = row?.parentElement; element; element = element.parentElement) {
    const {overflowY} = getComputedStyle(element);
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      element.scrollHeight > element.clientHeight + 1
    ) {
      return element;
    }
  }
  return undefined;
}

function find({rows, name}: View) {
  const all = [...document.querySelectorAll(rows)];
  // Pinned tracks come first, in a part that doesn't scroll with the others.
  const scroller = scrollerOf(all.at(-1));
  const inside = all.filter((row) => scroller?.contains(row));
  return {scroller, inside, name};
}

/** The rows at the top of the views that were scrolled. */
export function captureScroll(): Scroll | undefined {
  const scroll: Scroll = {};
  for (const view of NAMES) {
    const {scroller, inside, name} = find(VIEWS[view]);
    if (scroller === undefined || scroller.scrollTop < 1) continue;
    const start = scroller.getBoundingClientRect().top;
    const topOf = (row: Element) => row.getBoundingClientRect().top - start;
    const top = inside.find((row) => topOf(row) >= -1 && name(row) !== '');
    if (top === undefined) continue;
    const row = name(top);
    scroll[view] = {
      row,
      nth: inside.filter((other) => name(other) === row).indexOf(top),
      top: Math.max(0, Math.round(topOf(top))),
    };
  }
  return NAMES.some((view) => scroll[view]) ? scroll : undefined;
}

const TIMEOUT_MS = 30_000;
const SETTLED_MS = 1_000;
const USER_EVENTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;

let cancelLast: (() => void) | undefined;

/** Scrolls the views to their saved rows. Rows can appear while the page loads,
 * so this keeps them in place for a moment, or until the user does something. */
export function restoreScroll(scroll: Scroll | undefined): void {
  cancelLast?.();
  if (scroll === undefined) return;
  const abort = new AbortController();
  cancelLast = () => abort.abort();
  for (const event of USER_EVENTS) {
    window.addEventListener(event, cancelLast, {
      capture: true,
      signal: abort.signal,
    });
  }
  void Promise.all(
    NAMES.map((view) => {
      const position = scroll[view];
      return position && keepInPlace(VIEWS[view], position, abort.signal);
    }),
  ).finally(() => abort.abort());
}

async function keepInPlace(view: View, saved: Position, signal: AbortSignal) {
  const started = performance.now();
  let settledSince: number | undefined;
  while (!signal.aborted && performance.now() - started < TIMEOUT_MS) {
    const now = performance.now();
    if (!scrollTo(view, saved)) settledSince = undefined;
    else settledSince ??= now;
    if (settledSince !== undefined && now - settledSince > SETTLED_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Returns whether the row was in place already, or can't get any closer. */
function scrollTo(view: View, saved: Position): boolean {
  const {scroller, inside, name} = find(view);
  const row = inside.filter((row) => name(row) === saved.row)[saved.nth];
  if (scroller === undefined || row === undefined) return false;
  const start = scroller.getBoundingClientRect().top;
  const wanted = Math.min(saved.top, scroller.clientHeight / 2);
  const distance = row.getBoundingClientRect().top - start - wanted;
  if (Math.abs(distance) <= 1) return true;
  const before = scroller.scrollTop;
  scroller.scrollTop += distance;
  return Math.abs(scroller.scrollTop - before) < 1;
}

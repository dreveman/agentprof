// SPDX-License-Identifier: Apache-2.0
// Links from a report to the UI. The report finds out the times of its events
// while it is made. In the browser, a click opens the UI in a tab and tells it
// what to show.
import type {
  REPORT_MESSAGE_VERSION,
  ShowMessage,
} from '../core/embedder/agentprof_report_message';
import type {QueryEngine} from '../core/embedder/agentprof_view_host';

export type Recording = ShowMessage['recording'];
/** What to show: a saved UI state, an event or a time range. */
export type LinkTarget = Pick<ShowMessage, 'state' | 'event' | 'range'>;

export interface UiLinks {
  /** The address of the UI. */
  readonly ui: string;
  readonly recording: Recording;
  /** When the events of the report start. See packTimes(). */
  readonly events: string;
}

/** The address that opens the recording from Google Drive, if it has a copy there. */
export function driveAddress({ui, recording}: Pick<UiLinks, 'ui' | 'recording'>): string | undefined {
  return recording.drive === undefined ? undefined : `${ui}${recording.drive}`;
}

/** Writes when events start, in the order of their IDs. A report can have tens of
 * thousands of them. Each is the difference to the one before, with 36 digits. */
export function packTimes(times: ReadonlyMap<number, bigint>): string {
  let [lastId, lastTime] = [0, 0n];
  return [...times].sort(([a], [b]) => a - b).map(([id, time]) => {
    const pair = `${(id - lastId).toString(36)} ${(time - lastTime).toString(36)}`;
    [lastId, lastTime] = [id, time];
    return pair;
  }).join(',');
}

export function unpackTimes(text: string): Map<number, bigint> {
  const times = new Map<number, bigint>();
  let [id, time] = [0, 0n];
  for (const pair of text === '' ? [] : text.split(',')) {
    const [idStep, timeStep] = pair.split(' ') as [string, string];
    id += parseInt(idStep, 36);
    // Only the first time can be too large for a number.
    const step = parseInt(timeStep, 36);
    time += Number.isSafeInteger(step) ? BigInt(step) : parseBigInt36(timeStep);
    times.set(id, time);
  }
  return times;
}

function parseBigInt36(text: string): bigint {
  const digits = [...text.replace('-', '')].reduce((sum, digit) => sum * 36n + BigInt(parseInt(digit, 36)), 0n);
  return text.startsWith('-') ? -digits : digits;
}

/** Collects everything in the data of a report that may be the ID of an event. */
export function possibleEventIds(data: unknown): Set<number> {
  const found = new Set<number>();
  const visit = (value: unknown, key = ''): void => {
    if (typeof value === 'number' || typeof value === 'bigint') {
      if (/(^i|_i|I)d$/.test(key) && Number.isSafeInteger(Number(value)) && value >= 0) found.add(Number(value));
    } else if (Array.isArray(value) || value instanceof Map) {
      for (const item of value.values()) visit(item);
    } else if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) {
      for (const [name, item] of Object.entries(value)) visit(item, name);
    }
  };
  visit(data);
  return found;
}

const EVENTS_PER_QUERY = 5000;

/** Reads when events start. IDs of other things have no event, or an unused one. */
export async function readEvents(engine: QueryEngine, ids: Iterable<number>): Promise<Map<number, bigint>> {
  const sorted = [...ids].sort((a, b) => a - b);
  const times = new Map<number, bigint>();
  for (let i = 0; i < sorted.length; i += EVENTS_PER_QUERY) {
    const wanted = sorted.slice(i, i + EVENTS_PER_QUERY).join(', ');
    const rows = await engine.query(`INCLUDE PERFETTO MODULE dev.agentprof.recording;
      SELECT id, ts FROM dev_agentprof_events WHERE id IN (${wanted})`);
    for (const it = rows.iter({}); it.valid(); it.next()) times.set(Number(it.get('id')), BigInt(it.get('ts') as bigint));
  }
  return times;
}

const REPEAT_MS = 200;
/** Opening the UI can take a while on a slow connection. */
const GIVE_UP_MS = 60_000;

/** The tab with the UI. All links of a report use the same one. */
export class UiTab {
  private readonly origin: string;
  private readonly times: ReadonlyMap<number, bigint>;
  private tab?: Window;
  private waitingFor?: string;
  private timer?: ReturnType<typeof setInterval>;

  private readonly onMessage = ({data, source, origin}: MessageEvent) => {
    if (source !== this.tab || origin !== this.origin) return;
    const answer = data?.agentprof;
    if (answer?.type === 'received' && answer.id === this.waitingFor) this.stop();
  };

  constructor(private readonly links: UiLinks) {
    this.origin = new URL(links.ui).origin;
    this.times = unpackTimes(links.events);
    window.addEventListener('message', this.onMessage);
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('message', this.onMessage);
  }

  /** The event with this ID, or undefined if the report doesn't know when it was. */
  event(id: number): LinkTarget | undefined {
    const ts = this.times.get(id);
    return ts === undefined ? undefined : {event: {id, ts: String(ts)}};
  }

  /** Shows something. Call this in a click handler, or browsers block the tab. */
  show(target: LinkTarget, failed: (reason: string) => void): void {
    this.stop();
    const isOpen = this.tab !== undefined && !this.tab.closed;
    const tab = isOpen ? this.tab! : window.open(this.links.ui, 'agentprof');
    if (tab === null) {
      failed('The browser blocked the tab with Agent Profiler.');
      return;
    }
    this.tab = tab;
    tab.focus();
    const version: typeof REPORT_MESSAGE_VERSION = 1;
    const message: ShowMessage = {type: 'show', version, id: `${Date.now()} ${Math.random()}`, recording: this.links.recording, ...target};
    this.waitingFor = message.id;
    // The origin makes sure that no other site can read it.
    const send = () => tab.postMessage({perfettoIgnore: true, agentprof: message}, this.origin);
    if (isOpen) send();
    // The UI can't say when it's ready, so repeat this until it answers.
    const started = Date.now();
    this.timer = setInterval(() => {
      if (!tab.closed && Date.now() - started < GIVE_UP_MS) return send();
      this.stop();
      failed('Agent Profiler didn’t answer.');
    }, REPEAT_MS);
  }

  private stop(): void {
    clearInterval(this.timer);
    this.waitingFor = undefined;
  }
}

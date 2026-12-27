// SPDX-License-Identifier: Apache-2.0
// Tabs that the assistant made, in UI state files. Only their definitions are
// saved, not their results. Queries run only after a click, because a file can be
// from someone else.
import {
  isId,
  isString,
  type StateStore,
  type ViewState,
  viewState,
} from './agentprof_view_state';

interface SavedColumn {
  readonly name: string;
  readonly label?: string;
  readonly format?: string;
  readonly polarity?: string;
  readonly baselineColumn?: string;
}

interface SavedMetric {
  readonly label: string;
  readonly value: number | string;
  readonly baselineValue?: number | null;
  readonly format?: string;
  readonly subtitle?: string;
  readonly pct?: number;
  readonly baselinePct?: number;
  readonly polarity?: string;
}

export interface SavedCard {
  readonly id: string;
  readonly kind: 'table' | 'metrics' | 'bars';
  readonly title: string;
  readonly description?: string;
  readonly sql?: string;
  readonly columns?: ReadonlyArray<SavedColumn>;
  readonly metrics?: ReadonlyArray<SavedMetric>;
  readonly defaultLimit: number;
  readonly baselineRowIndex?: number;
}

export interface SavedTab {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly cards: ReadonlyArray<SavedCard>;
}

type Fields = Readonly<Record<string, unknown>>;
type Checks = Readonly<Record<string, (value: unknown) => boolean>>;

const isNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value);

const optional = (check: (value: unknown) => boolean) => (value: unknown) =>
  value === undefined || check(value);

/** Copies the known fields, or returns nothing if one has the wrong type. */
function read<T>(value: unknown, checks: Checks): T | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const from = value as Fields;
  const names = Object.keys(checks);
  if (!names.every((name) => checks[name]!(from[name]))) return undefined;
  return Object.fromEntries(
    names
      .filter((name) => from[name] !== undefined)
      .map((name) => [name, from[name]]),
  ) as T;
}

/** The items that can be read. The others are left out. */
function readAll<T>(value: unknown, item: (value: unknown) => T | undefined) {
  return (Array.isArray(value) ? value : [])
    .map(item)
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
}

const text = optional(isString);
const number = optional(isNumber);

const readColumn = (value: unknown) =>
  read<SavedColumn>(value, {
    name: isString,
    label: text,
    format: text,
    polarity: text,
    baselineColumn: text,
  });

const readMetric = (value: unknown) =>
  read<SavedMetric>(value, {
    label: isString,
    value: (value) => isNumber(value) || isString(value),
    baselineValue: (value) => value === null || number(value),
    format: text,
    subtitle: text,
    pct: number,
    baselinePct: number,
    polarity: text,
  });

function readCard(value: unknown): SavedCard | undefined {
  const card = read<SavedCard>(value, {
    id: isString,
    kind: (value) => ['table', 'metrics', 'bars'].includes(value as string),
    title: isString,
    description: text,
    sql: text,
    defaultLimit: isId,
    baselineRowIndex: optional(isId),
  });
  const {columns, metrics} = (value ?? {}) as Fields;
  return card && {
    ...card,
    ...(columns !== undefined && {columns: readAll(columns, readColumn)}),
    ...(metrics !== undefined && {metrics: readAll(metrics, readMetric)}),
  };
}

function readTab(value: unknown): SavedTab | undefined {
  const tab = read<SavedTab>(value, {
    id: (value) => isString(value) && /^[\w-]+$/.test(value),
    title: isString,
    icon: isString,
  });
  const cards = readAll((value as Fields | null)?.cards, readCard);
  return tab && cards.length > 0 ? {...tab, cards} : undefined;
}

export class SavedTabs {
  private readonly state: ViewState;

  /** `name` says which plugin the tabs belong to. */
  constructor(store: StateStore | undefined, name: string) {
    this.state = viewState({state: store}, name);
  }

  load(): SavedTab[] {
    return readAll(this.state.optional('tabs', Array.isArray).get(), readTab);
  }

  save(tabs: Iterable<SavedTab>): void {
    // Reading them again leaves out results and what can't be saved.
    const saved = readAll([...tabs], readTab);
    this.state
      .optional('tabs', Array.isArray)
      .set(saved.length > 0 ? saved : undefined);
  }

  /** The sorting and filters of one card. */
  card(tab: string, card: string): ViewState {
    return this.state.part('cards').part(tab).part(card);
  }

  removeCards(tab: string): void {
    this.state.part('cards').part(tab).clear();
  }
}

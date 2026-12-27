// SPDX-License-Identifier: Apache-2.0
// What the user did to a view: open rows, sorting, selections.
//
// In the UI, views read and write the trace's saved state directly, so opening
// a UI state file needs no extra step. Without a host that saves state, as in an
// evidence report, each view keeps its own state in memory.
//
// Saved state can come from someone else's file. Every value is checked when it
// is read, and counts as not set if it has the wrong type.

export interface StateStore {
  read(key: string): unknown;
  /** Undefined removes the value. */
  write(key: string, value: unknown): void;
  keys(): ReadonlyArray<string>;
}

export function memoryStore(): StateStore {
  const values = new Map<string, unknown>();
  return {
    read: (key) => values.get(key),
    write: (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
    },
    keys: () => [...values.keys()],
  };
}

const traceStores = new WeakMap<object, StateStore>();

/** Chooses where the views of a trace keep their state. */
export function setTraceState(trace: object, store: StateStore): void {
  traceStores.set(trace, store);
}

/** Where the views of a trace keep their state: in memory by default. */
export function traceState(trace: object): StateStore {
  let store = traceStores.get(trace);
  if (store === undefined) {
    store = memoryStore();
    traceStores.set(trace, store);
  }
  return store;
}

type Check<T> = (value: unknown) => value is T;

export const isString: Check<string> = (value) => typeof value === 'string';
export const isId: Check<number> = (value): value is number =>
  Number.isSafeInteger(value);
export const isFlag: Check<boolean> = (value) => typeof value === 'boolean';
export function isOneOf<T extends string>(...options: T[]): Check<T> {
  return (value): value is T => options.includes(value as T);
}

/** One saved value. */
export class SavedValue<T> {
  constructor(
    private readonly store: StateStore,
    private readonly key: string,
    private readonly check: Check<T>,
    private readonly initial: T,
  ) {}

  get(): T {
    const value = this.store.read(this.key);
    return this.check(value) ? value : this.initial;
  }

  /** The initial value is not saved, which keeps files small. */
  set(value: T): void {
    if (value === this.get()) return;
    this.store.write(this.key, value === this.initial ? undefined : value);
  }
}

/** A saved set of names or IDs, such as the open rows of a table. */
export class SavedSet<T extends string | number> {
  private source?: unknown;
  private items: ReadonlySet<T> = new Set();

  constructor(
    private readonly store: StateStore,
    private readonly key: string,
    private readonly check: Check<T>,
  ) {}

  private current(): ReadonlySet<T> {
    const source = this.store.read(this.key);
    if (source !== this.source) {
      this.source = source;
      this.items = new Set(
        Array.isArray(source) ? source.filter(this.check) : [],
      );
    }
    return this.items;
  }

  get size(): number {
    return this.current().size;
  }

  has(item: T): boolean {
    return this.current().has(item);
  }

  add(item: T): this {
    if (!this.has(item)) this.save([...this.current(), item]);
    return this;
  }

  delete(item: T): boolean {
    if (!this.has(item)) return false;
    this.save([...this.current()].filter((other) => other !== item));
    return true;
  }

  toggle(item: T): void {
    if (!this.delete(item)) this.add(item);
  }

  clear(): void {
    if (this.size > 0) this.save([]);
  }

  [Symbol.iterator](): Iterator<T> {
    return this.current()[Symbol.iterator]();
  }

  private save(items: ReadonlyArray<T>): void {
    this.store.write(this.key, items.length === 0 ? undefined : items);
  }
}

/** The saved state of one view. */
export class ViewState {
  constructor(
    private readonly store: StateStore,
    private readonly prefix: string,
  ) {}

  /** The state of a part of this view, such as one of several tables. */
  part(name: string | number): ViewState {
    return new ViewState(this.store, `${this.prefix}${name}.`);
  }

  value<T>(name: string, check: Check<T>, initial: T): SavedValue<T> {
    return new SavedValue(this.store, this.prefix + name, check, initial);
  }

  /** A value that can be missing. */
  optional<T>(name: string, check: Check<T>): SavedValue<T | undefined> {
    return new SavedValue<T | undefined>(
      this.store,
      this.prefix + name,
      check,
      undefined,
    );
  }

  names(name: string): SavedSet<string> {
    return new SavedSet(this.store, this.prefix + name, isString);
  }

  ids(name: string): SavedSet<number> {
    return new SavedSet(this.store, this.prefix + name, isId);
  }

  /** Forgets everything about this view and its parts. */
  clear(): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(this.prefix)) this.store.write(key, undefined);
    }
  }
}

/** The open rows, sorting and "show all" of a table. */
export class TableState<Column extends string> {
  readonly open: SavedSet<string>;
  private readonly column: SavedValue<string>;
  private readonly direction: SavedValue<'asc' | 'desc'>;
  private readonly all: SavedValue<boolean>;

  constructor(
    state: ViewState,
    column: Column,
    direction: 'asc' | 'desc' = 'desc',
  ) {
    this.open = state.names('open');
    this.column = state.value<string>('sort', isString, column);
    this.direction = state.value(
      'direction',
      isOneOf('asc', 'desc'),
      direction,
    );
    this.all = state.value('showAll', isFlag, false);
  }

  /** A column that the table doesn't have sorts like the row's name. */
  get sortColumn(): Column {
    return this.column.get() as Column;
  }

  get sortDirection(): 'asc' | 'desc' {
    return this.direction.get();
  }

  /** Sorts by another column, or the other way around. */
  sortBy(column: Column, first: 'asc' | 'desc'): void {
    const reverse = this.sortDirection === 'desc' ? 'asc' : 'desc';
    this.direction.set(this.sortColumn === column ? reverse : first);
    this.column.set(column);
  }

  get showAll(): boolean {
    return this.all.get();
  }

  set showAll(value: boolean) {
    this.all.set(value);
  }
}

const isTexts = (value: unknown): value is Readonly<Record<string, string>> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isString);

/** What the user did to a card with the result of a query. */
export class CardState extends TableState<string> {
  /** Index of the row that the others are compared with. -1 is none, also if
   * the card was made with one. */
  readonly baselineRow: SavedValue<number | undefined>;
  private readonly sql: SavedValue<boolean>;
  private readonly texts: SavedValue<Readonly<Record<string, string>> | undefined>;

  constructor(state: ViewState) {
    // No column is called ''.
    super(state, '');
    this.baselineRow = state.optional('baselineRow', isId);
    this.sql = state.value('sql', isFlag, false);
    this.texts = state.optional('filters', isTexts);
  }

  get showSql(): boolean {
    return this.sql.get();
  }

  set showSql(value: boolean) {
    this.sql.set(value);
  }

  /** Filters by column. */
  get filters(): ReadonlyMap<string, string> {
    return new Map(Object.entries(this.texts.get() ?? {}));
  }

  setFilter(column: string, filter: string): void {
    const filters = new Map(this.filters);
    if (filter === '') filters.delete(column);
    else filters.set(column, filter);
    this.texts.set(filters.size > 0 ? Object.fromEntries(filters) : undefined);
  }

  clearFilters(): void {
    this.texts.set(undefined);
  }
}

/** State that nothing saves, for a part of a view that got none. */
export function unsavedState(): ViewState {
  return new ViewState(memoryStore(), '');
}

/** The state of a view. `name` says which one, and must be unique in the UI. */
export function viewState(
  host: {readonly state?: StateStore},
  name: string,
): ViewState {
  return new ViewState(host.state ?? memoryStore(), `${name}.`);
}

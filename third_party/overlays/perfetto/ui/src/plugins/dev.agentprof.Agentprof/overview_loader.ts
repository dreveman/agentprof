// SPDX-License-Identifier: Apache-2.0
import type {OVERVIEW_QUERIES} from './overview_queries';

export type OverviewTab = 'Summary' | 'Turns' | 'Tools' | 'Sessions' | 'Context' | 'System' | 'Inference';
export type OverviewSection = keyof typeof OVERVIEW_QUERIES;
export interface QueryState<Row> {
  rows?: Row[];
  error?: string;
}
export interface TurnQueries<Row> {
  details: (id: number) => Promise<Row[]>;
  page: (offset: number) => Promise<Row[]>;
}

export const TAB_QUERIES: Record<OverviewTab, readonly OverviewSection[]> = {
  // The embedded PyTorch component owns these tabs' per-span queries.
  Inference: [],
  Summary: ['summary', 'headline', 'runs', 'session_activity', 'activity', 'context_latest',
    'models', 'tools', 'concurrency', 'health', 'system_summary', 'system_tool_summary'],
  Turns: ['summary', 'responses', 'turns', 'turn_summary', 'turn_unassigned', 'system_summary', 'system_turns'],
  Tools: ['summary', 'tools', 'slow', 'scripts', 'script_calls', 'system_summary', 'system_tool_summary', 'system_tools', 'system_processes'],
  Sessions: ['summary', 'sessions', 'capture_activity', 'system_summary', 'system_sessions'],
  Context: ['summary', 'context_latest', 'context_snapshots', 'context_changes',
    'context_history', 'context_compactions', 'context_cache'],
  System: ['summary', 'system_summary', 'system_process_groups', 'system_processes', 'system_threads', 'system_tool_summary', 'system_tools'],
};

export function createTurnSetup(query: () => Promise<unknown>) {
  let pending: Promise<unknown> | undefined;
  return () => (pending ??= Promise.resolve().then(query).catch((error) => {
    pending = undefined;
    throw error;
  }));
}

export class OverviewLoader<Row> {
  private disposed = false;
  private turnGeneration = 0;
  private readonly sections = new Map<OverviewSection, Promise<void>>();
  private readonly details = new Map<number, Promise<void>>();
  readonly turnDetails = new Map<number, QueryState<Row>>();
  loadingMoreTurns = false;
  turnPageError?: string;

  constructor(
    private readonly query: (section: OverviewSection) => Promise<Row[]>,
    private readonly changed: () => void,
    readonly data: Partial<Record<OverviewSection, QueryState<Row>>> = {},
    private readonly turnQueries?: TurnQueries<Row>,
  ) {}

  private current(generation?: number) {
    return !this.disposed && (generation === undefined || generation === this.turnGeneration);
  }

  open(tab: OverviewTab): Promise<void[]> {
    if (this.disposed) return Promise.resolve([]);
    return Promise.all(TAB_QUERIES[tab].flatMap(key => {
      const summary = this.data.summary?.rows?.[0] as {scripts?: unknown} | undefined;
      if (tab === 'Tools' && (key === 'scripts' || key === 'script_calls') && summary &&
          Number(summary.scripts ?? 0) === 0) return [];
      const sysSummary = this.data.system_summary?.rows?.[0] as {has_system_data?: unknown} | undefined;
      if (tab !== 'System' && key !== 'system_summary' && key.startsWith('system_') && sysSummary &&
          Number(sysSummary.has_system_data ?? 0) === 0) return [];
      return [this.loadSection(key)];
    }));
  }

  private loadSection(key: OverviewSection): Promise<void> {
    const pending = this.sections.get(key);
    if (pending) return pending;
    if (this.data[key] !== undefined || this.disposed) return Promise.resolve();
    this.data[key] = {};
    const generation = key === 'turns' || key === 'turn_summary' || key === 'turn_unassigned' || key === 'system_turns' ? this.turnGeneration : undefined;
    const task = Promise.resolve()
      .then(() => this.current(generation) ? this.query(key) : [])
      .then((rows) => {if (this.current(generation)) this.data[key] = {rows};})
      .catch((error) => {if (this.current(generation)) this.data[key] = {error: String(error)};})
      .finally(() => {if (this.current(generation)) this.changed();});
    this.sections.set(key, task);
    return task;
  }

  async preload() {
    await Promise.all([this.loadSection('summary'), this.loadSection('system_summary')]);
    const system = this.data.system_summary?.rows?.[0] as {has_system_data?: unknown} | undefined;
    const tabs = Object.keys(TAB_QUERIES) as OverviewTab[];
    await Promise.all(tabs.filter(tab => tab !== 'System' || Number(system?.has_system_data ?? 0) > 0)
      .map(tab => this.open(tab)));
  }

  retryTurns() {
    if (this.disposed || !(this.data.turns?.error || this.data.turn_unassigned?.error)) return;
    this.turnGeneration++;
    for (const key of ['turns', 'turn_summary', 'turn_unassigned', 'system_turns'] as const) {
      delete this.data[key];
      this.sections.delete(key);
    }
    this.turnDetails.clear();
    this.details.clear();
    this.turnPageError = undefined;
    this.loadingMoreTurns = false;
    this.open('Turns');
    this.changed();
  }

  openTurn(id: number): Promise<void> {
    const pending = this.details.get(id);
    if (pending) return pending;
    if (this.disposed || !this.turnQueries || this.turnDetails.has(id)) return Promise.resolve();
    this.turnDetails.set(id, {});
    const query = this.turnQueries;
    const generation = this.turnGeneration;
    const task = Promise.resolve()
      .then(() => this.current(generation) ? query.details(id) : [])
      .then((rows) => {if (this.current(generation)) this.turnDetails.set(id, {rows});})
      .catch((error) => {if (this.current(generation)) this.turnDetails.set(id, {error: String(error)});})
      .finally(() => {if (this.current(generation)) this.changed();});
    this.details.set(id, task);
    return task;
  }

  retryTurn(id: number) {
    if (this.disposed || !this.turnDetails.get(id)?.error) return;
    this.turnDetails.delete(id);
    this.details.delete(id);
    this.openTurn(id);
  }

  moreTurns(): Promise<void> | undefined {
    const rows = this.data.turns?.rows;
    if (this.disposed || this.loadingMoreTurns || !rows || !this.turnQueries) return undefined;
    const query = this.turnQueries;
    const generation = this.turnGeneration;
    this.loadingMoreTurns = true;
    this.turnPageError = undefined;
    this.changed();
    return Promise.resolve()
      .then(() => this.current(generation) ? query.page(rows.length) : [])
      .then((next) => {if (this.current(generation)) this.data.turns = {rows: [...rows, ...next]};})
      .catch((error) => {if (this.current(generation)) this.turnPageError = String(error);})
      .finally(() => {
        if (this.current(generation)) {
          this.loadingMoreTurns = false;
          this.changed();
        }
      });
  }

  dispose() {
    this.disposed = true;
    this.turnDetails.clear();
    this.sections.clear();
    this.details.clear();
  }
}

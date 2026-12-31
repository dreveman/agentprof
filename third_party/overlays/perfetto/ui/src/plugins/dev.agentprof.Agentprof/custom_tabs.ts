// SPDX-License-Identifier: Apache-2.0

// Custom Overview tabs created through the Intelletto assistant: a per-trace
// store of tabs whose cards are populated by PerfettoSQL queries, plus the
// pure formatting, filtering, and delta helpers the card rendering uses.
// This module has no widget imports so the store and helpers stay unit
// testable; rendering lives in custom_tab_view.ts.

import {SavedTabs} from '../../core/embedder/agentprof_saved_tabs';
import {isId, traceState, type StateStore, type ViewState} from '../../core/embedder/agentprof_view_state';
import type {QueryEngine} from '../../core/embedder/agentprof_view_host';
import type {Trace} from '../../public/trace';
import type {Engine} from '../../trace_processor/engine';
import type {SqlValue} from '../../trace_processor/query_result';

export const CUSTOM_TAB_PREFIX = 'custom:';
const MAX_CARD_ROWS = 5000;
const DEFAULT_ROW_LIMIT = 10;

export type CustomCardKind = 'table' | 'metrics' | 'bars';

export type CustomColumnFormat =
  | 'auto'
  | 'duration_ns'
  | 'latency_ms'
  | 'bytes'
  | 'cost_usd'
  | 'percent'
  | 'throughput_tok_s'
  | 'throughput_req_s'
  | 'number'
  | 'string'
  | 'share_bar'
  | 'bar';

export interface CustomColumnSpec {
  readonly name: string;
  readonly label?: string;
  readonly format?: CustomColumnFormat;
  readonly polarity?: MetricPolarity;
  readonly baselineColumn?: string;
}

export interface CustomMetricItemSpec {
  readonly label: string;
  readonly value: number | string;
  readonly baselineValue?: number | null;
  readonly format?: CustomColumnFormat;
  readonly subtitle?: string;
  readonly pct?: number;
  readonly baselinePct?: number;
  readonly polarity?: MetricPolarity;
}

export interface CustomCardInput {
  readonly cardId?: string;
  readonly kind?: CustomCardKind;
  readonly title: string;
  readonly description?: string;
  readonly sql?: string;
  readonly columns?: ReadonlyArray<CustomColumnSpec>;
  readonly metrics?: ReadonlyArray<CustomMetricItemSpec>;
  readonly defaultLimit?: number;
  readonly baselineRowIndex?: number;
}

export interface CustomCardResult {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<Record<string, SqlValue | number>>;
  readonly totalRows: number;
  readonly truncated: boolean;
  readonly error?: string;
}

export interface CustomCardState {
  readonly id: string;
  kind: CustomCardKind;
  title: string;
  description?: string;
  sql?: string;
  columns?: ReadonlyArray<CustomColumnSpec>;
  metrics?: ReadonlyArray<CustomMetricItemSpec>;
  defaultLimit: number;
  baselineRowIndex?: number;
  result?: CustomCardResult;
  loading?: boolean;
}

export interface CustomTabState {
  readonly id: string;
  readonly key: string;
  title: string;
  icon: string;
  readonly cards: CustomCardState[];
}

/** One root session, as reported to the assistant through the overview
 * context provider: enough to identify a session and pick it as a baseline,
 * never prompt text or tool arguments. */
export interface CustomTabSessionSummary {
  readonly captureId: number;
  readonly session: string;
  readonly harness: string;
  readonly model: string;
}

export interface OverviewActiveContext {
  activeTabKey?: string;
  selectedCaptureId?: number;
  baselineCaptureId?: number;
  sessions?: ReadonlyArray<CustomTabSessionSummary>;
}

const customTabStores = new WeakMap<Trace, CustomTabStore>();
const overviewContextByTrace = new WeakMap<Trace, OverviewActiveContext>();

export function getOverviewActiveContext(trace: Trace): OverviewActiveContext {
  let ctx = overviewContextByTrace.get(trace);
  if (!ctx) {
    ctx = {};
    overviewContextByTrace.set(trace, ctx);
  }
  return ctx;
}

export function setOverviewActiveContext(
  trace: Trace,
  update: Partial<OverviewActiveContext>,
): void {
  const ctx = getOverviewActiveContext(trace);
  if ('activeTabKey' in update) ctx.activeTabKey = update.activeTabKey;
  if ('selectedCaptureId' in update) ctx.selectedCaptureId = update.selectedCaptureId;
  if ('baselineCaptureId' in update) ctx.baselineCaptureId = update.baselineCaptureId;
  if ('sessions' in update) ctx.sessions = update.sessions;
}

export function normalizeCustomSlug(raw: string, fallback: string): string {
  const stripped = raw.trim().replace(/^custom:/i, '');
  const slug = stripped
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

export function toCustomTabKey(tabId: string): string {
  return `${CUSTOM_TAB_PREFIX}${normalizeCustomSlug(tabId, 'tab')}`;
}

export function isCustomTabKey(key: string): boolean {
  return key.startsWith(CUSTOM_TAB_PREFIX);
}

export async function executeCustomCardQuery(
  engine: QueryEngine,
  sql: string,
): Promise<CustomCardResult> {
  try {
    const queryResult = await engine.query(sql);
    const columns = queryResult.columns();
    const rows: Array<Record<string, SqlValue | number>> = [];
    let truncated = false;
    for (const it = queryResult.iter({}); it.valid(); it.next()) {
      if (rows.length >= MAX_CARD_ROWS) {
        truncated = true;
        break;
      }
      const row: Record<string, SqlValue | number> = {};
      for (const col of columns) {
        const val = it.get(col);
        row[col] = typeof val === 'bigint' ? Number(val) : val;
      }
      rows.push(row);
    }
    return {columns, rows, totalRows: rows.length, truncated};
  } catch (err) {
    return {
      columns: [],
      rows: [],
      totalRows: 0,
      truncated: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function buildCardState(
  engine: Engine,
  input: CustomCardInput,
  fallbackId: string,
): Promise<CustomCardState> {
  const kind: CustomCardKind = input.kind ?? 'table';
  const cardId = normalizeCustomSlug(input.cardId || input.title, fallbackId);
  const defaultLimit = Math.max(1, Math.round(input.defaultLimit ?? DEFAULT_ROW_LIMIT));
  const sql = input.sql?.trim();
  let result: CustomCardResult | undefined;
  if (sql !== undefined && sql !== '') {
    result = await executeCustomCardQuery(engine, sql);
  } else if (kind !== 'metrics' || !input.metrics || input.metrics.length === 0) {
    result = {
      columns: [],
      rows: [],
      totalRows: 0,
      truncated: false,
      error: 'Card requires a non-empty `sql` query (or `metrics` items for kind="metrics").',
    };
  }
  return {
    id: cardId,
    kind,
    title: input.title,
    description: input.description,
    sql,
    columns: input.columns,
    metrics: input.metrics,
    defaultLimit,
    baselineRowIndex: input.baselineRowIndex,
    result,
    loading: false,
  };
}

export class CustomTabStore {
  private readonly tabs = new Map<string, CustomTabState>();
  private readonly saved: SavedTabs;

  constructor(state?: StateStore) {
    this.saved = new SavedTabs(state, 'agentprof.custom');
    for (const tab of this.saved.load()) {
      this.tabs.set(tab.id, {
        ...tab,
        key: CUSTOM_TAB_PREFIX + tab.id,
        cards: tab.cards.map((card) => ({...card}) as CustomCardState),
      });
    }
  }

  private save(): void {
    this.saved.save(this.tabs.values());
  }

  /** The sorting and filters of a card. */
  cardState(tabId: string, cardId: string): ViewState {
    return this.saved.card(tabId, cardId);
  }

  listTabs(): ReadonlyArray<CustomTabState> {
    return Array.from(this.tabs.values());
  }

  getTab(tabIdOrKey: string): CustomTabState | undefined {
    const id = normalizeCustomSlug(tabIdOrKey, '');
    return this.tabs.get(id);
  }

  getTabByKey(key: string): CustomTabState | undefined {
    if (!isCustomTabKey(key)) return undefined;
    const id = key.slice(CUSTOM_TAB_PREFIX.length);
    return this.tabs.get(id);
  }

  async upsertTab(
    engine: Engine,
    opts: {
      readonly tabId: string;
      readonly title: string;
      readonly icon?: string;
      readonly cards: ReadonlyArray<CustomCardInput>;
    },
  ): Promise<CustomTabState> {
    const id = normalizeCustomSlug(opts.tabId || opts.title, 'custom-tab');
    const key = `${CUSTOM_TAB_PREFIX}${id}`;
    const cards: CustomCardState[] = [];
    const seenCardIds = new Set<string>();
    for (let i = 0; i < opts.cards.length; i++) {
      const cardInput = opts.cards[i];
      if (!cardInput) continue;
      const nextCard = await buildCardState(engine, cardInput, `card-${i + 1}`);
      let uniqueId = nextCard.id;
      if (seenCardIds.has(uniqueId)) uniqueId = `${uniqueId}-${i + 1}`;
      seenCardIds.add(uniqueId);
      cards.push({...nextCard, id: uniqueId});
    }
    const tab: CustomTabState = {
      id,
      key,
      title: opts.title,
      icon: opts.icon?.trim() || 'table_chart',
      cards,
    };
    this.tabs.set(id, tab);
    this.save();
    return tab;
  }

  async upsertCard(
    engine: Engine,
    opts: {
      readonly tabId: string;
      readonly tabTitle?: string;
      readonly tabIcon?: string;
      readonly card: CustomCardInput;
    },
  ): Promise<{readonly tab: CustomTabState; readonly card: CustomCardState}> {
    const id = normalizeCustomSlug(opts.tabId || opts.tabTitle || 'custom-tab', 'custom-tab');
    let tab = this.tabs.get(id);
    if (!tab) {
      tab = {
        id,
        key: `${CUSTOM_TAB_PREFIX}${id}`,
        title: opts.tabTitle?.trim() || opts.tabId.trim() || 'Custom',
        icon: opts.tabIcon?.trim() || 'table_chart',
        cards: [],
      };
      this.tabs.set(id, tab);
    } else {
      if (opts.tabTitle !== undefined && opts.tabTitle.trim() !== '') tab.title = opts.tabTitle.trim();
      if (opts.tabIcon !== undefined && opts.tabIcon.trim() !== '') tab.icon = opts.tabIcon.trim();
    }
    const nextCard = await buildCardState(engine, opts.card, `card-${tab.cards.length + 1}`);
    const existingIdx = tab.cards.findIndex((c) => c.id === nextCard.id);
    if (existingIdx >= 0) tab.cards[existingIdx] = nextCard;
    else tab.cards.push(nextCard);
    this.cardState(id, nextCard.id).optional('baselineRow', isId).set(undefined);
    this.save();
    return {tab, card: nextCard};
  }

  removeTab(tabIdOrKey: string): boolean {
    const id = normalizeCustomSlug(tabIdOrKey, '');
    const removed = this.tabs.delete(id);
    this.saved.removeCards(id);
    this.save();
    return removed;
  }

  removeCard(tabIdOrKey: string, cardId: string): boolean {
    const tab = this.getTab(tabIdOrKey);
    if (!tab) return false;
    const normCardId = normalizeCustomSlug(cardId, cardId);
    const idx = tab.cards.findIndex((c) => c.id === normCardId || c.id === cardId);
    if (idx === -1) return false;
    tab.cards.splice(idx, 1);
    if (tab.cards.length === 0) this.tabs.delete(tab.id);
    this.save();
    return true;
  }
}

export function getCustomTabStore(trace: Trace): CustomTabStore {
  let store = customTabStores.get(trace);
  if (!store) {
    store = new CustomTabStore(traceState(trace));
    customTabStores.set(trace, store);
  }
  return store;
}

export function normalizeColumnFormat(raw?: string): CustomColumnFormat {
  if (!raw) return 'auto';
  const lower = raw.trim().toLowerCase();
  switch (lower) {
    case 'duration_ns':
    case 'duration':
    case 'ns':
    case 'time':
    case 'time_ns':
      return 'duration_ns';
    case 'latency_ms':
    case 'latency':
    case 'ms':
    case 'duration_ms':
      return 'latency_ms';
    case 'bytes':
    case 'byte':
    case 'memory':
    case 'size':
      return 'bytes';
    case 'cost_usd':
    case 'cost':
    case 'usd':
    case 'currency':
      return 'cost_usd';
    case 'percent':
    case 'pct':
    case 'percentage':
    case '%':
      return 'percent';
    case 'throughput_tok_s':
    case 'tok/s':
    case 'tps':
    case 'tokens_per_sec':
      return 'throughput_tok_s';
    case 'throughput_req_s':
    case 'req/s':
    case 'rps':
    case 'requests_per_sec':
      return 'throughput_req_s';
    case 'number':
    case 'num':
    case 'int':
    case 'integer':
    case 'float':
    case 'count':
      return 'number';
    case 'string':
    case 'str':
    case 'text':
      return 'string';
    case 'share_bar':
    case 'share':
      return 'share_bar';
    case 'bar':
      return 'bar';
    default:
      return 'auto';
  }
}

export type MetricPolarity = 'higher_is_better' | 'lower_is_better' | 'neutral';
export type MetricDeltaTone = 'better' | 'worse' | 'neutral';

export interface MetricDelta {
  readonly text: string;
  readonly tone: MetricDeltaTone;
}

export function normalizePolarity(raw?: string): MetricPolarity | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'higher_is_better' || lower === 'higher' || lower === 'more_is_better' || lower === 'up') return 'higher_is_better';
  if (lower === 'lower_is_better' || lower === 'lower' || lower === 'less_is_better' || lower === 'down') return 'lower_is_better';
  if (lower === 'neutral' || lower === 'none') return 'neutral';
  return undefined;
}

export function resolveColumnSpecs(
  columns: ReadonlyArray<string>,
  specs?: ReadonlyArray<CustomColumnSpec>,
): Map<string, CustomColumnSpec> {
  const map = new Map<string, CustomColumnSpec>();
  if (!specs || specs.length === 0) return map;
  const byExact = new Map<string, CustomColumnSpec>();
  const byLower = new Map<string, CustomColumnSpec>();
  for (const rawSpec of specs) {
    const normalized: CustomColumnSpec = {
      ...rawSpec,
      format: rawSpec.format !== undefined ? normalizeColumnFormat(rawSpec.format) : undefined,
      polarity: rawSpec.polarity !== undefined ? normalizePolarity(rawSpec.polarity) : undefined,
    };
    byExact.set(normalized.name, normalized);
    byLower.set(normalized.name.toLowerCase(), normalized);
  }
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col === undefined) continue;
    const positionalSpec = specs.length === columns.length ? specs[i] : undefined;
    const match =
      byExact.get(col) ??
      byLower.get(col.toLowerCase()) ??
      (positionalSpec !== undefined
        ? {
            ...positionalSpec,
            name: col,
            format:
              positionalSpec.format !== undefined
                ? normalizeColumnFormat(positionalSpec.format)
                : undefined,
            polarity:
              positionalSpec.polarity !== undefined
                ? normalizePolarity(positionalSpec.polarity)
                : undefined,
          }
        : undefined);
    if (match !== undefined) map.set(col, match);
  }
  return map;
}

// Human-readable nanosecond durations, mirroring Duration.humanise in
// base/time (units ns/µs/ms/s, four significant digits) without pulling
// that module into this data-only file, so the store stays importable
// from the overlay source tree in tests.
function humaniseNs(ns: bigint): string {
  if (ns < 1n) return '0s';
  const units = ['ns', 'µs', 'ms', 's'];
  let n = Math.abs(Number(ns));
  let u = 0;
  while (n >= 1000 && u + 1 < units.length) {n /= 1000; ++u;}
  const signed = (ns < 0n ? -1 : 1) * n;
  const digits = Math.ceil(Math.log10(Math.abs(signed)));
  const factor = 10 ** (4 - digits);
  const rounded = Math.round(signed * factor) / factor;
  return `${rounded}${units[u]}`;
}

function formatBytesValue(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)} TB`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)} GB`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)} MB`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)} KB`;
  return `${Math.round(bytes).toLocaleString()} B`;
}

export function formatThroughput(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  const decimals = Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toLocaleString(undefined, {minimumFractionDigits: decimals, maximumFractionDigits: decimals})} ${unit}`;
}

export function formatLatencyMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  const decimals = Math.abs(value) >= 100 ? 1 : 2;
  return `${value.toLocaleString(undefined, {minimumFractionDigits: decimals, maximumFractionDigits: decimals})} ms`;
}

export function defaultPolarityForFormat(format?: CustomColumnFormat): MetricPolarity {
  switch (format) {
    case 'duration_ns':
    case 'latency_ms':
    case 'cost_usd':
      return 'lower_is_better';
    case 'throughput_tok_s':
    case 'throughput_req_s':
      return 'higher_is_better';
    default:
      return 'neutral';
  }
}

function formatUsdMagnitude(abs: number): string {
  if (abs === 0) return '$0.00';
  if (abs < 0.0001) return '<$0.0001';
  if (abs < 0.01) return `$${abs.toFixed(4)}`;
  if (abs < 1) return `$${abs.toFixed(3)}`;
  return `$${abs.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
}

export function formatCustomCellValue(
  value: SqlValue | number | undefined,
  format: CustomColumnFormat = 'auto',
): string {
  if (value === null || value === undefined) return '—';
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    switch (format) {
      case 'duration_ns': {
        if (value < 0) return `-${humaniseNs(BigInt(Math.round(Math.abs(value))))}`;
        return humaniseNs(BigInt(Math.round(value)));
      }
      case 'latency_ms':
        return formatLatencyMs(value);
      case 'bytes':
        return formatBytesValue(value);
      case 'cost_usd':
        return `${value < 0 ? '-' : ''}${formatUsdMagnitude(Math.abs(value))}`;
      case 'percent':
        return `${value.toFixed(1)}%`;
      case 'throughput_tok_s':
        return formatThroughput(value, 'tok/s');
      case 'throughput_req_s':
        return formatThroughput(value, 'req/s');
      case 'string':
        return String(value);
      case 'share_bar':
      case 'bar':
      case 'number':
      case 'auto':
      default:
        return Number.isInteger(value)
          ? value.toLocaleString()
          : value.toLocaleString(undefined, {maximumFractionDigits: 3});
    }
  }
  return String(value);
}

export function classifyMetricDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  polarity: MetricPolarity = 'neutral',
  sameThresholdPct = 1,
): MetricDeltaTone {
  if (
    polarity === 'neutral' || cur === null || cur === undefined ||
    base === null || base === undefined ||
    !Number.isFinite(cur) || !Number.isFinite(base) || cur === base
  ) return 'neutral';
  const relPct = base !== 0 ? (Math.abs(cur - base) / Math.abs(base)) * 100 : Infinity;
  if (relPct < sameThresholdPct) return 'neutral';
  if (polarity === 'higher_is_better') return cur > base ? 'better' : 'worse';
  return cur < base ? 'better' : 'worse';
}

export function computeCustomDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  format: CustomColumnFormat = 'auto',
  polarity?: MetricPolarity,
): MetricDelta | undefined {
  if (
    cur === null || cur === undefined || base === null || base === undefined ||
    !Number.isFinite(cur) || !Number.isFinite(base)
  ) return undefined;
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  let diffStr: string;
  switch (format) {
    case 'duration_ns': {
      const absNs = BigInt(Math.round(Math.abs(diff)));
      diffStr = absNs === 0n ? '+0s' : `${diff >= 0 ? '+' : '-'}${humaniseNs(absNs)}`;
      break;
    }
    case 'latency_ms':
      diffStr = `${sign}${diff.toFixed(Math.abs(diff) >= 100 ? 1 : 2)} ms`;
      break;
    case 'bytes':
      diffStr = diff === 0 ? '+0 B' : `${diff > 0 ? '+' : '-'}${formatBytesValue(Math.abs(diff))}`;
      break;
    case 'cost_usd':
      diffStr = diff === 0 ? '+$0.00' : `${diff > 0 ? '+' : '-'}${formatUsdMagnitude(Math.abs(diff))}`;
      break;
    case 'percent':
      diffStr = `${sign}${diff.toFixed(1)}%`;
      break;
    case 'throughput_tok_s':
      diffStr = `${sign}${diff.toFixed(1)} tok/s`;
      break;
    case 'throughput_req_s':
      diffStr = `${sign}${diff.toFixed(2)} req/s`;
      break;
    default:
      diffStr = Number.isInteger(diff)
        ? `${sign}${diff.toLocaleString()}`
        : `${sign}${diff.toLocaleString(undefined, {maximumFractionDigits: 2})}`;
      break;
  }
  const pct = base === 0 ? (diff === 0 ? '+0%' : `${sign}inf%`) : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  const effectivePolarity = polarity ?? defaultPolarityForFormat(format);
  return {text: `(${diffStr}) (${pct})`, tone: classifyMetricDelta(cur, base, effectivePolarity)};
}

export function matchesColumnFilter(
  rawValue: SqlValue | number | undefined,
  formattedValue: string,
  filterExpr: string,
): boolean {
  const trimmed = filterExpr.trim();
  if (trimmed === '') return true;
  const opMatch = trimmed.match(/^(>=|<=|!=|<>|>|<|=)\s*(.+)$/);
  if (opMatch) {
    const [, op, rhsText = ''] = opMatch;
    const rhsTrimmed = rhsText.trim();
    const rhsNum = Number(rhsTrimmed.replace(/,/g, ''));
    if (typeof rawValue === 'number' && rhsTrimmed !== '' && Number.isFinite(rhsNum)) {
      switch (op) {
        case '>': return rawValue > rhsNum;
        case '>=': return rawValue >= rhsNum;
        case '<': return rawValue < rhsNum;
        case '<=': return rawValue <= rhsNum;
        case '=': return rawValue === rhsNum;
        case '!=':
        case '<>': return rawValue !== rhsNum;
      }
    }
    const rawStr = rawValue === null || rawValue === undefined ? '' : String(rawValue);
    const lowerRaw = rawStr.toLowerCase();
    const lowerFmt = formattedValue.toLowerCase();
    const lowerRhs = rhsTrimmed.toLowerCase();
    if (op === '=') return lowerRaw === lowerRhs || lowerFmt === lowerRhs;
    if (op === '!=' || op === '<>') return lowerRaw !== lowerRhs && lowerFmt !== lowerRhs;
  }
  const needle = trimmed.toLowerCase();
  const rawStr = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  return rawStr.toLowerCase().includes(needle) || formattedValue.toLowerCase().includes(needle);
}

export function isColumnNumeric(
  rows: ReadonlyArray<Record<string, SqlValue | number>>,
  col: string,
): boolean {
  let seenNumber = false;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') seenNumber = true;
    else return false;
  }
  return seenNumber;
}

export function resolveRowSliceSelection(
  row: Record<string, SqlValue | number>,
  columns: ReadonlyArray<string>,
): {readonly table: string; readonly id: number} | undefined {
  if (typeof row['slice_id'] === 'number' && Number.isInteger(row['slice_id'])) {
    const table = typeof row['table'] === 'string' && row['table'].trim() !== '' ? row['table'].trim() : 'slice';
    return {table, id: row['slice_id']};
  }
  if (
    typeof row['id'] === 'number' &&
    Number.isInteger(row['id']) &&
    (columns.includes('ts') || columns.includes('dur') || columns.includes('track_id') || columns.includes('table'))
  ) {
    const table = typeof row['table'] === 'string' && row['table'].trim() !== '' ? row['table'].trim() : 'slice';
    return {table, id: row['id']};
  }
  return undefined;
}

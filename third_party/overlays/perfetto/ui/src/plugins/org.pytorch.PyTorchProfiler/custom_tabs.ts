// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 The Android Open Source Project
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import m from 'mithril';
import {Duration, Time} from '../../base/time';
import {SavedTabs} from '../../core/embedder/agentprof_saved_tabs';
import {CardState, isId, traceState, unsavedState, type StateStore, type ViewState} from '../../core/embedder/agentprof_view_state';
import type {Trace} from '../../public/trace';
import type {Engine} from '../../trace_processor/engine';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {navigate} from './navigation';
import type {ProfilerSpan} from './overview_data';
import {
  classifyMetricDelta,
  formatLatencyMs,
  formatThroughput,
  type MetricDelta,
  type MetricPolarity,
  renderMetricDelta,
} from './workload';

export const CUSTOM_TAB_PREFIX = 'custom:';
const MAX_CARD_ROWS = 5000;
const DEFAULT_ROW_LIMIT = 10;

export type CustomCardKind = 'table' | 'metrics' | 'bars';

export type CustomColumnFormat =
  | 'auto'
  | 'duration_ns'
  | 'latency_ms'
  | 'bytes'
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

export interface OverviewActiveContext {
  spans?: ReadonlyArray<ProfilerSpan>;
  selectedSpan?: ProfilerSpan;
  baselineSpan?: ProfilerSpan;
  activeTabKey?: string;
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
  if ('spans' in update) {
    ctx.spans = update.spans;
  }
  if ('selectedSpan' in update) {
    ctx.selectedSpan = update.selectedSpan;
  }
  if ('baselineSpan' in update) {
    ctx.baselineSpan = update.baselineSpan;
  }
  if ('activeTabKey' in update) {
    ctx.activeTabKey = update.activeTabKey;
  }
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
  engine: Engine,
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
    return {
      columns,
      rows,
      totalRows: rows.length,
      truncated,
    };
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
  const defaultLimit = Math.max(
    1,
    Math.round(input.defaultLimit ?? DEFAULT_ROW_LIMIT),
  );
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
    this.saved = new SavedTabs(state, 'pytorch.custom');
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
      if (cardInput === undefined) continue;
      const nextCard = await buildCardState(
        engine,
        cardInput,
        `card-${i + 1}`,
      );
      let uniqueId = nextCard.id;
      if (seenCardIds.has(uniqueId)) {
        uniqueId = `${uniqueId}-${i + 1}`;
      }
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
    const id = normalizeCustomSlug(
      opts.tabId || opts.tabTitle || 'custom-tab',
      'custom-tab',
    );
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
      if (opts.tabTitle !== undefined && opts.tabTitle.trim() !== '') {
        tab.title = opts.tabTitle.trim();
      }
      if (opts.tabIcon !== undefined && opts.tabIcon.trim() !== '') {
        tab.icon = opts.tabIcon.trim();
      }
    }

    const nextCard = await buildCardState(
      engine,
      opts.card,
      `card-${tab.cards.length + 1}`,
    );
    const existingIdx = tab.cards.findIndex((c) => c.id === nextCard.id);
    if (existingIdx >= 0) {
      tab.cards[existingIdx] = nextCard;
    } else {
      tab.cards.push(nextCard);
    }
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
    const idx = tab.cards.findIndex(
      (c) => c.id === normCardId || c.id === cardId,
    );
    if (idx === -1) return false;
    tab.cards.splice(idx, 1);
    if (tab.cards.length === 0) {
      this.tabs.delete(tab.id);
    }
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
    case 'percent':
    case 'pct':
    case 'percentage':
    case '%':
      return 'percent';
    case 'throughput_tok_s':
    case 'tok/s':
    case 'tps':
    case 'tpgs':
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

export function normalizePolarity(raw?: string): MetricPolarity | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (
    lower === 'higher_is_better' ||
    lower === 'higher' ||
    lower === 'more_is_better' ||
    lower === 'up'
  ) {
    return 'higher_is_better';
  }
  if (
    lower === 'lower_is_better' ||
    lower === 'lower' ||
    lower === 'less_is_better' ||
    lower === 'down'
  ) {
    return 'lower_is_better';
  }
  if (lower === 'neutral' || lower === 'none') {
    return 'neutral';
  }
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
      format:
        rawSpec.format !== undefined
          ? normalizeColumnFormat(rawSpec.format)
          : undefined,
      polarity:
        rawSpec.polarity !== undefined
          ? normalizePolarity(rawSpec.polarity)
          : undefined,
    };
    byExact.set(normalized.name, normalized);
    byLower.set(normalized.name.toLowerCase(), normalized);
  }

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col === undefined) continue;
    const positional = specs.length === columns.length ? specs[i] : undefined;
    const match =
      byExact.get(col) ??
      byLower.get(col.toLowerCase()) ??
      (positional !== undefined
        ? {
            ...positional,
            name: col,
            format:
              positional.format !== undefined
                ? normalizeColumnFormat(positional.format)
                : undefined,
            polarity:
              positional.polarity !== undefined
                ? normalizePolarity(positional.polarity)
                : undefined,
          }
        : undefined);
    if (match !== undefined) {
      map.set(col, match);
    }
  }
  return map;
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

export function defaultPolarityForFormat(
  format?: CustomColumnFormat,
): MetricPolarity {
  switch (format) {
    case 'duration_ns':
    case 'latency_ms':
      return 'lower_is_better';
    case 'throughput_tok_s':
    case 'throughput_req_s':
      return 'higher_is_better';
    default:
      return 'neutral';
  }
}

export function formatCustomCellValue(
  value: SqlValue | number | undefined,
  format: CustomColumnFormat = 'auto',
): string {
  if (value === null || value === undefined) return '—';
  if (value instanceof Uint8Array) {
    return `<${value.byteLength} bytes>`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    switch (format) {
      case 'duration_ns': {
        if (value < 0) {
          return `-${Duration.humanise(BigInt(Math.round(Math.abs(value))))}`;
        }
        return Duration.humanise(BigInt(Math.round(value)));
      }
      case 'latency_ms':
        return formatLatencyMs(value);
      case 'bytes':
        return formatBytesValue(value);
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

export function computeCustomDelta(
  cur: number | null | undefined,
  base: number | null | undefined,
  format: CustomColumnFormat = 'auto',
  polarity?: MetricPolarity,
): MetricDelta | undefined {
  if (
    cur === null ||
    cur === undefined ||
    base === null ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base)
  ) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  let diffStr: string;
  switch (format) {
    case 'duration_ns': {
      const absNs = BigInt(Math.round(Math.abs(diff)));
      diffStr =
        absNs === 0n
          ? '+0s'
          : `${diff >= 0 ? '+' : '-'}${Duration.humanise(absNs)}`;
      break;
    }
    case 'latency_ms':
      diffStr = `${sign}${diff.toFixed(Math.abs(diff) >= 100 ? 1 : 2)} ms`;
      break;
    case 'bytes':
      diffStr =
        diff === 0
          ? '+0 B'
          : `${diff > 0 ? '+' : '-'}${formatBytesValue(Math.abs(diff))}`;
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
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  const effectivePolarity = polarity ?? defaultPolarityForFormat(format);
  return {
    text: `(${diffStr}) (${pct})`,
    tone: classifyMetricDelta(cur, base, effectivePolarity),
  };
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
    if (
      typeof rawValue === 'number' &&
      rhsTrimmed !== '' &&
      Number.isFinite(rhsNum)
    ) {
      switch (op) {
        case '>':
          return rawValue > rhsNum;
        case '>=':
          return rawValue >= rhsNum;
        case '<':
          return rawValue < rhsNum;
        case '<=':
          return rawValue <= rhsNum;
        case '=':
          return rawValue === rhsNum;
        case '!=':
        case '<>':
          return rawValue !== rhsNum;
      }
    }
    const rawStr =
      rawValue === null || rawValue === undefined ? '' : String(rawValue);
    const lowerRaw = rawStr.toLowerCase();
    const lowerFmt = formattedValue.toLowerCase();
    const lowerRhs = rhsTrimmed.toLowerCase();
    if (op === '=') {
      return lowerRaw === lowerRhs || lowerFmt === lowerRhs;
    }
    if (op === '!=' || op === '<>') {
      return lowerRaw !== lowerRhs && lowerFmt !== lowerRhs;
    }
  }

  const needle = trimmed.toLowerCase();
  const rawStr =
    rawValue === null || rawValue === undefined ? '' : String(rawValue);
  return (
    rawStr.toLowerCase().includes(needle) ||
    formattedValue.toLowerCase().includes(needle)
  );
}

function isColumnNumeric(
  rows: ReadonlyArray<Record<string, SqlValue | number>>,
  col: string,
): boolean {
  let seenNumber = false;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') {
      seenNumber = true;
    } else {
      return false;
    }
  }
  return seenNumber;
}

function resolveRowSliceSelection(
  row: Record<string, SqlValue | number>,
  columns: ReadonlyArray<string>,
): {readonly table: string; readonly id: number} | undefined {
  if (typeof row['slice_id'] === 'number' && Number.isInteger(row['slice_id'])) {
    const table =
      typeof row['table'] === 'string' && row['table'].trim() !== ''
        ? row['table'].trim()
        : 'slice';
    return {table, id: row['slice_id']};
  }
  if (
    typeof row['id'] === 'number' &&
    Number.isInteger(row['id']) &&
    (columns.includes('ts') ||
      columns.includes('dur') ||
      columns.includes('track_id') ||
      columns.includes('table'))
  ) {
    const table =
      typeof row['table'] === 'string' && row['table'].trim() !== ''
        ? row['table'].trim()
        : 'slice';
    return {table, id: row['id']};
  }
  return undefined;
}

function renderCustomMetricBox(item: {
  readonly label: string;
  readonly valueText: string;
  readonly subtitle?: string;
  readonly pct?: number;
  readonly baselinePct?: number;
  readonly delta?: MetricDelta;
}): m.Children {
  const clamped =
    item.pct !== undefined && Number.isFinite(item.pct)
      ? Math.max(0, Math.min(100, item.pct))
      : undefined;
  const clampedBase =
    item.baselinePct !== undefined && Number.isFinite(item.baselinePct)
      ? Math.max(0, Math.min(100, item.baselinePct))
      : undefined;
  return m(
    'div',
    m('dt', item.label),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', item.valueText),
        renderMetricDelta(item.delta),
      ),
      (item.subtitle !== undefined ||
        clamped !== undefined ||
        clampedBase !== undefined) &&
        m(
          '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
          item.subtitle && m('span.pf-pytorch-metric-box__sub', item.subtitle),
          clamped !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m('.pf-pytorch-cellbar__fill', {
                style: {width: `${clamped.toFixed(1)}%`},
              }),
            ),
          clampedBase !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m(
                '.pf-pytorch-cellbar__fill.pf-pytorch-cellbar__fill--baseline',
                {
                  style: {width: `${clampedBase.toFixed(1)}%`},
                },
              ),
            ),
        ),
    ),
  );
}

function extractMetricsFromCard(card: CustomCardState): ReadonlyArray<{
  readonly label: string;
  readonly valueText: string;
  readonly subtitle?: string;
  readonly pct?: number;
  readonly baselinePct?: number;
  readonly delta?: MetricDelta;
}> {
  if (card.metrics && card.metrics.length > 0) {
    return card.metrics.map((item) => {
      const numVal = typeof item.value === 'number' ? item.value : undefined;
      const valueText =
        typeof item.value === 'number'
          ? formatCustomCellValue(item.value, item.format)
          : item.value;
      const delta =
        numVal !== undefined && item.baselineValue !== undefined
          ? computeCustomDelta(
              numVal,
              item.baselineValue,
              item.format,
              item.polarity,
            )
          : undefined;
      return {
        label: item.label,
        valueText,
        subtitle: item.subtitle,
        pct: item.pct,
        baselinePct: item.baselinePct,
        delta,
      };
    });
  }

  const res = card.result;
  if (!res || res.rows.length === 0 || res.columns.length === 0) return [];
  const cols = res.columns;
  const colSpecByName = resolveColumnSpecs(cols, card.columns);

  // Row-per-metric mode when `label` and `value` columns exist.
  if (cols.includes('label') && cols.includes('value')) {
    return res.rows.map((row) => {
      const label = String(row['label'] ?? '');
      const rawVal = row['value'];
      const fmt =
        typeof row['format'] === 'string'
          ? (row['format'] as CustomColumnFormat)
          : colSpecByName.get('value')?.format;
      const pol =
        typeof row['polarity'] === 'string'
          ? (row['polarity'] as MetricPolarity)
          : colSpecByName.get('value')?.polarity;
      const baseVal =
        typeof row['baseline_value'] === 'number'
          ? row['baseline_value']
          : typeof row['baseline'] === 'number'
            ? row['baseline']
            : undefined;
      const valueText = formatCustomCellValue(rawVal, fmt);
      const delta =
        typeof rawVal === 'number' && baseVal !== undefined
          ? computeCustomDelta(rawVal, baseVal, fmt, pol)
          : undefined;
      const pct = typeof row['pct'] === 'number' ? row['pct'] : undefined;
      const baselinePct =
        typeof row['baseline_pct'] === 'number'
          ? row['baseline_pct']
          : undefined;
      const subtitle =
        typeof row['subtitle'] === 'string' ? row['subtitle'] : undefined;
      return {label, valueText, subtitle, pct, baselinePct, delta};
    });
  }

  // Column-per-metric mode: row 0 is current, optional row 1 is baseline!
  const curRow = res.rows[0];
  if (curRow === undefined) return [];
  const baseRow = res.rows.length > 1 ? res.rows[1] : undefined;
  return cols.map((col) => {
    const spec = colSpecByName.get(col);
    const label = spec?.label ?? col;
    const rawVal = curRow[col];
    const baseCol = spec?.baselineColumn;
    const rawBase =
      baseCol !== undefined
        ? curRow[baseCol]
        : baseRow !== undefined
          ? baseRow[col]
          : undefined;
    const valueText = formatCustomCellValue(rawVal, spec?.format);
    const delta =
      typeof rawVal === 'number' && typeof rawBase === 'number'
        ? computeCustomDelta(rawVal, rawBase, spec?.format, spec?.polarity)
        : undefined;
    const pct =
      spec?.format === 'percent' && typeof rawVal === 'number'
        ? rawVal
        : undefined;
    const baselinePct =
      spec?.format === 'percent' && typeof rawBase === 'number'
        ? rawBase
        : undefined;
    return {label, valueText, pct, baselinePct, delta};
  });
}

function renderCustomCellWithVisuals(opts: {
  readonly rawVal: SqlValue | number | undefined;
  readonly rawBase: SqlValue | number | undefined;
  readonly spec?: CustomColumnSpec;
  readonly colSum: number;
  readonly colMax: number;
}): m.Children {
  const {rawVal, rawBase, spec, colSum, colMax} = opts;
  const format = spec?.format ?? 'auto';
  const formatted = formatCustomCellValue(rawVal, format);
  const numVal = typeof rawVal === 'number' ? rawVal : undefined;
  const numBase =
    typeof rawBase === 'number' && rawBase !== rawVal ? rawBase : undefined;
  const delta =
    numVal !== undefined && numBase !== undefined
      ? computeCustomDelta(numVal, numBase, format, spec?.polarity)
      : undefined;

  if ((format === 'share_bar' || format === 'bar') && numVal !== undefined) {
    const denom = format === 'share_bar' ? colSum : colMax;
    const pct = denom > 0 ? Math.max(0, Math.min(100, (numVal / denom) * 100)) : 0;
    const basePct =
      numBase !== undefined && denom > 0
        ? Math.max(0, Math.min(100, (numBase / denom) * 100))
        : undefined;
    const headline =
      format === 'share_bar' ? `${pct.toFixed(1)}%` : formatted;
    return m(
      '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked',
      m(
        'span.pf-pytorch-cellbar__pct',
        headline,
        renderMetricDelta(delta, undefined, true),
      ),
      m(
        '.pf-pytorch-cellbar__track',
        m('.pf-pytorch-cellbar__fill', {style: {width: `${pct.toFixed(1)}%`}}),
      ),
      basePct !== undefined &&
        m(
          '.pf-pytorch-cellbar__track',
          m('.pf-pytorch-cellbar__fill.pf-pytorch-cellbar__fill--baseline', {
            style: {width: `${basePct.toFixed(1)}%`},
          }),
        ),
    );
  }

  if (delta !== undefined) {
    return m(
      'span.pf-pytorch-metric-diff',
      formatted,
      renderMetricDelta(delta, undefined, true),
    );
  }
  return formatted;
}

const CARD_CLASS = 'pf-pytorch-workload pf-pytorch-custom-card';

export interface CustomSqlCardAttrs {
  readonly trace: Trace;
  readonly tab: CustomTabState;
  readonly card: CustomCardState;
  /** Keeps sorting and filters. Without it, they last as long as the card. */
  readonly state?: ViewState;
  readonly onRemoveCard?: () => void;
}

export class CustomSqlCard implements m.ClassComponent<CustomSqlCardAttrs> {
  private state!: CardState;

  oninit({attrs}: m.CVnode<CustomSqlCardAttrs>) {
    this.state = new CardState(attrs.state ?? unsavedState());
  }

  private toggleSort(column: string, isNumeric: boolean) {
    this.state.sortBy(column, isNumeric ? 'desc' : 'asc');
  }

  private async refreshCard(trace: Trace, card: CustomCardState) {
    if (!card.sql) return;
    card.loading = true;
    m.redraw();
    card.result = await executeCustomCardQuery(trace.engine, card.sql);
    card.loading = false;
    m.redraw();
  }

  private renderCardHeader(
    trace: Trace,
    card: CustomCardState,
    hasActiveFilters: boolean,
    hasBaselineRow: boolean,
    onClearBaselineRow: () => void,
    onRemoveCard?: () => void,
  ): m.Children {
    return m(
      'header.pf-pytorch-overview__card-heading',
      m('h2', card.title),
      m(
        '.pf-pytorch-custom-card__actions',
        hasBaselineRow &&
          m(Button, {
            label: 'Clear baseline',
            icon: 'compare_arrows',
            compact: true,
            active: true,
            variant: ButtonVariant.Outlined,
            onclick: onClearBaselineRow,
          }),
        hasActiveFilters &&
          m(Button, {
            label: 'Clear filters',
            icon: 'filter_alt_off',
            compact: true,
            variant: ButtonVariant.Outlined,
            onclick: () => {
              this.state.clearFilters();
            },
          }),
        card.sql && [
          m(Button, {
            label: this.state.showSql ? 'Hide SQL' : 'SQL',
            icon: 'code',
            compact: true,
            active: this.state.showSql,
            variant: ButtonVariant.Outlined,
            onclick: () => {
              this.state.showSql = !this.state.showSql;
            },
          }),
          m(Button, {
            label: 'Refresh',
            icon: 'refresh',
            compact: true,
            loading: card.loading,
            variant: ButtonVariant.Outlined,
            onclick: () => {
              void this.refreshCard(trace, card);
            },
          }),
        ],
        onRemoveCard &&
          m(Button, {
            icon: 'close',
            title: 'Remove card',
            compact: true,
            onclick: onRemoveCard,
          }),
      ),
    );
  }

  private renderMetricsCard(
    trace: Trace,
    card: CustomCardState,
    onRemoveCard?: () => void,
  ): m.Children {
    const items = extractMetricsFromCard(card);
    return m(
      Card,
      {
        className: 'pf-pytorch-workload pf-pytorch-custom-card',
        'data-card-id': card.id,
      },
      this.renderCardHeader(
        trace,
        card,
        false,
        false,
        () => undefined,
        onRemoveCard,
      ),
      card.description &&
        m('p.pf-pytorch-workload__message', card.description),
      this.state.showSql &&
        card.sql &&
        m('pre.pf-pytorch-custom-card__sql', m('code', card.sql)),
      card.result?.error
        ? m(
            'p.pf-pytorch-workload__message.pf-pytorch-custom-card__error',
            {role: 'alert'},
            'Query error: ',
            card.result.error,
          )
        : items.length === 0
          ? m('p.pf-pytorch-workload__message', 'No metrics returned.')
          : m(
              'dl.pf-pytorch-workload__metrics',
              items.map((item) => renderCustomMetricBox(item)),
            ),
    );
  }

  private renderBarsCard(
    trace: Trace,
    card: CustomCardState,
    onRemoveCard?: () => void,
  ): m.Children {
    const res = card.result;
    const cols = res?.columns ?? [];
    const allRows = res?.rows ?? [];
    const colSpecByName = resolveColumnSpecs(cols, card.columns);

    const labelCol =
      cols.find((c) => c === 'label' || c === 'name' || c === 'rank') ??
      cols[0];
    const valueCol =
      cols.find(
        (c) =>
          c !== labelCol &&
          (c === 'value' ||
            c === 'dur' ||
            c === 'duration' ||
            c === 'total' ||
            isColumnNumeric(allRows, c)),
      ) ?? cols[1];
    const valSpec = valueCol ? colSpecByName.get(valueCol) : undefined;
    const baseCol =
      valSpec?.baselineColumn ??
      cols.find((c) => c === 'baseline_value' || c === 'baseline');
    const baselineRow =
      card.baselineRowIndex !== undefined &&
      card.baselineRowIndex >= 0 &&
      card.baselineRowIndex < allRows.length
        ? allRows[card.baselineRowIndex]
        : undefined;

    let maxVal = 0;
    for (const r of allRows) {
      const v = valueCol ? r[valueCol] : undefined;
      if (typeof v === 'number' && v > maxVal) maxVal = v;
      const b = baseCol ? r[baseCol] : undefined;
      if (typeof b === 'number' && b > maxVal) maxVal = b;
    }

    const defaultLimit = Math.max(1, card.defaultLimit || DEFAULT_ROW_LIMIT);
    const visibleRows = this.state.showAll
      ? allRows
      : allRows.slice(0, defaultLimit);

    return m(
      Card,
      {
        className: 'pf-pytorch-workload pf-pytorch-custom-card',
        'data-card-id': card.id,
      },
      this.renderCardHeader(
        trace,
        card,
        false,
        false,
        () => undefined,
        onRemoveCard,
      ),
      card.description &&
        m('p.pf-pytorch-workload__message', card.description),
      this.state.showSql &&
        card.sql &&
        m('pre.pf-pytorch-custom-card__sql', m('code', card.sql)),
      res?.error
        ? m(
            'p.pf-pytorch-workload__message.pf-pytorch-custom-card__error',
            {role: 'alert'},
            'Query error: ',
            res.error,
          )
        : !labelCol || !valueCol || allRows.length === 0
          ? m('p.pf-pytorch-workload__message', 'Query returned 0 rows.')
          : [
              m(
                'section.pf-pytorch-workload__intervals',
                visibleRows.map((row, idx) => {
                  const label = String(row[labelCol] ?? `#${idx + 1}`);
                  const rawVal = row[valueCol];
                  const numVal = typeof rawVal === 'number' ? rawVal : 0;
                  const rawBase = baseCol
                    ? row[baseCol]
                    : baselineRow && baselineRow !== row
                      ? baselineRow[valueCol]
                      : undefined;
                  const numBase =
                    typeof rawBase === 'number' ? rawBase : undefined;
                  const pct =
                    maxVal > 0
                      ? Math.max(0, Math.min(100, (numVal / maxVal) * 100))
                      : 0;
                  const basePct =
                    baseCol && numBase !== undefined && maxVal > 0
                      ? Math.max(0, Math.min(100, (numBase / maxVal) * 100))
                      : undefined;
                  const formatted = formatCustomCellValue(
                    rawVal,
                    valSpec?.format,
                  );
                  const delta =
                    numBase !== undefined
                      ? computeCustomDelta(
                          numVal,
                          numBase,
                          valSpec?.format,
                          valSpec?.polarity,
                        )
                      : undefined;
                  const sliceRef = resolveRowSliceSelection(row, cols);
                  const hasTsDur =
                    typeof row['ts'] === 'number' &&
                    typeof row['dur'] === 'number';
                  return m(
                    '.pf-pytorch-workload__interval.pf-pytorch-custom-bar-row',
                    {key: idx},
                    sliceRef || hasTsDur
                      ? m(Button, {
                          label,
                          className: 'pf-pytorch-workload__step',
                          onclick: () => {
                            if (sliceRef) {
                              void trace.selection.selectSqlEvent(
                                sliceRef.table,
                                sliceRef.id,
                                {
                                  scrollToSelection: true,
                                  switchToCurrentSelectionTab: true,
                                },
                              );
                            } else if (hasTsDur) {
                              const start = Time.fromRaw(
                                BigInt(Math.round(row['ts'] as number)),
                              );
                              const end = Time.fromRaw(
                                BigInt(
                                  Math.round(
                                    (row['ts'] as number) +
                                      (row['dur'] as number),
                                  ),
                                ),
                              );
                              trace.timeline.panSpanIntoView(start, end, {
                                align: 'zoom',
                                margin: 0.1,
                              });
                              navigate(trace, '/viewer');
                            }
                          },
                        })
                      : m('span.pf-pytorch-custom-bar-row__label', label),
                    m(
                      '.pf-pytorch-custom-bar-row__tracks',
                      m(
                        '.pf-pytorch-workload__bar-track',
                        {'aria-hidden': 'true'},
                        m('.pf-pytorch-workload__bar', {
                          style: {width: `${pct.toFixed(1)}%`},
                        }),
                      ),
                      basePct !== undefined &&
                        m(
                          '.pf-pytorch-workload__bar-track.pf-pytorch-workload__bar-track--baseline',
                          {'aria-hidden': 'true'},
                          m(
                            '.pf-pytorch-workload__bar.pf-pytorch-workload__bar--baseline',
                            {
                              style: {width: `${basePct.toFixed(1)}%`},
                            },
                          ),
                        ),
                    ),
                    m(
                      'span.pf-pytorch-workload__duration',
                      formatted,
                      renderMetricDelta(delta, undefined, true),
                    ),
                  );
                }),
              ),
              allRows.length > defaultLimit &&
                m(
                  '.pf-pytorch-custom-card__footer',
                  m(
                    'span.pf-pytorch-custom-card__summary',
                    `Showing ${visibleRows.length.toLocaleString()} of ${allRows.length.toLocaleString()} rows`,
                  ),
                  m(
                    '.pf-pytorch-function__more',
                    m(Button, {
                      label: this.state.showAll
                        ? `Show top ${defaultLimit} rows`
                        : `Show all ${allRows.length.toLocaleString()} rows`,
                      onclick: () => {
                        this.state.showAll = !this.state.showAll;
                      },
                    }),
                  ),
                ),
            ],
    );
  }

  view({attrs: {trace, card, onRemoveCard}}: m.CVnode<CustomSqlCardAttrs>) {
    // A card from a UI state file. Its query can be someone else's.
    if (isWaiting(card)) {
      return m(
        Card,
        {'className': CARD_CLASS, 'data-card-id': card.id},
        this.renderCardHeader(trace, card, false, false, () => undefined, onRemoveCard),
        // Always, whatever the file says about showing it.
        m('pre.pf-pytorch-custom-card__sql', m('code', card.sql)),
      );
    }
    if (card.kind === 'metrics') {
      return this.renderMetricsCard(trace, card, onRemoveCard);
    }
    if (card.kind === 'bars') {
      return this.renderBarsCard(trace, card, onRemoveCard);
    }

    const result = card.result;
    const columns = result?.columns ?? [];
    const allRows = result?.rows ?? [];
    const colSpecByName = resolveColumnSpecs(columns, card.columns);

    const numericByCol = new Map<string, boolean>();
    const sumByCol = new Map<string, number>();
    const maxByCol = new Map<string, number>();
    for (const col of columns) {
      const spec = colSpecByName.get(col);
      const isNum =
        spec?.format !== undefined && spec.format !== 'string' && spec.format !== 'auto'
          ? true
          : spec?.format === 'string'
            ? false
            : isColumnNumeric(allRows, col);
      numericByCol.set(col, isNum);
      if (isNum) {
        let sum = 0;
        let max = 0;
        for (const r of allRows) {
          const v = r[col];
          if (typeof v === 'number' && Number.isFinite(v)) {
            sum += Math.max(0, v);
            if (v > max) max = v;
          }
        }
        sumByCol.set(col, sum);
        maxByCol.set(col, max);
      }
    }

    const baselineRow =
      allRows[this.state.baselineRow.get() ?? card.baselineRowIndex ?? -1];

    const activeFilterEntries = Array.from(this.state.filters.entries()).filter(
      ([col, val]) => columns.includes(col) && val.trim() !== '',
    );
    const hasActiveFilters = activeFilterEntries.length > 0;

    const filteredRows = hasActiveFilters
      ? allRows.filter((row) =>
          activeFilterEntries.every(([col, expr]) => {
            const raw = row[col];
            const fmt = formatCustomCellValue(
              raw,
              colSpecByName.get(col)?.format,
            );
            return matchesColumnFilter(raw, fmt, expr);
          }),
        )
      : allRows;

    const sortedRows =
      columns.includes(this.state.sortColumn)
        ? [...filteredRows].sort((a, b) => {
            const col = this.state.sortColumn;
            const dir = this.state.sortDirection === 'asc' ? 1 : -1;
            const va = a[col];
            const vb = b[col];
            if (va === vb) return 0;
            if (va === null || va === undefined) return 1;
            if (vb === null || vb === undefined) return -1;
            if (typeof va === 'number' && typeof vb === 'number') {
              return (va < vb ? -1 : 1) * dir;
            }
            return (
              String(va).localeCompare(String(vb), undefined, {numeric: true}) *
              dir
            );
          })
        : filteredRows;

    const defaultLimit = Math.max(1, card.defaultLimit || DEFAULT_ROW_LIMIT);
    const visibleRows = this.state.showAll
      ? sortedRows
      : sortedRows.slice(0, defaultLimit);
    const canSetBaselineRow = allRows.length > 1;

    return m(
      Card,
      {
        className: 'pf-pytorch-workload pf-pytorch-custom-card',
        'data-card-id': card.id,
      },
      this.renderCardHeader(
        trace,
        card,
        hasActiveFilters,
        baselineRow !== undefined,
        () => {
          this.state.baselineRow.set(-1);
        },
        onRemoveCard,
      ),
      card.description &&
        m('p.pf-pytorch-workload__message', card.description),
      this.state.showSql &&
        card.sql &&
        m('pre.pf-pytorch-custom-card__sql', m('code', card.sql)),
      result?.error
        ? m(
            'p.pf-pytorch-workload__message.pf-pytorch-custom-card__error',
            {role: 'alert'},
            'Query error: ',
            result.error,
          )
        : columns.length === 0
          ? m(
              'p.pf-pytorch-workload__message',
              card.loading
                ? 'Running query…'
                : 'Query returned no columns.',
            )
          : [
              m(
                '.pf-pytorch-workload-table-wrap.pf-pytorch-custom-table-wrap',
                m(
                  'table.pf-pytorch-session-table.pf-pytorch-session-table--custom',
                  m(
                    'thead',
                    m(
                      'tr',
                      columns.map((col) => {
                        const spec = colSpecByName.get(col);
                        const label = spec?.label ?? col;
                        const isNum = numericByCol.get(col) ?? false;
                        const isSorted = this.state.sortColumn === col;
                        return m(
                          'th.pf-pytorch-sortable',
                          {
                            key: col,
                            'data-label': label,
                            'data-align': isNum ? 'right' : 'left',
                            className: isSorted
                              ? 'pf-pytorch-sortable--active'
                              : undefined,
                            'aria-sort': isSorted
                              ? this.state.sortDirection === 'desc'
                                ? 'descending'
                                : 'ascending'
                              : 'none',
                            tabindex: 0,
                            role: 'button',
                            onclick: () => this.toggleSort(col, isNum),
                            onkeydown: (e: KeyboardEvent) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                this.toggleSort(col, isNum);
                              }
                            },
                          },
                          m('span.pf-pytorch-sortable__label', label),
                        );
                      }),
                      canSetBaselineRow && m('th', {'data-label': ''}),
                    ),
                    m(
                      'tr.pf-pytorch-custom-table__filters',
                      columns.map((col) => {
                        const spec = colSpecByName.get(col);
                        const label = spec?.label ?? col;
                        const isNum = numericByCol.get(col) ?? false;
                        const currentFilter = this.state.filters.get(col) ?? '';
                        return m(
                          'th.pf-pytorch-custom-table__filter-cell',
                          {key: col},
                          m('input.pf-pytorch-custom-table__filter-input', {
                            type: 'text',
                            value: currentFilter,
                            placeholder: 'Filter…',
                            title: isNum
                              ? 'Filter by text or comparison (e.g. >100, <=50, =0)'
                              : 'Filter by text',
                            'aria-label': `Filter ${label}`,
                            oninput: (e: Event) => {
                              const next = (e.target as HTMLInputElement).value;
                              this.state.setFilter(col, next);
                            },
                          }),
                        );
                      }),
                      canSetBaselineRow &&
                        m('th.pf-pytorch-custom-table__filter-cell'),
                    ),
                  ),
                  m(
                    'tbody',
                    visibleRows.length === 0
                      ? m(
                          'tr.pf-pytorch-custom-table__empty',
                          m(
                            'td',
                            {
                              colspan:
                                columns.length + (canSetBaselineRow ? 1 : 0),
                            },
                            hasActiveFilters
                              ? 'No rows match the active column filters.'
                              : 'Query returned 0 rows.',
                          ),
                        )
                      : visibleRows.map((row, rowIdx) => {
                          const sliceRef = resolveRowSliceSelection(
                            row,
                            columns,
                          );
                          const isBaseline = baselineRow === row;
                          return m(
                            'tr.pf-pytorch-session-row',
                            {
                              key: rowIdx,
                              className: isBaseline
                                ? 'pf-pytorch-session-row--baseline'
                                : undefined,
                              'data-row-action': sliceRef ? 'select' : undefined,
                              onclick: sliceRef
                                ? () => {
                                    void trace.selection.selectSqlEvent(
                                      sliceRef.table,
                                      sliceRef.id,
                                      {
                                        scrollToSelection: true,
                                        switchToCurrentSelectionTab: true,
                                      },
                                    );
                                  }
                                : undefined,
                              title: sliceRef
                                ? `Select ${sliceRef.table} #${sliceRef.id} on timeline`
                                : undefined,
                            },
                            columns.map((col, colIdx) => {
                              const spec = colSpecByName.get(col);
                              const label = spec?.label ?? col;
                              const isNum = numericByCol.get(col) ?? false;
                              const rawVal = row[col];
                              const rawBase = spec?.baselineColumn
                                ? row[spec.baselineColumn]
                                : baselineRow && !isBaseline
                                  ? baselineRow[col]
                                  : undefined;
                              const formatted = formatCustomCellValue(
                                rawVal,
                                spec?.format,
                              );
                              const cellContent = renderCustomCellWithVisuals({
                                rawVal,
                                rawBase,
                                spec,
                                colSum: sumByCol.get(col) ?? 0,
                                colMax: maxByCol.get(col) ?? 0,
                              });
                              return m(
                                'td',
                                {
                                  key: col,
                                  'data-label': label,
                                  'data-align': isNum ? 'right' : 'left',
                                  title:
                                    !isNum && formatted.length > 40
                                      ? formatted
                                      : undefined,
                                },
                                colIdx === 0 && sliceRef
                                  ? m(
                                      '.pf-pytorch-custom-table__primary-cell',
                                      m('span', cellContent),
                                      m(Icon, {
                                        icon: 'open_in_new',
                                        className:
                                          'pf-pytorch-custom-table__slice-icon',
                                      }),
                                    )
                                  : cellContent,
                              );
                            }),
                            canSetBaselineRow &&
                              m(
                                'td',
                                {'data-label': '', 'data-align': 'right'},
                                m(Button, {
                                  icon: 'compare_arrows',
                                  compact: true,
                                  active: isBaseline,
                                  variant: ButtonVariant.Minimal,
                                  title: isBaseline
                                    ? 'Clear baseline row'
                                    : 'Compare other rows against this row',
                                  'aria-label': isBaseline
                                    ? 'Clear baseline row'
                                    : 'Set row as baseline',
                                  onclick: (e: MouseEvent) => {
                                    e.stopPropagation();
                                    if (isBaseline) {
                                      this.state.baselineRow.set(-1);
                                    } else {
                                      this.state.baselineRow.set(allRows.indexOf(row));
                                    }
                                  },
                                }),
                              ),
                          );
                        }),
                  ),
                ),
              ),
              m(
                '.pf-pytorch-custom-card__footer',
                m(
                  'span.pf-pytorch-custom-card__summary',
                  hasActiveFilters
                    ? `Showing ${visibleRows.length.toLocaleString()} of ${sortedRows.length.toLocaleString()} matching rows (${allRows.length.toLocaleString()}${result?.truncated ? '+' : ''} total)`
                    : `Showing ${visibleRows.length.toLocaleString()} of ${allRows.length.toLocaleString()}${result?.truncated ? '+' : ''} ${allRows.length === 1 ? 'row' : 'rows'}`,
                ),
                sortedRows.length > defaultLimit &&
                  m(
                    '.pf-pytorch-function__more',
                    m(Button, {
                      label: this.state.showAll
                        ? `Show top ${defaultLimit} rows`
                        : `Show all ${sortedRows.length.toLocaleString()} ${hasActiveFilters ? 'matching rows' : 'rows'}`,
                      onclick: () => {
                        this.state.showAll = !this.state.showAll;
                      },
                    }),
                  ),
              ),
            ],
    );
  }
}

export interface CustomTabViewAttrs {
  readonly trace: Trace;
  readonly tab: CustomTabState;
  readonly onTabEmpty?: () => void;
}

export class CustomTabView implements m.ClassComponent<CustomTabViewAttrs> {
  view({attrs: {trace, tab, onTabEmpty}}: m.CVnode<CustomTabViewAttrs>) {
    const store = getCustomTabStore(trace);
    return [
      renderWaiting(trace.engine, tab),
      tab.cards.map((card) =>
        m(CustomSqlCard, {
          key: card.id,
          trace,
          tab,
          card,
          state: store.cardState(tab.id, card.id),
          onRemoveCard: () => {
            store.removeCard(tab.id, card.id);
            if (tab.cards.length === 0) {
              onTabEmpty?.();
            }
          },
        }),
      ),
    ];
  }
}

/** Whether the card's query hasn't run, because it came with a UI state. */
function isWaiting(card: CustomCardState): boolean {
  return Boolean(card.sql) && card.result === undefined && !card.loading;
}

function renderWaiting(
  engine: Parameters<typeof executeCustomCardQuery>[0],
  tab: CustomTabState,
): m.Children {
  const waiting = tab.cards.filter(isWaiting);
  if (waiting.length === 0) return undefined;
  const run = async () => {
    for (const card of waiting) card.loading = true;
    for (const card of waiting) {
      card.result = await executeCustomCardQuery(engine, card.sql!);
      card.loading = false;
      m.redraw();
    }
  };
  return m(
    Card,
    {className: CARD_CLASS},
    m(
      'p',
      'The queries of this tab came with a saved UI state. If someone else saved it, check them before you run them.',
    ),
    m(Button, {
      label: waiting.length === 1 ? 'Run query' : 'Run queries',
      icon: 'play_arrow',
      variant: ButtonVariant.Filled,
      onclick: () => void run(),
    }),
  );
}

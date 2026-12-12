// SPDX-License-Identifier: Apache-2.0

// Rendering for custom Overview tabs (see custom_tabs.ts): SQL-backed table,
// metrics-scorecard, and comparison-bar cards created through the
// Intelletto assistant.

import m from 'mithril';
import {Time} from '../../base/time';
import type {Trace} from '../../public/trace';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {navigate} from './navigation';
import {
  computeCustomDelta,
  executeCustomCardQuery,
  formatCustomCellValue,
  getCustomTabStore,
  isColumnNumeric,
  normalizeColumnFormat,
  normalizePolarity,
  matchesColumnFilter,
  resolveColumnSpecs,
  resolveRowSliceSelection,
  type CustomCardState,
  type CustomColumnSpec,
  type CustomTabState,
  type MetricDelta,
  type MetricDeltaTone,
} from './custom_tabs';

const DEFAULT_ROW_LIMIT = 10;

function renderMetricDelta(
  delta: MetricDelta | string | undefined,
  toneOverride?: MetricDeltaTone,
  leadingSpace = false,
): m.Children {
  if (delta === undefined) return null;
  const text = typeof delta === 'string' ? delta : delta.text;
  if (text === '') return null;
  const tone = toneOverride ?? (typeof delta === 'string' ? 'neutral' : delta.tone);
  const className =
    tone === 'better'
      ? 'ap-metric-diff__delta--better'
      : tone === 'worse'
        ? 'ap-metric-diff__delta--worse'
        : undefined;
  return m('span.ap-metric-diff__delta', {className}, leadingSpace ? ' ' + text : text);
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
  return m('div.ap-metric-box',
    m('dt', item.label),
    m('dd',
      m('.ap-metric-box__headline',
        m('span.ap-metric-box__value', item.valueText),
        renderMetricDelta(item.delta)),
      (item.subtitle !== undefined || clamped !== undefined || clampedBase !== undefined) &&
        m('.ap-cellbar.ap-cellbar--stacked.ap-metric-box__bar',
          item.subtitle && m('span.ap-metric-box__sub', item.subtitle),
          clamped !== undefined &&
            m('.ap-cellbar__track', m('.ap-cellbar__fill', {style: {width: `${clamped.toFixed(1)}%`}})),
          clampedBase !== undefined &&
            m('.ap-cellbar__track',
              m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {style: {width: `${clampedBase.toFixed(1)}%`}})),
        ),
    ));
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
        typeof item.value === 'number' ? formatCustomCellValue(item.value, item.format) : item.value;
      const delta =
        numVal !== undefined && item.baselineValue !== undefined
          ? computeCustomDelta(numVal, item.baselineValue, item.format, item.polarity)
          : undefined;
      return {label: item.label, valueText, subtitle: item.subtitle, pct: item.pct, baselinePct: item.baselinePct, delta};
    });
  }
  const res = card.result;
  if (!res || res.rows.length === 0 || res.columns.length === 0) return [];
  const cols = res.columns;
  const colSpecByName = resolveColumnSpecs(cols, card.columns);
  if (cols.includes('label') && cols.includes('value')) {
    return res.rows.map((row) => {
      const label = String(row['label'] ?? '');
      const rawVal = row['value'];
      const fmt =
        typeof row['format'] === 'string'
          ? normalizeColumnFormat(row['format'])
          : colSpecByName.get('value')?.format;
      const pol =
        typeof row['polarity'] === 'string'
          ? normalizePolarity(row['polarity'])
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
      const baselinePct = typeof row['baseline_pct'] === 'number' ? row['baseline_pct'] : undefined;
      const subtitle = typeof row['subtitle'] === 'string' ? row['subtitle'] : undefined;
      return {label, valueText, subtitle, pct, baselinePct, delta};
    });
  }
  const curRow = res.rows[0];
  if (!curRow) return [];
  const baseRow = res.rows.length > 1 ? res.rows[1] : undefined;
  return cols.map((col) => {
    const spec = colSpecByName.get(col);
    const label = spec?.label ?? col;
    const rawVal = curRow[col];
    const baseCol = spec?.baselineColumn;
    const rawBase =
      baseCol !== undefined ? curRow[baseCol] : baseRow !== undefined ? baseRow[col] : undefined;
    const valueText = formatCustomCellValue(rawVal, spec?.format);
    const delta =
      typeof rawVal === 'number' && typeof rawBase === 'number'
        ? computeCustomDelta(rawVal, rawBase, spec?.format, spec?.polarity)
        : undefined;
    const pct = spec?.format === 'percent' && typeof rawVal === 'number' ? rawVal : undefined;
    const baselinePct = spec?.format === 'percent' && typeof rawBase === 'number' ? rawBase : undefined;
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
  const numBase = typeof rawBase === 'number' && rawBase !== rawVal ? rawBase : undefined;
  const delta =
    numVal !== undefined && numBase !== undefined
      ? computeCustomDelta(numVal, numBase, format, spec?.polarity)
      : undefined;
  if ((format === 'share_bar' || format === 'bar') && numVal !== undefined) {
    const denom = format === 'share_bar' ? colSum : colMax;
    const pct = denom > 0 ? Math.max(0, Math.min(100, (numVal / denom) * 100)) : 0;
    const basePct =
      numBase !== undefined && denom > 0 ? Math.max(0, Math.min(100, (numBase / denom) * 100)) : undefined;
    const headline = format === 'share_bar' ? `${pct.toFixed(1)}%` : formatted;
    return m('.ap-cellbar.ap-cellbar--stacked',
      m('span.ap-cellbar__pct', headline, renderMetricDelta(delta, undefined, true)),
      m('.ap-cellbar__track', m('.ap-cellbar__fill', {style: {width: `${pct.toFixed(1)}%`}})),
      basePct !== undefined &&
        m('.ap-cellbar__track',
          m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {style: {width: `${basePct.toFixed(1)}%`}})),
    );
  }
  if (delta !== undefined) return m('span.ap-metric-diff', formatted, renderMetricDelta(delta, undefined, true));
  return formatted;
}

export interface CustomSqlCardAttrs {
  readonly trace: Trace;
  readonly tab: CustomTabState;
  readonly card: CustomCardState;
  readonly onRemoveCard?: () => void;
}

export class CustomSqlCard implements m.ClassComponent<CustomSqlCardAttrs> {
  private readonly filters = new Map<string, string>();
  private sortColumn?: string;
  private sortDirection: 'asc' | 'desc' = 'desc';
  private showAll = false;
  private showSql = false;
  private localBaselineRow?: Record<string, SqlValue | number>;

  private toggleSort(column: string, isNumeric: boolean) {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection = isNumeric ? 'desc' : 'asc';
    }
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
    return m('.ap-card-header',
      m('h2', card.title),
      m('.ap-custom-card__actions',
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
            onclick: () => {this.filters.clear();},
          }),
        card.sql && [
          m(Button, {
            label: this.showSql ? 'Hide SQL' : 'SQL',
            icon: 'code',
            compact: true,
            active: this.showSql,
            variant: ButtonVariant.Outlined,
            onclick: () => {this.showSql = !this.showSql;},
          }),
          m(Button, {
            label: 'Refresh',
            icon: 'refresh',
            compact: true,
            loading: card.loading,
            variant: ButtonVariant.Outlined,
            onclick: () => {void this.refreshCard(trace, card);},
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
    return m(Card, {className: 'ap-card ap-custom-card', 'data-card-id': card.id},
      this.renderCardHeader(trace, card, false, false, () => undefined, onRemoveCard),
      card.description && m('p.ap-muted', card.description),
      this.showSql && card.sql && m('pre.ap-custom-card__sql', m('code', card.sql)),
      card.result?.error
        ? m('p.ap-muted.ap-custom-card__error', {role: 'alert'}, 'Query error: ', card.result.error)
        : items.length === 0
          ? m('p.ap-muted', 'No metrics returned.')
          : m('dl.ap-metrics', items.map((item) => renderCustomMetricBox(item))),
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
    const labelCol = cols.find((c) => c === 'label' || c === 'name' || c === 'rank') ?? cols[0];
    const valueCol =
      cols.find(
        (c) =>
          c !== labelCol &&
          (c === 'value' || c === 'dur' || c === 'duration' || c === 'total' || isColumnNumeric(allRows, c)),
      ) ?? cols[1];
    const valSpec = valueCol ? colSpecByName.get(valueCol) : undefined;
    const baseCol = valSpec?.baselineColumn ?? cols.find((c) => c === 'baseline_value' || c === 'baseline');
    const baselineRow =
      card.baselineRowIndex !== undefined && card.baselineRowIndex >= 0 && card.baselineRowIndex < allRows.length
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
    const visibleRows = this.showAll ? allRows : allRows.slice(0, defaultLimit);
    return m(Card, {className: 'ap-card ap-custom-card', 'data-card-id': card.id},
      this.renderCardHeader(trace, card, false, false, () => undefined, onRemoveCard),
      card.description && m('p.ap-muted', card.description),
      this.showSql && card.sql && m('pre.ap-custom-card__sql', m('code', card.sql)),
      res?.error
        ? m('p.ap-muted.ap-custom-card__error', {role: 'alert'}, 'Query error: ', res.error)
        : !labelCol || !valueCol || allRows.length === 0
          ? m('p.ap-muted', 'Query returned 0 rows.')
          : [
              m('.ap-custom-bars',
                visibleRows.map((row, idx) => {
                  const label = String(row[labelCol] ?? `#${idx + 1}`);
                  const rawVal = row[valueCol];
                  const numVal = typeof rawVal === 'number' ? rawVal : 0;
                  const rawBase = baseCol
                    ? row[baseCol]
                    : baselineRow && baselineRow !== row
                      ? baselineRow[valueCol]
                      : undefined;
                  const numBase = typeof rawBase === 'number' ? rawBase : undefined;
                  const pct = maxVal > 0 ? Math.max(0, Math.min(100, (numVal / maxVal) * 100)) : 0;
                  const basePct = baseCol && numBase !== undefined && maxVal > 0
                    ? Math.max(0, Math.min(100, (numBase / maxVal) * 100))
                    : undefined;
                  const formatted = formatCustomCellValue(rawVal, valSpec?.format);
                  const delta = numBase !== undefined
                    ? computeCustomDelta(numVal, numBase, valSpec?.format, valSpec?.polarity)
                    : undefined;
                  const sliceRef = resolveRowSliceSelection(row, cols);
                  const hasTsDur = typeof row['ts'] === 'number' && typeof row['dur'] === 'number';
                  return m('.ap-custom-bar-row', {key: idx},
                    sliceRef || hasTsDur
                      ? m(Button, {
                          label,
                          className: 'ap-custom-bar-row__label',
                          onclick: () => {
                            if (sliceRef) {
                              void trace.selection.selectSqlEvent(sliceRef.table, sliceRef.id, {
                                scrollToSelection: true,
                                switchToCurrentSelectionTab: true,
                              });
                            } else if (hasTsDur) {
                              const start = Time.fromRaw(BigInt(Math.round(row['ts'] as number)));
                              const end = Time.fromRaw(BigInt(Math.round((row['ts'] as number) + (row['dur'] as number))));
                              trace.timeline.panSpanIntoView(start, end, {align: 'zoom', margin: 0.1});
                              navigate(trace, '/viewer');
                            }
                          },
                        })
                      : m('span.ap-custom-bar-row__label', label),
                    m('.ap-custom-bar-row__tracks',
                      m('.ap-cellbar__track', {'aria-hidden': 'true'},
                        m('.ap-cellbar__fill', {style: {width: `${pct.toFixed(1)}%`}})),
                      basePct !== undefined &&
                        m('.ap-cellbar__track.ap-cellbar__track--baseline', {'aria-hidden': 'true'},
                          m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {style: {width: `${basePct.toFixed(1)}%`}})),
                    ),
                    m('span.ap-custom-bar-row__value', formatted, renderMetricDelta(delta, undefined, true)),
                  );
                }),
              ),
              allRows.length > defaultLimit &&
                m('.ap-custom-card__footer',
                  m('span.ap-custom-card__summary',
                    `Showing ${visibleRows.length.toLocaleString()} of ${allRows.length.toLocaleString()} rows`),
                  m(Button, {
                    label: this.showAll ? `Show top ${defaultLimit} rows` : `Show all ${allRows.length.toLocaleString()} rows`,
                    onclick: () => {this.showAll = !this.showAll;},
                  }),
                ),
            ],
    );
  }

  view({attrs: {trace, card, onRemoveCard}}: m.CVnode<CustomSqlCardAttrs>) {
    if (card.kind === 'metrics') return this.renderMetricsCard(trace, card, onRemoveCard);
    if (card.kind === 'bars') return this.renderBarsCard(trace, card, onRemoveCard);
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
      this.localBaselineRow ??
      (card.baselineRowIndex !== undefined && card.baselineRowIndex >= 0 && card.baselineRowIndex < allRows.length
        ? allRows[card.baselineRowIndex]
        : undefined);
    const activeFilterEntries = Array.from(this.filters.entries()).filter(
      ([col, val]) => columns.includes(col) && val.trim() !== '',
    );
    const hasActiveFilters = activeFilterEntries.length > 0;
    const filteredRows = hasActiveFilters
      ? allRows.filter((row) =>
          activeFilterEntries.every(([col, expr]) => {
            const raw = row[col];
            const fmt = formatCustomCellValue(raw, colSpecByName.get(col)?.format);
            return matchesColumnFilter(raw, fmt, expr);
          }),
        )
      : allRows;
    const sortedRows =
      this.sortColumn !== undefined && columns.includes(this.sortColumn)
        ? [...filteredRows].sort((a, b) => {
            const col = this.sortColumn!;
            const dir = this.sortDirection === 'asc' ? 1 : -1;
            const va = a[col];
            const vb = b[col];
            if (va === vb) return 0;
            if (va === null || va === undefined) return 1;
            if (vb === null || vb === undefined) return -1;
            if (typeof va === 'number' && typeof vb === 'number') return (va < vb ? -1 : 1) * dir;
            return String(va).localeCompare(String(vb), undefined, {numeric: true}) * dir;
          })
        : filteredRows;
    const defaultLimit = Math.max(1, card.defaultLimit || DEFAULT_ROW_LIMIT);
    const visibleRows = this.showAll ? sortedRows : sortedRows.slice(0, defaultLimit);
    const canSetBaselineRow = allRows.length > 1;
    return m(Card, {className: 'ap-card ap-custom-card', 'data-card-id': card.id},
      this.renderCardHeader(
        trace,
        card,
        hasActiveFilters,
        baselineRow !== undefined,
        () => {this.localBaselineRow = undefined; card.baselineRowIndex = undefined;},
        onRemoveCard,
      ),
      card.description && m('p.ap-muted', card.description),
      this.showSql && card.sql && m('pre.ap-custom-card__sql', m('code', card.sql)),
      result?.error
        ? m('p.ap-muted.ap-custom-card__error', {role: 'alert'}, 'Query error: ', result.error)
        : columns.length === 0
          ? m('p.ap-muted', card.loading ? 'Running query…' : 'Query returned no columns.')
          : [
              m('.ap-table-scroll.ap-custom-table-wrap',
                m('table.ap-custom-table',
                  m('thead',
                    m('tr', columns.map((col) => {
                      const spec = colSpecByName.get(col);
                      const label = spec?.label ?? col;
                      const isNum = numericByCol.get(col) ?? false;
                      const isSorted = this.sortColumn === col;
                      return m('th.ap-sortable', {
                        key: col,
                        'data-label': label,
                        'data-align': isNum ? 'right' : 'left',
                        className: isSorted ? 'ap-sortable--active' : undefined,
                        'aria-sort': isSorted ? (this.sortDirection === 'desc' ? 'descending' : 'ascending') : 'none',
                        tabindex: 0,
                        role: 'button',
                        onclick: () => this.toggleSort(col, isNum),
                        onkeydown: (e: KeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); this.toggleSort(col, isNum);}
                        },
                      }, m('span.ap-sortable__label', label));
                    }),
                    canSetBaselineRow && m('th', {'data-label': ''})),
                    m('tr.ap-custom-table__filters', columns.map((col) => {
                      const spec = colSpecByName.get(col);
                      const label = spec?.label ?? col;
                      const isNum = numericByCol.get(col) ?? false;
                      const currentFilter = this.filters.get(col) ?? '';
                      return m('th.ap-custom-table__filter-cell', {key: col},
                        m('input.ap-custom-table__filter-input', {
                          type: 'text',
                          value: currentFilter,
                          placeholder: 'Filter…',
                          title: isNum ? 'Filter by text or comparison (e.g. >100, <=50, =0)' : 'Filter by text',
                          'aria-label': `Filter ${label}`,
                          oninput: (e: Event) => {
                            const next = (e.target as HTMLInputElement).value;
                            if (next === '') this.filters.delete(col); else this.filters.set(col, next);
                          },
                        }));
                    }),
                    canSetBaselineRow && m('th.ap-custom-table__filter-cell')),
                  ),
                  m('tbody',
                    visibleRows.length === 0
                      ? m('tr.ap-custom-table__empty',
                          m('td', {colspan: columns.length + (canSetBaselineRow ? 1 : 0)},
                            hasActiveFilters ? 'No rows match the active column filters.' : 'Query returned 0 rows.'))
                      : visibleRows.map((row, rowIdx) => {
                          const sliceRef = resolveRowSliceSelection(row, columns);
                          const isBaseline = baselineRow === row;
                          return m('tr.ap-custom-table__row', {
                            key: rowIdx,
                            className: isBaseline ? 'ap-custom-table__row--baseline' : undefined,
                            onclick: sliceRef
                              ? () => {
                                  void trace.selection.selectSqlEvent(sliceRef.table, sliceRef.id, {
                                    scrollToSelection: true,
                                    switchToCurrentSelectionTab: true,
                                  });
                                }
                              : undefined,
                            title: sliceRef ? `Select ${sliceRef.table} #${sliceRef.id} on timeline` : undefined,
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
                            const formatted = formatCustomCellValue(rawVal, spec?.format);
                            const cellContent = renderCustomCellWithVisuals({
                              rawVal, rawBase, spec, colSum: sumByCol.get(col) ?? 0, colMax: maxByCol.get(col) ?? 0,
                            });
                            return m('td', {
                              key: col,
                              'data-label': label,
                              'data-align': isNum ? 'right' : 'left',
                              title: !isNum && formatted.length > 40 ? formatted : undefined,
                            },
                            colIdx === 0 && sliceRef
                              ? m('.ap-custom-table__primary-cell',
                                  m('span', cellContent),
                                  m(Icon, {icon: 'open_in_new', className: 'ap-custom-table__slice-icon'}))
                              : cellContent);
                          }),
                          canSetBaselineRow &&
                            m('td', {'data-label': '', 'data-align': 'right'},
                              m(Button, {
                                icon: 'compare_arrows',
                                compact: true,
                                active: isBaseline,
                                variant: ButtonVariant.Minimal,
                                title: isBaseline ? 'Clear baseline row' : 'Compare other rows against this row',
                                'aria-label': isBaseline ? 'Clear baseline row' : 'Set row as baseline',
                                onclick: (e: MouseEvent) => {
                                  e.stopPropagation();
                                  if (isBaseline) {this.localBaselineRow = undefined; card.baselineRowIndex = undefined;}
                                  else this.localBaselineRow = row;
                                },
                              })),
                          );
                        }),
                  ),
                ),
              ),
              m('.ap-custom-card__footer',
                m('span.ap-custom-card__summary',
                  hasActiveFilters
                    ? `Showing ${visibleRows.length.toLocaleString()} of ${sortedRows.length.toLocaleString()} matching rows (${allRows.length.toLocaleString()}${result?.truncated ? '+' : ''} total)`
                    : `Showing ${visibleRows.length.toLocaleString()} of ${allRows.length.toLocaleString()}${result?.truncated ? '+' : ''} ${allRows.length === 1 ? 'row' : 'rows'}`),
                sortedRows.length > defaultLimit &&
                  m(Button, {
                    label: this.showAll
                      ? `Show top ${defaultLimit} rows`
                      : `Show all ${sortedRows.length.toLocaleString()} ${hasActiveFilters ? 'matching rows' : 'rows'}`,
                    onclick: () => {this.showAll = !this.showAll;},
                  }),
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
    return tab.cards.map((card) =>
      m(CustomSqlCard, {
        key: card.id,
        trace,
        tab,
        card,
        onRemoveCard: () => {
          store.removeCard(tab.id, card.id);
          if (tab.cards.length === 0) onTabEmpty?.();
        },
      }),
    );
  }
}

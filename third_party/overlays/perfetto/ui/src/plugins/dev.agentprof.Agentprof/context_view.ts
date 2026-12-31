// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {eventLinkIcon, eventLinkTitle, type ViewHost} from '../../core/embedder/agentprof_view_host';
import {isFlag, isId, isOneOf, viewState} from '../../core/embedder/agentprof_view_state';
import type {SqlValue} from '../../trace_processor/query_result';
import {deltaInfo, type DeltaKind, type DeltaMode, type MetricPolarity} from './baseline';
import {modelDisplayName} from './model_display';
import {harnessIcons} from './profile_cells';
import {duration, formatCostUsd, numericOrUndefined} from './profile_format';
import {SelectMenu} from './select_menu';

type Row = Record<string, SqlValue>;
export interface ContextBaselineData {
  latest: Row[];
  snapshots: Row[];
  history: Row[];
  compactions: Row[];
  cache?: Row[];
}
interface Attrs {
  host: ViewHost;
  latest?: Row[];
  snapshots: Row[];
  changes: Row[];
  history: Row[];
  compactions: Row[];
  cache?: Row[];
  detailed?: boolean;
  baseline?: ContextBaselineData;
  deltaMode?: DeltaMode;
}
const CACHE_COLORS = {
  cached: '#18a389',
  fresh: '#3979e8',
  lostUnexplained: '#dc4c41',
  lostExpected: '#d89535',
  modelChange: '#9965cd',
} as const;
const CAUSE_LABELS: Record<string, string> = {
  unexplained: 'Unexplained',
  compaction: 'Compaction',
  idle_gap: 'Idle gap',
  model_change: 'Model change',
  no_cache_seen: 'No cache seen',
};
const causeLabel = (cause: SqlValue | undefined): string =>
  typeof cause === 'string' ? (CAUSE_LABELS[cause] ?? cause) : '';
const CATEGORIES: Record<string, [string, string]> = {
  system: ['System instructions', '#639bdb'], rules: ['Rules and memory', '#9274ce'],
  skills: ['Skills', '#cd77af'], tools: ['Tool definitions', '#3da9a1'],
  environment: ['Environment', '#9a9d60'], prompts: ['User prompts', '#d6a043'],
  assistant: ['Assistant history', '#748bcc'], results: ['Tool results', '#56a67d'],
  summaries: ['Compaction summaries', '#bf7959'], overhead: ['Harness overhead', '#8c879f'],
  messages: ['Conversation', '#76959d'], unattributed: ['Unattributed', '#979a9e'],
};
const n = (v: SqlValue | undefined): number => Number(v ?? 0);
const format = (v: SqlValue | undefined) => v === null || v === undefined ? 'Not recorded' : n(v).toLocaleString('en-US');
const categories = (row: Row): Record<string, number> => typeof row.categories === 'string' ? JSON.parse(row.categories) : {};
function eventLink(host: ViewHost, id: number, label: string, iconOnly = false): m.Children {
  return m(Button, {
    ...(iconOnly ? {icon: eventLinkIcon(host), 'aria-label': eventLinkTitle(host, label)}
      : {label, rightIcon: eventLinkIcon(host), shrink: true}),
    compact: true,
    className: 'ap-table-link', variant: ButtonVariant.Minimal, onclick: (e: MouseEvent) => {
      e.stopPropagation(); host.open({id});
    }});
}

function latestBreakdown(snapshots: Row[]): {sessions: number; breakdown: Record<string, number>; total: number} {
  const latest = new Map<number, Row>();
  for (const row of snapshots) {
    const id = n(row.capture_id), previous = latest.get(id);
    if (!previous || n(row.ts) >= n(previous.ts)) latest.set(id, row);
  }
  const breakdown: Record<string, number> = {};
  for (const row of latest.values()) for (const [key, amount] of Object.entries(categories(row))) {
    breakdown[key] = (breakdown[key] ?? 0) + amount;
  }
  const total = Object.values(breakdown).reduce((sum, amount) => sum + (amount > 0 ? amount : 0), 0);
  return {sessions: latest.size, breakdown, total};
}

function renderDeltaSpan(
  current: number | undefined,
  baseline: number | undefined,
  kind: DeltaKind,
  mode: DeltaMode,
  polarity: MetricPolarity,
  baselineTitle?: string,
): m.Children {
  if (current === undefined || baseline === undefined || mode === 'off') return undefined;
  const info = deltaInfo(current, baseline, kind, mode, polarity);
  if (info === undefined) return undefined;
  const toneClass = info.tone === 'better' ? 'ap-delta--better' :
    info.tone === 'worse' ? 'ap-delta--worse' : undefined;
  return m('span.ap-delta', {
    className: toneClass,
    title: baselineTitle,
    'aria-label': `difference versus baseline: ${info.text}`,
  }, `${info.text} vs base`);
}

function renderContextDelta(current: number, baseline: number | undefined, mode: DeltaMode): m.Children {
  return renderDeltaSpan(
    current, baseline, 'tokens', mode, 'lower_is_better',
    baseline !== undefined ? `Baseline value: ${format(baseline)} estimated tokens` : undefined,
  );
}

function parallelBars(
  current: number,
  baseline: number,
  scale: number,
  title: string,
  currentColor?: string,
): m.Children {
  if (!(scale > 0)) return undefined;
  const curPct = Math.min(100, Math.max(0, current / scale * 100));
  const basePct = Math.min(100, Math.max(0, baseline / scale * 100));
  return m('.ap-cellbar.ap-cellbar--stacked.ap-compare-bars', {
    title, role: 'img', 'aria-label': title,
  },
    m('.ap-cellbar__track', m('.ap-cellbar__fill', {
      style: {width: `${curPct.toFixed(1)}%`, ...(currentColor ? {background: currentColor} : {})},
    })),
    m('.ap-cellbar__track', m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {
      style: {width: `${basePct.toFixed(1)}%`},
    })));
}

interface CacheStats {
  responses: number;
  promptTokens: number;
  cachedTokens: number;
  lostTokens: number;
  measuredLostRows: number;
  unexplainedLost: number;
  expectedLost: number;
  modelChanges: number;
  noCacheSeen: number;
  cachedShare?: number;
  totalCostUsd: number;
  costRows: number;
}

function cacheStats(rows: Row[]): CacheStats {
  let promptTokens = 0, cachedTokens = 0, lostTokens = 0, measuredLostRows = 0;
  let unexplainedLost = 0, expectedLost = 0, modelChanges = 0, noCacheSeen = 0;
  let totalCostUsd = 0, costRows = 0;
  for (const r of rows) {
    promptTokens += Math.max(0, n(r.prompt_tokens));
    cachedTokens += Math.max(0, n(r.cache_read_tokens));
    if (r.lost_tokens !== null && r.lost_tokens !== undefined) {
      const lost = Math.max(0, n(r.lost_tokens));
      lostTokens += lost;
      measuredLostRows++;
      if (lost > 0) {
        if (r.cache_loss_cause === 'unexplained') unexplainedLost += lost;
        else expectedLost += lost;
      }
    }
    if (r.cache_loss_cause === 'model_change') modelChanges++;
    if (r.cache_loss_cause === 'no_cache_seen') noCacheSeen++;
    const cost = numericOrUndefined(r.cost_usd);
    if (cost !== undefined) {
      totalCostUsd += cost;
      costRows++;
    }
  }
  return {
    responses: rows.length, promptTokens, cachedTokens, lostTokens, measuredLostRows,
    unexplainedLost, expectedLost, modelChanges, noCacheSeen,
    cachedShare: promptTokens > 0 ? cachedTokens / promptTokens : undefined,
    totalCostUsd, costRows,
  };
}

function cacheParts(row: Row): {prompt: number; cached: number; lost: number; fresh: number; write: number; cause?: string} {
  const prompt = Math.max(0, n(row.prompt_tokens));
  const cached = Math.max(0, n(row.cache_read_tokens));
  const lost = row.lost_tokens !== null && row.lost_tokens !== undefined ? Math.max(0, n(row.lost_tokens)) : 0;
  const fresh = row.new_tokens !== null && row.new_tokens !== undefined
    ? Math.max(0, n(row.new_tokens))
    : Math.max(0, prompt - cached - lost);
  const write = row.cache_write_tokens !== null && row.cache_write_tokens !== undefined
    ? Math.max(0, n(row.cache_write_tokens)) : 0;
  const cause = typeof row.cache_loss_cause === 'string' ? row.cache_loss_cause : undefined;
  return {prompt, cached, lost, fresh, write, cause};
}

function cacheDetailSummary(row: Row): string {
  const {prompt, cached, lost, fresh, write, cause} = cacheParts(row);
  const parts = [`${format(prompt)} prompt`, `${format(cached)} cached`, `${format(fresh)} new`];
  if (lost > 0) parts.push(`${format(lost)} lost${cause ? ` (${causeLabel(cause).toLowerCase()})` : ''}`);
  else if (cause === 'model_change') parts.push('model change');
  else if (cause === 'no_cache_seen') parts.push('no prior cache seen');
  else if (row.lost_tokens !== null && row.lost_tokens !== undefined) parts.push('0 lost');
  if (write > 0) parts.push(`${format(write)} cache write`);
  if (row.idle_gap_ms !== null && row.idle_gap_ms !== undefined && n(row.idle_gap_ms) >= 60_000) {
    parts.push(`idle ${duration(row.idle_gap_ms)}`);
  }
  const costUsd = numericOrUndefined(row.cost_usd);
  if (costUsd !== undefined) {
    const split = [
      numericOrUndefined(row.cost_input_usd) ? `in ${formatCostUsd(row.cost_input_usd)}` : '',
      numericOrUndefined(row.cost_cache_write_usd) ? `write ${formatCostUsd(row.cost_cache_write_usd)}` : '',
      numericOrUndefined(row.cost_cache_read_usd) ? `read ${formatCostUsd(row.cost_cache_read_usd)}` : '',
      numericOrUndefined(row.cost_output_usd) ? `out ${formatCostUsd(row.cost_output_usd)}` : '',
    ].filter(Boolean);
    parts.push(split.length > 0 ? `${formatCostUsd(costUsd)} (${split.join(', ')})` : formatCostUsd(costUsd));
  }
  return parts.join(' · ');
}

interface SessionSeries {
  captureId: number;
  samples: Row[];
  totals: Row[];
  compactions: Row[];
  cache: Row[];
  start: number;
  end: number;
  peak: number;
}

function extractSessionSeries(
  latest: Row[],
  snapshots: Row[],
  history: Row[],
  compactions: Row[],
  cache: Row[] = [],
  preferredCaptureId?: number,
): SessionSeries | undefined {
  const sessions = new Map<number, Row>();
  for (const row of [...latest, ...history, ...snapshots, ...cache]) sessions.set(n(row.capture_id), row);
  if (!sessions.size) return undefined;
  let captureId = preferredCaptureId !== undefined && sessions.has(preferredCaptureId) ? preferredCaptureId : undefined;
  if (captureId === undefined) {
    const primary = [...sessions.values()].find(r => n(r.capture_id) === n(r.root_capture_id));
    captureId = primary ? n(primary.capture_id) : sessions.keys().next().value!;
  }
  const retained = snapshots.filter(s => n(s.capture_id) === captureId);
  const samples = retained.length ? retained : latest.filter(s => n(s.capture_id) === captureId);
  const totals = history.filter(s => n(s.capture_id) === captureId);
  const compact = compactions.filter(s => n(s.capture_id) === captureId);
  const sessionCache = cache.filter(s => n(s.capture_id) === captureId);
  const points = samples.length ? samples : totals;
  const all = [...points, ...totals];
  const start = all.length ? Math.min(...all.map(s => n(s.ts))) : 0;
  const end = all.length ? Math.max(...all.map(s => n(s.ts))) : 0;
  const peak = all.length
    ? Math.max(0, ...all.map(s => Math.max(n(s.estimated_tokens), n(s.reported_tokens), n(s.tokens))))
    : 0;
  return {captureId, samples, totals, compactions: compact, cache: sessionCache, start, end, peak};
}

function baselineReferenceSample(
  base: SessionSeries | undefined,
  selected: Row | undefined,
  samples: Row[],
  curStart: number,
): {sample?: Row; label: string} {
  if (!base || base.samples.length === 0) return {label: 'Baseline'};
  const isLatest = selected === undefined || selected === samples.at(-1);
  if (isLatest) return {sample: base.samples.at(-1), label: 'Baseline'};
  const relT = Math.max(0, n(selected.ts) - curStart);
  let match = base.samples[0];
  if (!match) return {label: 'Baseline'};
  for (const candidate of base.samples) {
    if (n(candidate.ts) - base.start <= relT) match = candidate;
    else break;
  }
  const matchSec = Math.max(0, (n(match.ts) - base.start) / 1e9).toFixed(2);
  return {sample: match, label: `Baseline (${matchSec} s)`};
}

export function contextSummary(
  snapshots: Row[],
  baselineSnapshots?: Row[],
  deltaMode: DeltaMode = 'both',
): m.Children {
  const current = latestBreakdown(snapshots);
  if (!current.sessions) return m('p.ap-muted', 'Category breakdown not recorded. Explore Context for total usage.');
  const sorted = Object.entries(current.breakdown).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]);
  const total = current.total;
  if (!total) return m('p.ap-muted', 'No category estimates recorded.');
  const base = baselineSnapshots ? latestBreakdown(baselineSnapshots) : undefined;
  const hasBase = base !== undefined && base.sessions > 0 && base.total > 0;
  const baseSorted = hasBase
    ? Object.entries(base.breakdown).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1])
    : [];
  const scale = hasBase ? Math.max(total, base.total) : total;
  const bar = (entries: [string, number][], barTotal: number, ariaLabel: string) =>
    m('.ap-context-capacity', {
      role: 'img',
      'aria-label': ariaLabel,
      style: scale > 0 && barTotal < scale ? {width: `${Math.max(2, barTotal / scale * 100).toFixed(1)}%`} : undefined,
    }, entries.map(([key, amount]) => m('span', {
      style: {width: `${amount / barTotal * 100}%`, background: CATEGORIES[key]?.[1] ?? '#979a9e'},
      title: `${CATEGORIES[key]?.[0] ?? key}: ${format(amount)} estimated tokens (${(amount / barTotal * 100).toFixed(1)}%)`,
    })));
  return m('.ap-context.ap-context-summary',
    hasBase ? [
      m('.ap-compare-headline',
        m('strong.ap-compare-headline__value', `${format(total)} tokens`),
        renderContextDelta(total, base.total, deltaMode)),
      m('.ap-compare-bars-stack',
        m('.ap-compare-bar-row',
          m('span.ap-compare-bar-row__label', 'Current'),
          m('.ap-compare-bar-row__track', bar(sorted, total, 'Aggregated estimated context composition')),
          m('span.ap-compare-bar-row__value', format(total))),
        m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
          m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), 'Baseline'),
          m('.ap-compare-bar-row__track', bar(baseSorted, base.total, 'Baseline estimated context composition')),
          m('span.ap-compare-bar-row__value', format(base.total)))),
    ] : bar(sorted, total, 'Aggregated estimated context composition'),
    m('.ap-context-legend', sorted.map(([key, amount]) => m('.ap-context-category',
      m('i', {style: {background: CATEGORIES[key]?.[1] ?? '#979a9e'}}), m('span', CATEGORIES[key]?.[0] ?? key),
      m('strong', format(amount)), m('span.ap-muted', `${(amount / total * 100).toFixed(1)}%`),
      hasBase ? renderContextDelta(amount, base.breakdown[key] ?? 0, deltaMode) : undefined))),
    m('p.ap-muted', `Latest recorded estimates from ${current.sessions} session${current.sessions === 1 ? '' : 's'}. Percentages show the share of measured context.`),
  );
}

function savedContext(host: ViewHost) {
  const state = viewState(host, 'agentprof.profile.context');
  return {
    session: state.optional('session', isId),
    sample: state.optional('sample', isId),
    cacheEvent: state.optional('cacheEvent', isId),
    allChanges: state.value('allChanges', isFlag, false),
    category: state.value('category', isOneOf('', ...Object.keys(CATEGORIES)), ''),
    selectedOnly: state.value('selectedOnly', isFlag, false),
    sort: state.value('sort', isOneOf('size', 'time'), 'size'),
    items: state.names('items'),
  };
}

export class ContextView implements m.ClassComponent<Attrs> {
  private saved!: ReturnType<typeof savedContext>;

  oninit({attrs}: m.CVnode<Attrs>) {
    this.saved = savedContext(attrs.host);
  }

  view({attrs}: m.CVnode<Attrs>): m.Children {
    const {saved} = this;
    const allChanges = saved.allChanges.get(), category = saved.category.get();
    const selectedOnly = saved.selectedOnly.get(), sort = saved.sort.get();
    const {host, latest = [], snapshots, changes, history, compactions, cache = [], detailed, baseline, deltaMode = 'both'} = attrs;
    const sessions = new Map<number, Row>();
    for (const row of [...latest, ...history, ...snapshots, ...cache]) sessions.set(n(row.capture_id), row);
    if (!sessions.size) return m('p.ap-muted', 'Context usage was not recorded.');
    let capture = saved.session.get();
    if (capture === undefined || !sessions.has(capture)) {
      const primary = [...sessions.values()].find(r => n(r.capture_id) === n(r.root_capture_id));
      capture = primary ? n(primary.capture_id) : sessions.keys().next().value;
    }
    const retained = snapshots.filter(s => n(s.capture_id) === capture);
    const samples = retained.length ? retained : latest.filter(s => n(s.capture_id) === capture);
    const totals = history.filter(s => n(s.capture_id) === capture);
    const compact = compactions.filter(s => n(s.capture_id) === capture);
    const sessionCache = cache.filter(s => n(s.capture_id) === capture);
    const selected = samples.find(s => n(s.event_id) === saved.sample.get()) ?? samples.at(-1);
    const linkedResponseId = selected?.linked_response_id !== null && selected?.linked_response_id !== undefined
      ? n(selected.linked_response_id) : undefined;
    const linkedCacheRow = linkedResponseId !== undefined
      ? sessionCache.find(r => n(r.event_id) === linkedResponseId) : undefined;
    const selectedCacheRow = saved.cacheEvent.get() !== undefined
      ? sessionCache.find(r => n(r.event_id) === saved.cacheEvent.get()) : undefined;
    const points = samples.length ? samples : totals;
    const allCur = [...points, ...totals];
    const start = allCur.length ? Math.min(...allCur.map(s => n(s.ts))) : 0;
    const end = allCur.length ? Math.max(...allCur.map(s => n(s.ts))) : 0;
    const curPeak = allCur.length
      ? Math.max(0, ...allCur.map(s => Math.max(n(s.estimated_tokens), n(s.reported_tokens), n(s.tokens))))
      : 0;
    const baseSeries = baseline
      ? extractSessionSeries(baseline.latest, baseline.snapshots, baseline.history, baseline.compactions, baseline.cache ?? [])
      : undefined;
    const curDuration = Math.max(0, end - start);
    const baseDuration = baseSeries ? Math.max(0, baseSeries.end - baseSeries.start) : 0;
    const spanDuration = Math.max(curDuration, baseDuration);
    const peak = Math.max(1, curPeak, baseSeries?.peak ?? 0);
    const max = peak * 1.15;
    const xRel = (relNs: number) => spanDuration > 0 ? 40 + relNs / spanDuration * 920 : 500;
    const x = (ts: SqlValue | undefined) => xRel(n(ts) - start);
    const y = (tokens: number) => 175 - tokens / max * 155;
    const steps = (rows: Row[], field: string, origin = start) => rows.flatMap((s, i) => {
      const next = rows[i + 1];
      const right = next !== undefined ? xRel(n(next.ts) - origin) : xRel(n(s.ts) - origin);
      return [`${xRel(n(s.ts) - origin)},${y(n(s[field]))}`, `${right},${y(n(s[field]))}`];
    }).join(' ');
    const keys = [...new Set(samples.flatMap(s => Object.keys(categories(s))))];
    const series = (key: string): string => {
      const upper: string[] = [], lower: string[] = [];
      for (const [i, s] of samples.entries()) {
        const values = categories(s), below = keys.slice(0, keys.indexOf(key)).reduce((sum, k) => sum + (values[k] ?? 0), 0);
        const left = samples.length === 1 ? 40 : x(s.ts);
        const next = samples[i + 1];
        const right = samples.length === 1 ? 960 : next !== undefined ? x(next.ts) : x(s.ts);
        upper.push(`${left},${y(below + (values[key] ?? 0))}`, `${right},${y(below + (values[key] ?? 0))}`);
        lower.unshift(`${right},${y(below)}`, `${left},${y(below)}`);
      }
      return [...upper, ...lower].join(' ');
    };
    const baseLineRows = baseSeries ? (baseSeries.totals.length ? baseSeries.totals : baseSeries.samples) : [];
    const baseLineField = baseSeries && baseSeries.totals.length ? 'tokens' : 'estimated_tokens';
    const baseLastPoint = baseLineRows.at(-1);
    const baseRefInfo = baselineReferenceSample(baseSeries, selected, samples, start);
    const baseRef = baseRefInfo.sample;
    const breakdown = selected ? categories(selected) : {};
    const baseBreakdown = baseRef ? categories(baseRef) : {};
    const limit = n(selected?.window_tokens), estimate = n(selected?.estimated_tokens);
    const baseLimit = n(baseRef?.window_tokens), baseEstimate = n(baseRef?.estimated_tokens);
    const hasBaseSample = baseRef !== undefined && baseEstimate > 0;
    const sorted = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
    const baseSorted = hasBaseSample
      ? Object.entries(baseBreakdown).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1])
      : [];
    const comparedCategories: [string, number, number][] = hasBaseSample
      ? [...new Set([...Object.keys(breakdown), ...Object.keys(baseBreakdown)])]
        .map((k): [string, number, number] => [k, breakdown[k] ?? 0, baseBreakdown[k] ?? 0])
        .filter(([, cur, base]) => cur > 0 || base > 0)
        .sort((a, b) => Math.max(b[1], b[2]) - Math.max(a[1], a[2]))
      : [];
    const maxCategoryTokens = comparedCategories.length
      ? Math.max(1, ...comparedCategories.map(([, cur, base]) => Math.max(cur, base)))
      : 1;
    const additions = changes.filter(c => n(c.capture_id) === capture &&
      (!category || c.category === category) && (!selectedOnly || n(c.snapshot_id) === n(selected?.event_id)) &&
      (allChanges || (!n(c.baseline) && n(c.delta_tokens) > 0)))
      .sort((a, b) => sort === 'time' ? n(a.ts) - n(b.ts) : Math.abs(n(b.delta_tokens)) - Math.abs(n(a.delta_tokens)))
      .slice(0, detailed ? 100 : 5);
    const quality = selected?.basis === 'native-summary' ? 'Harness estimates' : selected?.basis === 'native-bytes/4' ? 'Request text estimates (bytes ÷ 4)' : 'Text estimates (characters ÷ 4)';
    const transcript = selected?.stage === 'transcript-observed';
    const curLatestTotal = selected ? estimate : (totals.length ? n(totals.at(-1)?.tokens) : undefined);
    const baseLatestTotal = baseRef ? baseEstimate
      : (baseSeries && baseSeries.totals.length ? n(baseSeries.totals.at(-1)?.tokens) : undefined);
    const curShare = limit > 0 ? estimate / limit : undefined;
    const baseShare = baseLimit > 0 ? baseEstimate / baseLimit : undefined;
    const sameWindow = limit > 0 && baseLimit > 0 && limit === baseLimit;
    const compareCards = baseSeries !== undefined && m('.ap-headline-row.ap-context-compare-row',
      m(Card, {className: 'ap-headline-metric'},
        m('.ap-headline-label', 'Peak context'),
        m('strong', `${format(curPeak)} tokens`),
        baseSeries.peak > 0 && parallelBars(curPeak, baseSeries.peak, Math.max(curPeak, baseSeries.peak),
          `Peak ${format(curPeak)} vs baseline ${format(baseSeries.peak)} tokens`),
        renderDeltaSpan(curPeak, baseSeries.peak, 'tokens', deltaMode, 'lower_is_better',
          `Baseline peak: ${format(baseSeries.peak)} tokens`)),
      m(Card, {className: 'ap-headline-metric'},
        m('.ap-headline-label', selected === samples.at(-1) ? 'Latest context' : 'Selected context'),
        m('strong', curLatestTotal !== undefined ? `${format(curLatestTotal)} tokens` : 'Not recorded'),
        curLatestTotal !== undefined && baseLatestTotal !== undefined &&
          parallelBars(curLatestTotal, baseLatestTotal, Math.max(curLatestTotal, baseLatestTotal),
            `${format(curLatestTotal)} vs baseline ${format(baseLatestTotal)} tokens`),
        renderDeltaSpan(curLatestTotal, baseLatestTotal, 'tokens', deltaMode, 'lower_is_better',
          baseLatestTotal !== undefined ? `Baseline: ${format(baseLatestTotal)} tokens` : undefined)),
      m(Card, {className: 'ap-headline-metric'},
        m('.ap-headline-label', 'Window usage'),
        m('strong', curShare !== undefined ? `${(curShare * 100).toFixed(1)}%` : 'Not recorded'),
        curShare !== undefined && sameWindow && baseShare !== undefined &&
          parallelBars(curShare, baseShare, 1,
            `${(curShare * 100).toFixed(1)}% vs baseline ${(baseShare * 100).toFixed(1)}% of ${format(limit)}-token window`),
        curShare !== undefined && baseShare !== undefined && !sameWindow && deltaMode !== 'off'
          ? m('span.ap-delta', {title: `Current window: ${format(limit)}, baseline window: ${format(baseLimit)}`}, 'different windows')
          : sameWindow ? renderDeltaSpan(curShare, baseShare, 'share', deltaMode, 'lower_is_better',
            baseShare !== undefined ? `Baseline: ${(baseShare * 100).toFixed(1)}%` : undefined) : undefined),
      m(Card, {className: 'ap-headline-metric'},
        m('.ap-headline-label', 'Compactions'),
        m('strong', String(compact.length)),
        renderDeltaSpan(compact.length, baseSeries.compactions.length, 'count', deltaMode, 'lower_is_better',
          `Baseline compactions: ${baseSeries.compactions.length}`)),
    );
    const capacityScale = hasBaseSample ? Math.max(1, estimate, baseEstimate) : Math.max(1, limit, estimate);
    const capacityBar = (entries: [string, number][], barTotal: number, ariaLabel: string) =>
      m('.ap-context-capacity', {
        role: 'img',
        'aria-label': ariaLabel,
        style: hasBaseSample && barTotal < capacityScale
          ? {width: `${Math.max(2, barTotal / capacityScale * 100).toFixed(1)}%`}
          : undefined,
      }, entries.map(([k, amount]) => m('span', {
        style: {width: `${amount / (hasBaseSample ? Math.max(1, barTotal) : capacityScale) * 100}%`, background: CATEGORIES[k]?.[1] ?? '#979a9e'},
        title: `${CATEGORIES[k]?.[0] ?? k}: ${format(amount)} estimated tokens`,
      })));
    const sessionOptions = [...sessions.entries()].map(([id, s]) => {
      const text = `${s.harness ? `${s.harness} · ` : ''}${String(s.session).slice(0, 20)}${String(s.session).length > 20 ? '…' : ''}${n(s.root_capture_id) !== id ? ' · subagent' : ''}`;
      return {
        value: String(id),
        description: text,
        content: () => m('span.ap-select-option',
          s.harness ? harnessIcons(s.harness) : undefined,
          m('span.ap-select-option-text', text)),
      };
    });
    const categoryOptions = [
      {value: '', description: 'All categories', content: 'All categories'},
      ...Object.entries(CATEGORIES).map(([key, [label, color]]) => ({
        value: key,
        description: label,
        content: () => m('span.ap-select-option',
          m('i.ap-select-swatch', {style: {background: color}}),
          m('span.ap-select-option-text', label)),
      })),
    ];
    const orderOptions = [
      {value: 'size', description: 'Largest change', content: 'Largest change'},
      {value: 'time', description: 'Time', content: 'Time'},
    ];
    return m('.ap-context',
      compareCards,
      m('.ap-context-controls',
        m('.ap-selector',
          m('span.ap-label', 'Session'),
          m(SelectMenu, {
            ariaLabel: 'Context session',
            menuLabel: 'Context sessions',
            value: String(capture ?? ''),
            options: sessionOptions,
            onChange: (next) => {
              saved.session.set(Number(next));
              saved.sample.set(undefined);
              saved.cacheEvent.set(undefined);
            },
          })),
        selected && m('span.ap-muted', `${quality} · ${selected.coverage === 'complete' ? 'Complete' : 'Partial attribution'}`)),
      !retained.length && samples.length > 0 && m('p.ap-muted', 'Only the latest sample is shown for this session; older detail is outside the bounded overview.'),
      samples.length === 0 && m('p.ap-muted', 'Category breakdown not recorded. Showing total context usage.'),
      transcript && m('p.ap-muted', 'Composition estimates use recorded transcript items; the final model request may differ.'),
      m('svg.ap-context-chart', {viewBox: '0 0 1000 210', role: 'img', 'aria-label': 'Context tokens over time. Select a request to inspect its composition.'},
        m('line', {x1: 40, x2: 960, y1: 175, y2: 175, stroke: 'currentColor', opacity: 0.2}),
        keys.map(k => m('polygon', {points: series(k), fill: CATEGORIES[k]?.[1] ?? '#979a9e', opacity: 0.85})),
        points.some(s => n(s.window_tokens) > 0 && n(s.window_tokens) <= max) && m('polyline', {points: points.map(s => `${x(s.ts)},${y(n(s.window_tokens))}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-dasharray': '5 4', opacity: 0.45}),
        totals.length > 0 && m('polyline', {points: steps(totals, 'tokens'), fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
          opacity: 0.7}),
        baseSeries && baseLineRows.length > 1 && m('polyline.ap-context-chart__baseline-line', {
          points: steps(baseLineRows, baseLineField, baseSeries.start),
          fill: 'none', stroke: '#22c55e', 'stroke-width': 2.5, 'stroke-dasharray': '6 3', opacity: 0.95,
        }),
        baseSeries && baseLastPoint && m('circle.ap-context-chart__baseline-dot', {
          cx: xRel(n(baseLastPoint.ts) - baseSeries.start),
          cy: y(n(baseLastPoint[baseLineField])),
          r: 4, fill: '#22c55e',
        }, m('title', `Baseline: ${format(baseLastPoint[baseLineField])} tokens at ${((n(baseLastPoint.ts) - baseSeries.start) / 1e9).toFixed(2)} s`)),
        compact.filter(c => n(c.ts) >= start && n(c.ts) <= end).map(c => m('line', {x1: x(c.ts), x2: x(c.ts), y1: 20, y2: 175,
          stroke: 'currentColor', 'stroke-dasharray': '2 4'}, m('title',
            (c.before_tokens !== null && c.before_tokens !== undefined &&
            c.after_tokens !== null && c.after_tokens !== undefined
              ? `Compaction: ${format(c.before_tokens)} → ${format(c.after_tokens)} tokens (${format(c.reclaimed_tokens)} reclaimed)`
              : 'Compaction') +
            (numericOrUndefined(c.cost_usd) !== undefined ? ` · ${formatCostUsd(c.cost_usd)}` : '')))),
        samples.map(s => m('g', {onclick: () => {saved.sample.set(n(s.event_id));}, role: 'button', tabindex: 0,
          'aria-label': `Inspect context at ${((n(s.ts) - start) / 1e9).toFixed(2)} seconds`,
          onkeydown: (e: KeyboardEvent) => {if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); saved.sample.set(n(s.event_id));}}},
          m('circle', {cx: x(s.ts), cy: y(n(s.estimated_tokens)), r: selected === s ? 5 : 3, fill: 'currentColor'}),
          m('circle', {cx: x(s.ts), cy: y(n(s.estimated_tokens)), r: 12, fill: 'transparent'},
            m('title', `${format(s.estimated_tokens)} estimated tokens · ${((n(s.ts) - start) / 1e9).toFixed(2)} s`)))),
        m('text', {x: 40, y: 200, fill: 'currentColor'}, '0 s'),
        m('text', {x: 960, y: 200, 'text-anchor': 'end', fill: 'currentColor'}, `${(spanDuration / 1e9).toFixed(2)} s`),
        m('text', {x: 40, y: 14, fill: 'currentColor'}, `${Math.round(max).toLocaleString('en-US')} tokens`)),
      m('p.ap-muted', baseSeries && baseLineRows.length > 0
        ? 'Solid line: current total context. Green dashed line: baseline total context (aligned at t = 0 s). Colors: current estimated composition.'
        : 'Line: recorded total context. Colors: estimated composition. Chart scaled to observed usage.'),
      sessionCache.length > 0 && (() => {
        const curCacheStats = cacheStats(sessionCache);
        const baseCacheRows = baseSeries?.cache ?? [];
        const baseCacheStats = baseCacheRows.length > 0 ? cacheStats(baseCacheRows) : undefined;
        const maxPrompt = Math.max(1, ...sessionCache.map(r => Math.max(0, n(r.prompt_tokens))));
        const count = sessionCache.length;
        const plotLeft = 40, plotWidth = 920, plotTop = 26, plotBottom = 108, plotHeight = plotBottom - plotTop;
        const slotWidth = plotWidth / count;
        const gap = Math.min(8, Math.max(1, slotWidth * 0.16));
        const barWidth = Math.max(2, Math.min(56, slotWidth - gap));
        const cacheOrigin = start > 0 ? start : n(sessionCache[0]?.ts);
        const hasModelChange = curCacheStats.modelChanges > 0;
        const activeBar = selectedCacheRow ?? linkedCacheRow;
        return m('.ap-context-cache',
          m('.ap-context-heading',
            m('h3', 'Prompt cache reuse'),
            m('.ap-context-cache__stats',
              m('span.ap-context-cache__stat', {
                className: curCacheStats.unexplainedLost > 0 ? 'ap-context-cache__stat--warn' : undefined,
              }, curCacheStats.measuredLostRows > 0
                ? `${format(curCacheStats.lostTokens)} lost tokens`
                : curCacheStats.noCacheSeen > 0 ? 'Cache not observed' : '0 lost tokens'),
              baseCacheStats !== undefined && curCacheStats.measuredLostRows > 0 && baseCacheStats.measuredLostRows > 0 &&
                renderDeltaSpan(curCacheStats.lostTokens, baseCacheStats.lostTokens, 'tokens', deltaMode, 'lower_is_better',
                  `Baseline lost tokens: ${format(baseCacheStats.lostTokens)}`),
              curCacheStats.cachedShare !== undefined && m('span.ap-muted',
                ` · ${(curCacheStats.cachedShare * 100).toFixed(1)}% cached (${format(curCacheStats.cachedTokens)} / ${format(curCacheStats.promptTokens)})`),
              baseCacheStats?.cachedShare !== undefined && curCacheStats.cachedShare !== undefined &&
                renderDeltaSpan(curCacheStats.cachedShare, baseCacheStats.cachedShare, 'share', deltaMode, 'higher_is_better',
                  `Baseline cached share: ${(baseCacheStats.cachedShare * 100).toFixed(1)}%`),
              curCacheStats.costRows > 0 && m('span.ap-muted', ` · ${formatCostUsd(curCacheStats.totalCostUsd)}`),
              curCacheStats.costRows > 0 && baseCacheStats !== undefined && baseCacheStats.costRows > 0 &&
                renderDeltaSpan(curCacheStats.totalCostUsd, baseCacheStats.totalCostUsd, 'cost', deltaMode, 'lower_is_better',
                  `Baseline response cost: ${formatCostUsd(baseCacheStats.totalCostUsd)}`))),
          baseCacheStats !== undefined && m('.ap-context-cache__compare',
            m('.ap-context-cache__compare-item',
              m('span.ap-label', 'Lost reusable tokens'),
              m('strong', curCacheStats.measuredLostRows > 0 ? format(curCacheStats.lostTokens) : 'Not measured'),
              m('span.ap-muted', `Baseline: ${baseCacheStats.measuredLostRows > 0 ? format(baseCacheStats.lostTokens) : 'Not measured'}`),
              curCacheStats.measuredLostRows > 0 && baseCacheStats.measuredLostRows > 0 &&
                renderDeltaSpan(curCacheStats.lostTokens, baseCacheStats.lostTokens, 'tokens', deltaMode, 'lower_is_better',
                  `Baseline lost tokens: ${format(baseCacheStats.lostTokens)}`)),
            m('.ap-context-cache__compare-item',
              m('span.ap-label', 'Cached share'),
              m('strong', curCacheStats.cachedShare !== undefined ? `${(curCacheStats.cachedShare * 100).toFixed(1)}%` : 'Not recorded'),
              curCacheStats.cachedShare !== undefined && baseCacheStats.cachedShare !== undefined &&
                parallelBars(curCacheStats.cachedShare, baseCacheStats.cachedShare, 1,
                  `Cached share ${(curCacheStats.cachedShare * 100).toFixed(1)}% vs baseline ${(baseCacheStats.cachedShare * 100).toFixed(1)}%`,
                  CACHE_COLORS.cached),
              curCacheStats.cachedShare !== undefined && baseCacheStats.cachedShare !== undefined &&
                renderDeltaSpan(curCacheStats.cachedShare, baseCacheStats.cachedShare, 'share', deltaMode, 'higher_is_better',
                  `Baseline cached share: ${(baseCacheStats.cachedShare * 100).toFixed(1)}%`)),
            (curCacheStats.costRows > 0 || baseCacheStats.costRows > 0) && m('.ap-context-cache__compare-item',
              m('span.ap-label', 'Response cost'),
              m('strong', curCacheStats.costRows > 0 ? formatCostUsd(curCacheStats.totalCostUsd) : 'Not recorded'),
              curCacheStats.costRows > 0 && baseCacheStats.costRows > 0 &&
                parallelBars(curCacheStats.totalCostUsd, baseCacheStats.totalCostUsd,
                  Math.max(curCacheStats.totalCostUsd, baseCacheStats.totalCostUsd),
                  `Response cost ${formatCostUsd(curCacheStats.totalCostUsd)} vs baseline ${formatCostUsd(baseCacheStats.totalCostUsd)}`),
              curCacheStats.costRows > 0 && baseCacheStats.costRows > 0 &&
                renderDeltaSpan(curCacheStats.totalCostUsd, baseCacheStats.totalCostUsd, 'cost', deltaMode, 'lower_is_better',
                  `Baseline response cost: ${formatCostUsd(baseCacheStats.totalCostUsd)}`))),
          m('svg.ap-context-cache__chart', {
            viewBox: '0 0 1000 132',
            role: 'img',
            'aria-label': `Prompt cache reuse across ${count} response${count === 1 ? '' : 's'}. Separate scale from context estimates.`,
          },
            m('line', {x1: plotLeft, x2: plotLeft + plotWidth, y1: plotBottom, y2: plotBottom, stroke: 'currentColor', opacity: 0.2}),
            m('text', {x: plotLeft, y: 14, fill: 'currentColor'}, `${format(maxPrompt)} prompt tokens`),
            m('text', {x: plotLeft + plotWidth, y: 14, 'text-anchor': 'end', fill: 'currentColor', opacity: 0.7},
              `${count} response${count === 1 ? '' : 's'} · provider-reported`),
            sessionCache.map((r, i) => {
              const {prompt, cached, lost, fresh, cause} = cacheParts(r);
              const barX = plotLeft + i * slotWidth + (slotWidth - barWidth) / 2;
              const cx = barX + barWidth / 2;
              const totalH = Math.min(plotHeight, prompt > 0 ? Math.max(2, prompt / maxPrompt * plotHeight) : 0);
              const partTotal = cached + fresh + lost;
              const scale = partTotal > 0 ? totalH / partTotal : 0;
              const hCached = cached * scale;
              const hFresh = fresh * scale;
              const hLost = lost * scale;
              const yCached = plotBottom - hCached;
              const yFresh = yCached - hFresh;
              const yLost = yFresh - hLost;
              const barTop = Math.min(yCached, yFresh, yLost);
              const isModelChange = cause === 'model_change';
              const isSelectedBar = activeBar !== undefined && n(activeBar.event_id) === n(r.event_id);
              const lostColor = cause === 'unexplained' ? CACHE_COLORS.lostUnexplained : CACHE_COLORS.lostExpected;
              const relSec = Math.max(0, (n(r.ts) - cacheOrigin) / 1e9).toFixed(2);
              const modelName = r.model ? modelDisplayName(String(r.model)) : 'unknown model';
              const tip = `Response ${i + 1} (+${relSec} s) · ${modelName} · ${cacheDetailSummary(r)}`;
              const toggle = () => {
                const id = n(r.event_id);
                saved.cacheEvent.set(saved.cacheEvent.get() === id ? undefined : id);
              };
              return m('g.ap-context-cache__bar', {
                role: 'button',
                tabindex: 0,
                'aria-label': tip,
                'data-cause': cause ?? '',
                onclick: toggle,
                onkeydown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); toggle();}
                },
              },
                hCached > 0 && m('rect', {x: barX, y: yCached, width: barWidth, height: hCached, fill: CACHE_COLORS.cached}),
                hFresh > 0 && m('rect', {x: barX, y: yFresh, width: barWidth, height: hFresh, fill: CACHE_COLORS.fresh}),
                hLost > 0 && m('rect', {x: barX, y: yLost, width: barWidth, height: hLost, fill: lostColor}),
                isModelChange && [
                  m('line.ap-context-cache__marker-line', {
                    x1: cx, x2: cx, y1: plotTop - 4, y2: plotBottom,
                    stroke: CACHE_COLORS.modelChange, 'stroke-width': 1.5, 'stroke-dasharray': '3 2',
                  }),
                  m('polygon.ap-context-cache__marker--model-change', {
                    points: `${cx},${plotTop - 10} ${cx + 5},${plotTop - 5} ${cx},${plotTop} ${cx - 5},${plotTop - 5}`,
                    fill: CACHE_COLORS.modelChange,
                  }),
                ],
                lost > 0 && m('circle.ap-context-cache__loss-dot', {
                  cx, cy: Math.max(plotTop - 4, barTop - 5), r: 3.5, fill: lostColor,
                }),
                lost > 0 && slotWidth >= 72 && cause && m('text.ap-context-cache__cause-tag', {
                  x: cx, y: Math.max(plotTop - 9, barTop - 10), 'text-anchor': 'middle', fill: lostColor,
                }, causeLabel(cause)),
                isSelectedBar && m('rect.ap-context-cache__bar-active', {
                  x: barX - 1.5, y: Math.min(barTop, plotBottom - 2) - 1.5,
                  width: barWidth + 3, height: Math.max(2, plotBottom - barTop) + 3,
                  fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, rx: 2,
                }),
                m('rect', {
                  x: plotLeft + i * slotWidth, y: plotTop - 10, width: slotWidth, height: plotHeight + 10,
                  fill: 'transparent',
                }, m('title', tip)));
            }),
            m('text', {x: plotLeft, y: 125, fill: 'currentColor'}, 'Response 1'),
            count > 1 && m('text', {x: plotLeft + plotWidth, y: 125, 'text-anchor': 'end', fill: 'currentColor'}, `Response ${count}`)),
          m('.ap-context-cache__legend',
            m('span', m('i', {style: {background: CACHE_COLORS.cached}}), 'Cached'),
            m('span', m('i', {style: {background: CACHE_COLORS.fresh}}), 'New'),
            m('span', m('i', {style: {background: CACHE_COLORS.lostUnexplained}}), 'Lost (unexplained)'),
            m('span', m('i', {style: {background: CACHE_COLORS.lostExpected}}), 'Lost (compaction / idle)'),
            hasModelChange && m('span', m('i.ap-context-cache__diamond', {style: {background: CACHE_COLORS.modelChange}}), 'Model change')),
          selectedCacheRow && m('.ap-context-cache__detail',
            m('span',
              m('strong', selectedCacheRow.model ? modelDisplayName(String(selectedCacheRow.model)) : 'Response'),
              ` (+${Math.max(0, (n(selectedCacheRow.ts) - cacheOrigin) / 1e9).toFixed(2)} s) · ${cacheDetailSummary(selectedCacheRow)}`),
            eventLink(host, n(selectedCacheRow.event_id), 'Response')),
          m('p.ap-muted', 'Provider-reported prompt tokens per response (separate scale from context estimates). Cache writes appear on hover and when a bar is selected.'));
      })(),
      selected && [
        m('.ap-context-heading',
          m('.ap-compare-headline',
            m('strong', `${format(selected.estimated_tokens)} estimated tokens${limit ? ` of ${format(limit)} (${(estimate / limit * 100).toFixed(1)}%)` : ''}`),
            hasBaseSample && renderContextDelta(estimate, baseEstimate, deltaMode)),
          eventLink(host, n(selected.event_id), selected.stage === 'capture-start' ? 'Capture' : selected.stage === 'post-compaction' ? 'Compaction' : selected.stage === 'transcript-observed' ? 'Response' : 'Request')),
        selected.reported_tokens !== null && selected.reported_tokens !== undefined && m('p.ap-muted', `${format(selected.reported_tokens)} reported request input tokens. Category estimates may differ.`),
        linkedCacheRow && m('.ap-context-linked-cache',
          m('span.ap-muted', `Linked response cache: ${cacheDetailSummary(linkedCacheRow)}`),
          n(linkedCacheRow.event_id) !== n(selected.event_id) && eventLink(host, n(linkedCacheRow.event_id), 'Response')),
        selected.effective_window_tokens !== null && selected.effective_window_tokens !== undefined && n(selected.effective_window_tokens) !== limit && m('p.ap-muted', `Effective compaction window: ${format(selected.effective_window_tokens)} tokens.`),
        selected.compact_threshold_tokens !== null && selected.compact_threshold_tokens !== undefined && m('p.ap-muted', `Compaction threshold: ${format(selected.compact_threshold_tokens)} tokens.`),
        hasBaseSample ? m('.ap-compare-bars-stack',
          m('.ap-compare-bar-row',
            m('span.ap-compare-bar-row__label', 'Current'),
            m('.ap-compare-bar-row__track', capacityBar(sorted, estimate, 'Estimated context composition')),
            m('span.ap-compare-bar-row__value', format(estimate))),
          m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
            m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), baseRefInfo.label),
            m('.ap-compare-bar-row__track', capacityBar(baseSorted, baseEstimate, 'Baseline estimated context composition')),
            m('span.ap-compare-bar-row__value', format(baseEstimate))))
          : capacityBar(sorted, estimate, 'Estimated context composition'),
        hasBaseSample
          ? m('.ap-context-legend', comparedCategories.map(([k, amount, baseAmount]) => m('.ap-context-category.ap-context-category--compare',
            m('.ap-context-category__row',
              m('i', {style: {background: CATEGORIES[k]?.[1] ?? '#979a9e'}}),
              m('span', CATEGORIES[k]?.[0] ?? k),
              m('strong', format(amount)),
              m('span.ap-muted', limit ? `${(amount / limit * 100).toFixed(1)}%` : `${(amount / Math.max(1, estimate) * 100).toFixed(1)}%`)),
            parallelBars(amount, baseAmount, maxCategoryTokens,
              `${CATEGORIES[k]?.[0] ?? k}: ${format(amount)} vs baseline ${format(baseAmount)} tokens`,
              CATEGORIES[k]?.[1] ?? '#979a9e'),
            renderContextDelta(amount, baseAmount, deltaMode))))
          : m('.ap-context-legend', sorted.map(([k, amount]) => m('.ap-context-category',
            m('i', {style: {background: CATEGORIES[k]?.[1] ?? '#979a9e'}}), m('span', CATEGORIES[k]?.[0] ?? k),
            m('strong', format(amount)), m('span.ap-muted', limit ? `${(amount / limit * 100).toFixed(1)}%` : '')))),
        n(selected.omitted_changes) > 0 && m('p.ap-muted', `${format(selected.omitted_changes)} smaller item changes omitted; category totals include them.`),
      ],
      m('.ap-context-heading', m('h3', allChanges ? 'Recorded changes' : 'Largest additions'), detailed &&
        m('label', m('input', {type: 'checkbox', checked: allChanges, onchange: (e: Event) => {
          saved.allChanges.set((e.target as HTMLInputElement).checked);
        }}), ' Include baseline and removals')),
      detailed && m('.ap-context-controls',
        m('.ap-context-filters',
          m('.ap-selector',
            m('span.ap-label', 'Category'),
            m(SelectMenu, {
              ariaLabel: 'Context category',
              menuLabel: 'Context categories',
              value: category,
              options: categoryOptions,
              onChange: (next) => {saved.category.set(next);},
            })),
          m('.ap-selector',
            m('span.ap-label', 'Order'),
            m(SelectMenu, {
              ariaLabel: 'Context order',
              menuLabel: 'Context order',
              value: sort,
              options: orderOptions,
              onChange: (next) => {saved.sort.set(next as 'size' | 'time');},
            }))),
        m('label.ap-context-checkbox', m('input', {type: 'checkbox', checked: selectedOnly, onchange: (e: Event) => {saved.selectedOnly.set((e.target as HTMLInputElement).checked);}}), ' Selected observation only')),
      !additions.length ? m('p.ap-muted',
        'No attributed additions in the retained 500 largest changes for this selection. Older or smaller changes may exist in the ' +
          (host.live ? 'timeline.' : 'trace.')) :
        m('table.ap-context-table', m('thead', m('tr', (detailed ? ['Source', 'Category', 'Estimated change', 'Estimated context', 'Time'] : ['Source', 'Category', 'Estimated change', 'Time']).map(t => m('th', t)))),
          m('tbody', additions.map(c => {
            const key = `${c.snapshot_id}:${c.item_id}`, expanded = saved.items.has(key);
            const toggle = () => saved.items.toggle(key);
            const label = String(c.tool ?? c.label ?? 'Context item');
            return [m('tr', {...disclosureRow(expanded, toggle),
              className: expanded ? 'ap-context-row--expanded' : undefined},
              m('td', m('.ap-disclosure-label',
                disclosureToggle(expanded, `${expanded ? 'Hide' : 'Show'} details for ${label}`, toggle, {label}),
                eventLink(host, n(c.event_id), label, true))),
              m('td', CATEGORIES[String(c.category)]?.[0] ?? String(c.category)),
              m('td', `${n(c.delta_tokens) > 0 ? '+' : ''}${format(c.delta_tokens)}`),
              detailed && m('td', `${format(c.previous_estimated_tokens)} → ${format(c.estimated_tokens)}`),
              m('td', `${((n(c.ts) - start) / 1e9).toFixed(2)} s`)), expanded && m('tr.ap-context-detail', m('td', {colspan: detailed ? 5 : 4},
                `${c.change} · ${format(c.tokens)} estimated tokens${c.chars !== null && c.chars !== undefined ? ` · ${format(c.chars)} characters` : ''}. `,
                c.stage === 'transcript-observed' ? 'Observed in the transcript; final request inclusion is unverified.' : 'Observed context item.',
                m('div.ap-muted', `Source: ${c.source_id || c.item_id}`)))];
          }))),
    );
  }
}

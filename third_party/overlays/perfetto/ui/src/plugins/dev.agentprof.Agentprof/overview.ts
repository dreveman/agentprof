// SPDX-License-Identifier: Apache-2.0

import m from 'mithril';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {Button, ButtonVariant} from '../../widgets/button';
import PyTorchProfilerPlugin, {preloadProfilerSpan, PyTorchOverview, spanAcceleratorPresentation, type ProfilerSpan} from '../org.pytorch.PyTorchProfiler';
import {Tabs} from '../../widgets/tabs';
import {Card} from '../../widgets/card';
import {Callout} from '../../widgets/callout';
import {Intent} from '../../widgets/common';
import {Icon} from '../../widgets/icon';
import {renderProfileLoadProgress, renderProfileLoadTimings, type ProfileLoadStep} from '../org.pytorch.PyTorchProfiler/profile_load_progress';
import {isIPhone} from '../../core/embedder/agentprof_open_trace';
import {Menu, MenuItem} from '../../widgets/menu';
import {Popup, PopupPosition} from '../../widgets/popup';
import {
  closeSecondaryPane,
  isOverviewCollapsed,
  isSplitSecondaryEnabled,
  isWideSplitViewport,
  navigate,
  overviewSubpage,
  setOverviewCollapsed,
} from './navigation';
import type {Trace} from '../../public/trace';
import type {SqlValue} from '../../trace_processor/query_result';
import {
  OVERVIEW_QUERIES,
  PROFILES_QUERY,
  overviewQueryFor,
  turnEventsQuery,
  turnInferenceQuery,
  LINKED_SPANS_QUERY,
  inferenceStepsQuery,
  inferenceStagesQuery,
  inferenceWindowQuery,
  INFERENCE_PAGE_SIZE,
  turnsPageQuery,
} from './overview_queries';
import {OverviewLoader, type OverviewTab} from './overview_loader';
import {CustomTabView} from './custom_tab_view';
import {
  getCustomTabStore,
  isCustomTabKey,
  setOverviewActiveContext,
  type CustomTabState,
} from './custom_tabs';
import {ContextView, contextSummary} from './context_view';
import {modelCallDescription, toolDescription, toolOutputSummary} from './tool_description';
import {modelDisplayName} from './model_display';
import {
  deltaInfo,
  type DeltaInfo,
  type DeltaKind,
  type DeltaMode,
  type MetricPolarity,
} from './baseline';
import {TurnsView} from './turns_view';
import {InferenceAnalysis} from './inference_analysis';
import './overview.scss';

type Row = Record<string, SqlValue>;
type Section = keyof typeof OVERVIEW_QUERIES;
type Tab = OverviewTab;
interface LinkedSpan {root: number; span: ProfilerSpan; coverage: Row}
interface State {rows?: Row[]; error?: string}
interface Attrs {trace: Trace; loadTurns: () => Promise<unknown>; subpage?: string}

const SUBPAGE_TABS: Readonly<Record<string, Tab>> = {
  '/summary': 'Summary',
  '/turns': 'Turns',
  '/tools': 'Tools',
  '/context': 'Context',
  '/sessions': 'Sessions',
  '/system': 'System',
  '/inference': 'Inference',
};

function tabFromSubpage(subpage?: string): Tab | undefined {
  if (subpage?.startsWith('/inference/')) return 'Inference';
  return subpage ? SUBPAGE_TABS[subpage.toLowerCase()] : undefined;
}

function customTabKeyFromSubpage(subpage?: string): string | undefined {
  if (!subpage) return undefined;
  const key = subpage.startsWith('/') ? subpage.slice(1) : subpage;
  return isCustomTabKey(key) ? key : undefined;
}

function number(value: SqlValue | undefined): number {return Number(value ?? 0);}
function value(v: SqlValue | undefined): string {
  return v === null || v === undefined ? 'Not recorded' : String(v);
}
function duration(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const ms = Number(v);
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}
function formatBytes(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'Not recorded';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${Math.round(n)} B`;
}
function formatPct(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : 'Not recorded';
}
function systemCoverageBadges(sys: Row): m.Children {
  const pills: [string, boolean][] = [
    ['Kernel sched', number(sys.has_sched) > 0 || number(sys.has_thread_state) > 0],
    ['Process stats', number(sys.has_process_stats) > 0],
    ['Host stats', number(sys.has_sys_stats) > 0],
    ['CPU stacks', number(sys.has_perf_samples) > 0],
  ];
  return m('.ap-system-badges',
    pills.map(([label, present]) =>
      m('span.ap-system-badge', {className: present ? 'ap-system-badge--on' : 'ap-system-badge--off'}, label)));
}
type SortDirection = 'asc' | 'desc';
interface TableSortState {column: string; direction: SortDirection;}

/** Comparable form of a cell value: nulls sort last in either direction,
 * numbers compare numerically, everything else compares as text. */
function sortComparable(v: SqlValue | undefined): {kind: 'null' | 'number' | 'text'; num: number; text: string} {
  if (v === null || v === undefined) return {kind: 'null', num: 0, text: ''};
  if (typeof v === 'number' || typeof v === 'bigint') return {kind: 'number', num: Number(v), text: ''};
  return {kind: 'text', num: 0, text: String(v)};
}

function compareSortValues(a: SqlValue | undefined, b: SqlValue | undefined, dir: number): number {
  const x = sortComparable(a), y = sortComparable(b);
  if (x.kind === 'null' && y.kind === 'null') return 0;
  if (x.kind === 'null') return 1;
  if (y.kind === 'null') return -1;
  if (x.kind === 'number' && y.kind === 'number') return (x.num - y.num) * dir;
  return x.text.localeCompare(y.text) * dir;
}

/** Display text used to sort the text-shaped columns, matching what the
 * table cell shows. Raw values would sort model lists and prompts by
 * their concatenated or full text instead. */
function tableSortText(row: Row, key: string): SqlValue | undefined {
  if (key === 'prompt_text') return sessionExcerpt(row.prompt_text, row.session);
  if (key === 'model') return modelDisplayName(value(row.model));
  if (key === 'description') {
    const text = toolDescription(
      typeof row.intent === 'string' ? row.intent : undefined,
      typeof row.arguments === 'string' ? row.arguments : undefined);
    return text ?? '';
  }
  if (key === 'status') {
    return number(row.incomplete) ? 'Incomplete'
      : row.is_error === null || row.is_error === undefined ? 'Not recorded'
      : number(row.is_error) ? 'Error' : 'Complete';
  }
  return row[key];
}

function metric(label: string, v: string): m.Children {
  return m(Card, {className: 'ap-metric'}, m('.ap-label', label), m('strong', v));
}
function headlineMetric(label: string, v: string, explanation: string, detail?: m.Children): m.Children {
  return m(Card, {className: 'ap-headline-metric', title: explanation},
    m('.ap-headline-label', label), m('strong', v), detail);
}
function shareBar(
  fraction: SqlValue | undefined,
  title?: string,
  stacked = false,
  baselineFraction?: number,
): m.Children {
  if (fraction === null || fraction === undefined) return 'Not recorded';
  const share = Number(fraction);
  const clamped = Math.min(100, Math.max(0, share * 100));
  const hasBase = baselineFraction !== undefined && Number.isFinite(baselineFraction);
  const clampedBase = hasBase ? Math.min(100, Math.max(0, baselineFraction * 100)) : undefined;
  const percentage = m('span.ap-cellbar__pct', `${(share * 100).toFixed(1)}%`);
  const curTrack = m('.ap-cellbar__track', m('.ap-cellbar__fill', {
    style: `width:${clamped.toFixed(1)}%`,
  }));
  const baseTrack = clampedBase !== undefined
    ? m('.ap-cellbar__track', m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {
      style: `width:${clampedBase.toFixed(1)}%`,
    }))
    : undefined;
  const fullTitle = hasBase
    ? [title, `Baseline: ${(baselineFraction * 100).toFixed(1)}%`].filter(Boolean).join(' · ')
    : title;
  const ariaLabel = hasBase
    ? `${(share * 100).toFixed(1)}% (baseline ${(baselineFraction * 100).toFixed(1)}%)`
    : `${(share * 100).toFixed(1)}%`;
  const tracks = baseTrack !== undefined
    ? (stacked ? [curTrack, baseTrack] : m('.ap-cellbar__tracks', curTrack, baseTrack))
    : curTrack;
  return m(stacked ? '.ap-cellbar.ap-cellbar--stacked' : '.ap-cellbar',
    {title: fullTitle, role: 'img', 'aria-label': ariaLabel},
    stacked ? [percentage, tracks] : [tracks, percentage]);
}

function parallelBarPair(
  current: number,
  baseline: number,
  maxValue?: number,
  title?: string,
  label?: string,
): m.Children {
  if (!Number.isFinite(current) || !Number.isFinite(baseline)) return undefined;
  const scale = Math.max(maxValue ?? 0, current, baseline);
  if (!(scale > 0)) return undefined;
  const curPct = Math.min(100, Math.max(0, current / scale * 100));
  const basePct = Math.min(100, Math.max(0, baseline / scale * 100));
  return m('.ap-cellbar.ap-cellbar--stacked.ap-compare-bars', {
    title,
    role: 'img',
    'aria-label': title ?? `${curPct.toFixed(0)}% vs baseline ${basePct.toFixed(0)}%`,
  },
    label !== undefined && m('span.ap-cellbar__pct', label),
    m('.ap-cellbar__track', m('.ap-cellbar__fill', {style: `width:${curPct.toFixed(1)}%`})),
    m('.ap-cellbar__track', m('.ap-cellbar__fill.ap-cellbar__fill--baseline', {style: `width:${basePct.toFixed(1)}%`})),
  );
}

function renderDelta(
  info: DeltaInfo | undefined,
  baselineTitle?: string,
  suffix = ' vs base',
): m.Children {
  if (info === undefined) return undefined;
  const toneClass =
    info.tone === 'better' ? 'ap-delta--better' :
    info.tone === 'worse' ? 'ap-delta--worse' : undefined;
  return m('span.ap-delta', {
    className: toneClass,
    title: baselineTitle,
    'aria-label': `difference versus baseline: ${info.text}`,
  }, `${info.text}${suffix}`);
}

function numericOrUndefined(v: SqlValue | undefined): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function baselineBusyShare(row?: Row): number | undefined {
  if (!row) return undefined;
  const busy = numericOrUndefined(row.model_busy_ms);
  const dur = numericOrUndefined(row.duration_ms);
  if (busy === undefined || dur === undefined || !(dur > 0)) return undefined;
  return busy / dur;
}

function baselineContextShare(row: Row, baselineRow?: Row): number | undefined {
  if (!baselineRow) return undefined;
  const share = numericOrUndefined(baselineRow.context_share);
  if (share === undefined) return undefined;
  const curWindow = number(row.context_window_tokens);
  const baseWindow = number(baselineRow.context_window_tokens);
  if (!(curWindow > 0) || curWindow !== baseWindow) return undefined;
  return share;
}
function rateMarker(rate: SqlValue | undefined, fastest: number | undefined): m.Children {
  if (rate === null || rate === undefined) return 'Not recorded';
  const value = Number(rate);
  const label = value.toLocaleString('en-US', {maximumFractionDigits: 1});
  if (fastest === undefined || !Number.isFinite(value)) return label;
  const position = Math.min(100, Math.max(0, value / fastest * 100));
  return m('.ap-rate', {
    role: 'img',
    'aria-label': `${label} output tokens per second; fastest measured session: ${fastest.toLocaleString('en-US', {maximumFractionDigits: 1})}`,
    title: `${label} output tokens/s · shared scale: 0 to ${fastest.toLocaleString('en-US', {maximumFractionDigits: 1})}`,
  },
    m('span.ap-rate__value', label),
    m('.ap-rate__axis', m('span.ap-rate__dot', {style: {left: `${position.toFixed(1)}%`}})));
}
function recordedWindow(windowMs: SqlValue | undefined, fractions: (number | null)[] | undefined,
                        clockAligned: boolean): m.Children {
  if (windowMs === null || windowMs === undefined) return 'Not recorded';
  return m('.ap-window-cell', m('span', duration(windowMs)),
    !clockAligned ? m('span.ap-muted', 'Unavailable') :
      !fractions?.some(f => f !== null) ? m('span.ap-muted', 'Not recorded') :
        m('.ap-spark', {role: 'img', 'aria-label': 'Measured model and tool activity across 48 equal time buckets'},
          fractions.map(f => m('.ap-spark__bar', {
            style: {height: `${Math.max(3, Math.min(1, Math.max(0, f ?? 0)) * 100)}%`},
          }))));
}
function tokens(v: SqlValue | undefined): string {
  return v === null || v === undefined ? 'Not recorded' : Number(v).toLocaleString('en-US');
}
function sessionExcerpt(prompt: SqlValue | undefined, session: SqlValue | undefined): string {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    const id = value(session);
    return id.length > 16 ? `${id.slice(0, 16).trimEnd()}...` : id;
  }
  const line = prompt.split(/\r?\n/).map(text => text.trim()
    .replace(/^#{1,6}\s+|^(?:[-*]|\d+[.)])\s+/, ''))
    .find(text => text.length > 0 && !/^(?:task|instructions|context|goal|request):?$/i.test(text));
  if (!line) return sessionExcerpt(null, session);
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
  const start = sentence.slice(0, 96);
  const boundary = start.lastIndexOf(' ');
  const excerpt = sentence.length > 96 && boundary > 60 ? start.slice(0, boundary) : start;
  const shortened = sentence.length > excerpt.length || prompt.trim().length > sentence.length;
  return shortened ? `${excerpt.replace(/[\s.!?]+$/, '')}...` : excerpt;
}
function sessionLabels(row: Row): string[] {
  return typeof row.session_labels === 'string' ? JSON.parse(row.session_labels) : [];
}
function invocationDescription(row: Row): m.Children {
  const intent = typeof row.intent === 'string' ? row.intent : undefined;
  if (row.kind === 'model-call') {
    const description = modelCallDescription({
      provider: typeof row.provider === 'string' ? row.provider : null,
      model: typeof row.model === 'string' ? row.model : null,
      model_kind: typeof row.model_kind === 'string' ? row.model_kind : null,
      question_ids: typeof row.question_ids === 'string' ? row.question_ids : null,
      classifier_answers: typeof row.classifier_answers === 'string' ? row.classifier_answers : null,
      stop_reason: typeof row.stop_reason === 'string' ? row.stop_reason : null,
      total_tokens: typeof row.total_tokens === 'number' ? row.total_tokens : null,
      cost_usd: typeof row.cost_usd === 'number' ? row.cost_usd : null,
      start_not_recorded: typeof row.start_not_recorded === 'number' ? row.start_not_recorded : null,
    });
    return description === undefined ? m('span.ap-description-missing', 'Not recorded') : description;
  }
  const isScript = row.kind === 'script';
  const description = toolDescription(intent, typeof row.arguments === 'string' ? row.arguments : undefined,
    isScript ? {
      language: typeof row.language === 'string' ? row.language : undefined,
      lineCount: row.line_count === null || row.line_count === undefined ? undefined : Number(row.line_count),
      truncated: number(row.args_truncated) !== 0,
    } : undefined);
  if (description === undefined) return m('span.ap-description-missing', 'Not recorded');
  const partial = !intent?.trim() && !isScript && number(row.args_truncated) !== 0;
  return m('.ap-tool-description', {
    className: intent?.trim() || isScript ? undefined : 'ap-tool-description--arguments',
    title: description + (partial ? '\n(Some arguments were omitted from the recording.)' : ''),
  }, description);
}
function toolOutput(row: Row): m.Children {
  const truncated = number(row.output_truncated) !== 0;
  const summary = toolOutputSummary(row.output, truncated);
  if (summary === undefined) return m('span.ap-description-missing', 'Not recorded');
  return [m('.ap-tool-description.ap-tool-description--arguments', {title: summary.title}, summary.text),
    truncated && m('span.ap-tool-output-cut', 'Truncated')];
}
function sessionName(row: Row, trace: Trace, inDisclosure = false): m.Children {
  const name = sessionExcerpt(row.prompt_text, row.session);
  const labels = sessionLabels(row);
  const subtitle = labels.length > 0 && m('span.ap-session-labels',
    labels.map(label => m('span.ap-session-label', label)));
  if (row.prompt_id === null || row.prompt_id === undefined) {
    return m('.ap-session-name', m('span.ap-prompt-fallback', name), subtitle);
  }
  const timelineLink = m(Button, {
    ...(inDisclosure ? {icon: 'open_in_new'} : {label: name, rightIcon: 'open_in_new', shrink: true}),
    compact: true,
    variant: ButtonVariant.Minimal, className: 'ap-prompt-link',
    title: `Session ${value(row.session)} · Open the full recorded prompt in the timeline`,
    'aria-label': `Open prompt: ${name}`,
    onclick: (event: MouseEvent) => {
      event.stopPropagation();
      navigate(trace, '/viewer');
      trace.selection.selectSqlEvent('slice', number(row.prompt_id), {scrollToSelection: true});
    },
  });
  return m('.ap-session-name', inDisclosure
    ? m('.ap-disclosure-label', m('span.ap-prompt-fallback', name), timelineLink)
    : timelineLink, subtitle);
}
function activitySeries(rows: Row[]): Map<number, (number | null)[]> {
  const byCapture = new Map<number, (number | null)[]>();
  for (const point of rows) {
    const id = number(point.capture_id);
    let series = byCapture.get(id);
    if (series === undefined) {
      series = new Array<number | null>(48).fill(null);
      byCapture.set(id, series);
    }
    series[number(point.bin)] = point.busy_fraction === null ? null : number(point.busy_fraction);
  }
  return byCapture;
}
const DELTA_KINDS: Record<string, DeltaKind> = {
  input_tokens: 'tokens', output_tokens: 'tokens', peak_context: 'tokens',
  tokens_per_s: 'rate', context_share: 'share', duration_ms: 'duration',
  model_busy_ms: 'duration', turns: 'count', responses: 'count', tools: 'count',
  subagents: 'count', peak_model_responses: 'count', incomplete: 'count',
  first_content_ms: 'duration', work_ms: 'duration', longest_ms: 'duration',
  calls: 'count', errors: 'count',
};
const DELTA_POLARITIES: Record<string, MetricPolarity> = {
  tokens_per_s: 'higher_is_better',
  duration_ms: 'lower_is_better',
  first_content_ms: 'lower_is_better',
  model_busy_ms: 'lower_is_better',
  peak_context: 'lower_is_better',
  context_share: 'lower_is_better',
  input_tokens: 'lower_is_better',
  output_tokens: 'lower_is_better',
  work_ms: 'lower_is_better',
  longest_ms: 'lower_is_better',
  errors: 'lower_is_better',
  incomplete: 'lower_is_better',
  turns: 'neutral',
  responses: 'neutral',
  tools: 'neutral',
  calls: 'neutral',
  subagents: 'neutral',
  peak_model_responses: 'neutral',
};

function sessionFact(label: string, contents: m.Children, title?: string): m.Children {
  return m('.ap-session-fact', {title}, m('.ap-label', label), m('.ap-session-fact__value', contents));
}
function answer(text: string): m.Children {return m(Callout, {icon: 'lightbulb', intent: Intent.Primary}, text);}

function harnessIcons(v: SqlValue | undefined): m.Children {
  return m('.ap-harness-icons', value(v).split(',').map(harness => {
    const id = harness.trim().toLowerCase().replace(/[ _]+/g, '-');
    const isClaudeCode = id === 'claude-code' || id === 'claude';
    const isCodex = id === 'codex' || id === 'codex-cli';
    const isMuse = id === 'muse' || id === 'muse-code';
    const name = id === 'pi' ? 'Pi' : isClaudeCode ? 'Claude Code' : isCodex ? 'Codex' : isMuse ? 'Muse Code' : harness;
    return m('span.ap-harness-icon', {role: 'img', 'aria-label': name, title: name},
      id === 'pi' ? m('svg', {viewBox: '0 0 800 800', 'aria-hidden': 'true'},
        m('path', {fill: '#F09082', d: 'M165.29 165.29H517.36V400H400V282.65H165.29Z'}),
        m('path', {fill: '#4E9ABF', d: 'M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z'}),
        m('path', {fill: '#F1BE58', d: 'M517.36 400H634.72V634.72H517.36Z'}))
        : isClaudeCode ? m('svg', {viewBox: '0 0 24 24', 'aria-hidden': 'true'},
          m('path', {fill: '#D97757', d: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z'}))
        : isCodex ? m('svg', {viewBox: '0 0 512 509.639', 'aria-hidden': 'true',
          'shape-rendering': 'geometricPrecision', 'text-rendering': 'geometricPrecision',
          'image-rendering': 'optimizeQuality', 'fill-rule': 'evenodd', 'clip-rule': 'evenodd'},
          m('path', {fill: 'currentColor', 'fill-rule': 'nonzero', d: 'M412.037 221.764a90.834 90.834 0 004.648-28.67 90.79 90.79 0 00-12.443-45.87c-16.37-28.496-46.738-46.089-79.605-46.089-6.466 0-12.943.683-19.264 2.04a90.765 90.765 0 00-67.881-30.515h-.576c-.059.002-.149.002-.216.002-39.807 0-75.108 25.686-87.346 63.554-25.626 5.239-47.748 21.31-60.682 44.03a91.873 91.873 0 00-12.407 46.077 91.833 91.833 0 0023.694 61.553 90.802 90.802 0 00-4.649 28.67 90.804 90.804 0 0012.442 45.87c16.369 28.504 46.74 46.087 79.61 46.087a91.81 91.81 0 0019.253-2.04 90.783 90.783 0 0067.887 30.516h.576l.234-.001c39.829 0 75.119-25.686 87.357-63.588 25.626-5.242 47.748-21.312 60.682-44.033a91.718 91.718 0 0012.383-46.035 91.83 91.83 0 00-23.693-61.553l-.004-.005zM275.102 413.161h-.094a68.146 68.146 0 01-43.611-15.8 56.936 56.936 0 002.155-1.221l72.54-41.901a11.799 11.799 0 005.962-10.251V241.651l30.661 17.704c.326.163.55.479.596.84v84.693c-.042 37.653-30.554 68.198-68.21 68.273h.001zm-146.689-62.649a68.128 68.128 0 01-9.152-34.085c0-3.904.341-7.817 1.005-11.663.539.323 1.48.897 2.155 1.285l72.54 41.901a11.832 11.832 0 0011.918-.002l88.563-51.137v35.408a1.1 1.1 0 01-.438.94l-73.33 42.339a68.43 68.43 0 01-34.11 9.12 68.359 68.359 0 01-59.15-34.11l-.001.004zm-19.083-158.36a68.044 68.044 0 0135.538-29.934c0 .625-.036 1.731-.036 2.5v83.801l-.001.07a11.79 11.79 0 005.954 10.242l88.564 51.13-30.661 17.704a1.096 1.096 0 01-1.034.093l-73.337-42.375a68.36 68.36 0 01-34.095-59.143 68.412 68.412 0 019.112-34.085l-.004-.003zm251.907 58.621l-88.563-51.137 30.661-17.697a1.097 1.097 0 011.034-.094l73.337 42.339c21.109 12.195 34.132 34.746 34.132 59.132 0 28.604-17.849 54.199-44.686 64.078v-86.308c.004-.032.004-.065.004-.096 0-4.219-2.261-8.119-5.919-10.217zm30.518-45.93c-.539-.331-1.48-.898-2.155-1.286l-72.54-41.901a11.842 11.842 0 00-5.958-1.611c-2.092 0-4.15.558-5.957 1.611l-88.564 51.137v-35.408l-.001-.061a1.1 1.1 0 01.44-.88l73.33-42.303a68.301 68.301 0 0134.108-9.129c37.704 0 68.281 30.577 68.281 68.281a68.69 68.69 0 01-.984 11.545v.005zm-191.843 63.109l-30.668-17.704a1.09 1.09 0 01-.596-.84v-84.692c.016-37.685 30.593-68.236 68.281-68.236a68.332 68.332 0 0143.689 15.804 63.09 63.09 0 00-2.155 1.222l-72.54 41.9a11.794 11.794 0 00-5.961 10.248v.068l-.05 102.23zm16.655-35.91l39.445-22.782 39.444 22.767v45.55l-39.444 22.767-39.445-22.767v-45.535z'}))
        : isMuse ? m('svg', {viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true'},
          m('path', {fill: '#0082FB', d: 'M5.21566 12.2946C5.21566 11.8137 5.03842 11.4863 4.6187 10.821C4.16268 10.0982 2.76322 8.00886 2.30627 7.32052C1.84933 6.63248 1.53546 6.29985 0.977897 6.29985C0.35448 6.30016 0 6.75834 0 7.24052C0 7.7227 0.286784 8.10179 0.607724 8.58028C1.08146 9.28661 2.68633 11.6646 3.18239 12.3899C2.70886 13.0637 1.2199 15.3465 0.587415 16.2838C0.265245 16.7616 0.000307708 17.0776 0.000307708 17.5435C0.000307708 18.0094 0.346172 18.4753 0.969589 18.4753C1.52716 18.4753 1.84963 18.1512 2.30658 17.4632C2.76353 16.7752 4.04729 14.7391 4.5067 14.0326C4.97072 13.2307 5.21566 12.755 5.21566 12.2946Z'}),
          m('path', {fill: 'currentColor', d: 'M20.4257 9.80188C20.4586 8.7849 19.8844 8.40765 19.2939 8.40765C18.6213 8.40765 18.1458 8.86706 17.6864 9.58864C17.1462 10.4107 15.8154 12.7717 15.1032 14.0463C15.1791 13.2078 15.2945 11.9481 15.3571 11.3438C15.5048 9.94958 15.6196 8.62089 15.6196 7.86639C15.6196 6.91496 15.2094 6.32447 14.4715 6.32447C13.8973 6.32447 13.4545 6.60325 13.0117 7.32513C12.6674 7.86639 11.5027 9.86742 10.3873 12.1146C10.2982 12.3058 9.77366 13.3178 9.54375 13.7604C9.64787 13.0767 9.87707 11.5401 10.0211 10.3367C10.2257 8.76767 10.3894 7.59038 10.3894 6.7211C10.3894 5.85183 9.87157 5.38965 9.11615 5.38965C8.51089 5.38965 8.01701 5.70628 7.44991 6.29831C6.94803 6.82265 6.37077 7.57899 5.87413 8.29011C5.38211 8.94614 5.28056 9.27231 5.28056 9.64095C5.28056 9.89942 5.3898 10.1388 5.56704 10.3096C5.71689 10.4536 5.93198 10.5687 6.18092 10.5687C6.59694 10.5687 6.90465 10.3745 7.26559 9.86619C7.60101 9.41602 8.08193 8.66187 8.39719 8.15669C8.1684 9.58196 7.65514 12.7857 7.56622 13.3941C7.30375 15.0508 7.15635 16.2567 7.15635 17.077C7.15635 17.8974 7.50068 18.4789 8.23887 18.4789C8.97706 18.4789 9.50171 17.9377 9.94481 17.1995C10.5516 16.1662 11.4209 14.411 11.9295 13.3614C12.4253 12.345 13.2398 10.6446 13.608 9.87466C13.3904 11.5818 12.7855 16.4113 12.7991 17.2324C12.8154 17.9869 13.1108 18.4789 13.8161 18.4789C14.5214 18.4789 14.8331 18.118 15.4891 17.0684C16.1741 16.0044 17.6799 13.28 18.4014 11.9635C18.3308 12.6067 18.2304 13.5722 18.1462 14.5754C18.0643 15.4446 17.9985 16.4124 18.0151 16.9373C18.0314 17.4623 18.1628 17.8888 18.4416 18.1839C18.704 18.4626 19.0813 18.6103 19.5404 18.6103C20.0601 18.6103 20.4097 18.4626 20.7543 18.1839C21.0331 17.9706 21.3229 17.6469 21.7282 17.1352C22.1581 16.593 22.8713 15.5489 23.231 14.9197C23.5907 14.2904 24 13.5901 24 13.0217C24 12.4534 23.6624 12.1109 23.1507 12.1109C22.5547 12.1109 22.2307 12.5743 21.9027 13.1156C21.5475 13.7029 20.8536 14.8291 20.0511 16.0097C20.1505 14.5349 20.3634 11.306 20.4257 9.80188Z'}))
        : m(Icon, {icon: harness === 'Not recorded' ? 'help_outline' : 'terminal'}));
  }));
}

function modelIdentity(row: Row): m.Children {
  // Keep provider/model pairs intact when a capture includes different agents
  // or changes configuration. Separate concatenated lists lose that association.
  const identities: {provider: SqlValue; model: SqlValue}[] = typeof row.model_identities === 'string'
    ? JSON.parse(row.model_identities) : [{provider: row.provider ?? null, model: row.model ?? null}];
  return m('.ap-model-identities', identities.map(identity => {
    const model = value(identity.model);
    const provider = value(identity.provider);
    // Keep the exact model ID for grouping and inspection; omit Claude's
    // dated snapshot suffix from the visible label.
    const label = modelDisplayName(model);
    return m('.ap-model-identity', {title: `${provider} / ${model}`},
      m('span.ap-model-name', label),
      provider !== 'Not recorded' && m('span.ap-model-provider', provider));
  }));
}

function profileDisplayLabel(row: Row): string {
  const capture = typeof row.capture === 'string' ? row.capture.trim() : '';
  const recordedId = typeof row.recorded_id === 'string' ? row.recorded_id : '';
  if (capture && capture !== 'Legacy capture' && (!recordedId || !recordedId.startsWith(capture))) {
    return capture;
  }
  return sessionExcerpt(row.prompt_text, row.session);
}

/** One profile in the Profile dropdown: harness icon, profile index +
 * label/excerpt, any session labels, model, subagent count, and duration. */
function profilePickerOption(row: Row, index: number): {description: string; content: m.Children} {
  const name = profileDisplayLabel(row);
  const labels = sessionLabels(row);
  const model = modelDisplayName(value(row.model));
  const subagents = number(row.subagents);
  const label = `Profile ${index + 1} · ${name}`;
  const details = [
    ...labels,
    subagents > 0 ? `${subagents} subagent${subagents === 1 ? '' : 's'}` : undefined,
    duration(row.duration_ms),
  ].filter(Boolean).join(' · ');
  const description = [value(row.harness), label, model, details]
    .filter(part => part && part !== 'Not recorded').join(' · ');
  return {
    description,
    content: m('span.ap-profile-option', harnessIcons(row.harness),
      m('span.ap-profile-option-text', label,
        model !== 'Not recorded' && [' · ', m('span.ap-profile-option-model', model)],
        details && [' · ', m('span.ap-profile-option-details', details)])),
  };
}

export class Overview implements m.ClassComponent<Attrs> {
  private tab: Tab = 'Summary';
  private customTabKey: string | undefined;
  private lastSubpage: string | undefined;
  private trace?: Trace;
  private loadTurns?: () => Promise<unknown>;
  private disposed = false;
  private profiles?: Row[];
  private readonly detailRows = new Map<string, Promise<Row[]>>();
  private readonly preparedProfiles = new Map<number | undefined, {steps: ProfileLoadStep[]; totalMs: number}>();
  private loading = true;
  private loadGeneration = 0;
  private loadStartedAt = 0;
  private totalLoadMs?: number;
  private progressTimer?: ReturnType<typeof setInterval>;
  private loadSteps: ProfileLoadStep[] = [];
  private linkedReady: Promise<unknown> = Promise.resolve();
  private readonly linkedSpans: LinkedSpan[] = [];
  private selectedSpanId?: number;
  private inferenceMessageId?: number;
  private profilesError?: string;
  private selectedProfileId?: number;
  private profilePickerOpen = false;
  private profilePickerTrigger?: HTMLButtonElement;
  private baselineCaptureId: number | undefined;
  private deltaMode: DeltaMode = 'both';
  private data: Partial<Record<Section, State>> = {};
  private readonly profileCaches = new Map<number | 'all', {loader: OverviewLoader<Row>; data: Partial<Record<Section, State>>}>();
  private readonly expandedSessions = new Set<number>();
  private readonly expandedScripts = new Set<number>();
  private readonly tableSorts = new Map<string, TableSortState>();
  private readonly showAllTables = new Set<string>();
  private loader?: OverviewLoader<Row>;

  oninit({attrs}: m.Vnode<Attrs>) {
    this.trace = attrs.trace;
    this.loadTurns = attrs.loadTurns;
    const spans = attrs.trace.plugins.getPlugin(PyTorchProfilerPlugin).spans;
    this.loadStartedAt = performance.now();
    this.loadSteps = [{
      id: 'discover', label: 'Discovering profiles and linked inference',
      detail: 'Finding agent captures and matching their requests to profiler recordings',
      status: 'running', startedAtMs: this.loadStartedAt,
    }];
    if (spans.length) {
      this.linkedReady = this.readRows(LINKED_SPANS_QUERY).then(rows => {
        if (this.disposed) return;
        for (const coverage of rows) {
          const span = spans.find(candidate => candidate.id === number(coverage.span_id));
          if (span) this.linkedSpans.push({root: number(coverage.root_capture_id), span, coverage});
        }
      }).catch(() => {
        // Optional inference data must not block the agent profile.
      });
    }
    const initialSubpage = overviewSubpage(attrs.trace, attrs.subpage);
    this.lastSubpage = initialSubpage;
    const initial = tabFromSubpage(initialSubpage);
    if (initial !== undefined) this.tab = initial;
    const initialCustom = customTabKeyFromSubpage(initialSubpage);
    if (initialCustom !== undefined) this.customTabKey = initialCustom;
    this.progressTimer = setInterval(() => {if (this.loading) m.redraw();}, 200);
    void this.readRows(PROFILES_QUERY).then(async (rows) => {
      await this.linkedReady;
      if (this.disposed) return;
      this.profiles = rows;
      const firstProfile = rows[0];
      this.loadSteps[0] = {...this.loadSteps[0]!, status: 'done', durationMs: performance.now() - this.loadStartedAt};
      this.selectProfile(firstProfile !== undefined ? number(firstProfile.capture_id) : undefined);
      m.redraw();
    }).catch((error) => {
      if (this.disposed) return;
      this.profilesError = String(error);
      this.profiles = [];
      this.loadSteps[0] = {...this.loadSteps[0]!, status: 'failed', durationMs: performance.now() - this.loadStartedAt};
      this.selectProfile(undefined);
      m.redraw();
    });
  }

  onremove() {
    this.disposed = true;
    clearInterval(this.progressTimer);
    for (const entry of this.profileCaches.values()) entry.loader.dispose();
    this.profileCaches.clear();
    this.detailRows.clear();
  }

  private async readRows(sql: string): Promise<Row[]> {
    const result = await this.trace!.engine.query(sql);
    const rows: Row[] = [];
    for (const it = result.iter({}); it.valid(); it.next()) {
      rows.push(Object.fromEntries(result.columns().map(c => [c, it.get(c)])));
    }
    return rows;
  }

  private readDetails(sql: string): Promise<Row[]> {
    let task = this.detailRows.get(sql);
    if (!task) {
      task = this.readRows(sql).catch(error => {
        this.detailRows.delete(sql);
        throw error;
      });
      this.detailRows.set(sql, task);
    }
    return task;
  }

  private async warmStages(rows: Row[]) {
    const ids = new Set(rows.filter(row => row.step_id != null).map(row => number(row.step_id)));
    await Promise.allSettled([...ids].map(id => this.readDetails(inferenceStagesQuery(id))));
  }

  private async prepareProfile(profileId: number | undefined, loader: OverviewLoader<Row>) {
    const generation = ++this.loadGeneration;
    const prepared = this.preparedProfiles.get(profileId);
    this.loading = prepared === undefined;
    if (prepared) {
      this.loadSteps = prepared.steps;
      this.totalLoadMs = prepared.totalMs;
      return;
    }
    const current = () => !this.disposed && generation === this.loadGeneration;
    const spans = this.linkedSpans.filter(item => item.root === profileId);
    const overview = {id: 'overview', label: 'Preparing overview tabs',
      detail: 'Loading Summary, Turns, Tools, Context and Sessions'};
    const turns = {id: 'turns', label: 'Preparing turn timelines',
      detail: 'Collecting events and request matches for the first page of turns'};
    const linked = spans.map(({span}, index) => ({
      window: {id: `span-${span.id}`, label: 'Preparing linked inference window',
        detail: `Loading profiler recording ${index + 1} of ${spans.length} and its linked batches`},
      stages: {id: `stages-${span.id}`, label: 'Preparing linked inference steps',
        detail: `Loading stage and kernel details for the first page of recording ${index + 1}`},
    }));
    const responses = {id: 'responses', label: 'Preparing response steps',
      detail: 'Loading prefill, decode, and stage details for linked model responses'};
    this.loadSteps.push(...[overview, turns, ...linked.flatMap(({window, stages}) => [window, stages]),
      ...(linked.length ? [responses] : [])].map(step => ({...step, status: 'pending' as const})));

    const phase = async (
      id: string,
      run: (updateDetails: (details: ReadonlyArray<ProfileLoadStep>) => void) => Promise<unknown>,
    ) => {
      if (!current()) return;
      const index = this.loadSteps.findIndex(step => step.id === id);
      if (index === -1) return;
      const start = performance.now();
      this.loadSteps[index] = {...this.loadSteps[index]!, status: 'running', startedAtMs: start};
      m.redraw();
      let status: ProfileLoadStep['status'] = 'done';
      try {
        await run(substeps => {
          if (!current()) return;
          this.loadSteps[index] = {...this.loadSteps[index]!, substeps};
          m.redraw();
        });
      } catch (error) {
        status = 'failed';
        throw error;
      } finally {
        if (current()) {
          this.loadSteps[index] = {...this.loadSteps[index]!, status, durationMs: performance.now() - start};
        }
      }
    };

    try {
      await phase(overview.id, () => loader.preload());
      await phase(turns.id, async () => {
        const rows = loader.data.turns?.rows ?? [];
        // Bound queued work so a profile switch doesn't monopolize the engine.
        for (let i = 0; current() && i < rows.length; i += 16) {
          await Promise.all(rows.slice(i, i + 16).map(row => loader.openTurn(number(row.prompt_id))));
        }
      });
      if (profileId !== undefined) {
        for (const [index, {span}] of spans.entries()) {
          if (!current()) return;
          let windowRows: Row[] | undefined;
          await phase(linked[index]!.window.id, async updateDetails => {
            let querySteps: ReadonlyArray<ProfileLoadStep> = [];
            let waterfall: ProfileLoadStep | undefined;
            const start = performance.now();
            let windowStep: ProfileLoadStep = {
              id: 'window', label: 'Linked batches and stage totals',
              detail: 'Finding recorded batches for matching requests in this profile',
              status: 'running', startedAtMs: start,
            };
            const showDetails = () => updateDetails([windowStep, ...querySteps, ...(waterfall ? [waterfall] : [])]);
            showDetails();
            const finishWindow = (status: 'done' | 'failed', rows?: number) => {
              windowStep = {...windowStep, status, rows, durationMs: performance.now() - start};
              showDetails();
            };
            await Promise.allSettled([
              this.readDetails(inferenceWindowQuery(profileId, span.id)).then(rows => {
                windowRows = rows;
                finishWindow('done', rows.length);
              }, () => finishWindow('failed')),
              preloadProfilerSpan(this.trace!, span, {
                onQueryProgress: progress => {
                  querySteps = progress.steps;
                  showDetails();
                },
                onWaterfallProgress: step => {
                  waterfall = step;
                  showDetails();
                },
              }).catch(() => {
                // A failed profiler query must not leave a running row in the history.
                querySteps = querySteps.map(step => step.status === 'running'
                  ? {...step, status: 'failed'}
                  : step.status === 'pending' ? {...step, status: 'skipped'} : step);
                showDetails();
              }),
            ]);
          });
          await phase(linked[index]!.stages.id, async () => {
            const ids = new Set<number>();
            await this.warmStages((windowRows ?? []).filter(row => {
              const id = number(row.step_id);
              if (ids.has(id) || ids.size >= INFERENCE_PAGE_SIZE) return false;
              ids.add(id);
              return true;
            }));
          });
        }
        if (spans.length) await phase(responses.id, async () => {
          for (const detail of loader.turnDetails.values()) {
            if (!current()) return;
            for (const row of detail.rows ?? []) {
              if (!current()) return;
              if (row.inference_steps == null) continue;
              const steps = await this.readDetails(inferenceStepsQuery(number(row.id), 0)).catch(() => []);
              if (current()) await this.warmStages(steps);
            }
          }
        });
      }
    } catch (error) {
      if (current()) {
        this.profilesError = String(error);
        this.loadSteps = this.loadSteps.map(step => step.status === 'pending' ? {...step, status: 'skipped'} : step);
      }
    } finally {
      if (current()) {
        this.totalLoadMs = performance.now() - this.loadStartedAt;
        this.preparedProfiles.set(profileId, {steps: this.loadSteps, totalMs: this.totalLoadMs});
        this.loading = false;
        m.redraw();
      }
    }
  }

  private renderLoadProgress(): m.Children {
    const index = this.loadSteps.findIndex(step => step.status === 'running');
    const phase = this.loadSteps[index];
    const active = phase?.substeps?.filter(step => step.status === 'running').at(-1) ?? phase;
    const discovering = phase?.id === 'discover';
    return m('.ap-content.ap-loading-profile', renderProfileLoadProgress({
      title: discovering ? 'Loading profiles…' : 'Loading profile…',
      className: 'ap-card',
      elapsedMs: performance.now() - this.loadStartedAt,
      active,
      steps: discovering ? undefined : this.loadSteps,
      position: discovering || index < 0 ? undefined : {
        current: index + 1,
        completed: this.loadSteps.filter(step => step.status === 'done' || step.status === 'skipped').length,
        total: this.loadSteps.length,
      },
    }));
  }

  private ensureProfileCache(profileId: number | undefined): {loader: OverviewLoader<Row>; data: Partial<Record<Section, State>>} {
    const cacheKey: number | 'all' = profileId ?? 'all';
    let entry = this.profileCaches.get(cacheKey);
    if (entry === undefined) {
      const data: Partial<Record<Section, State>> = {};
      const ensureTurns = this.loadTurns!;
      const loader: OverviewLoader<Row> = new OverviewLoader<Row>(async key => {
        if (key === 'turns' || key === 'turn_unassigned' || key === 'system_turns') await ensureTurns();
        return this.readRows(overviewQueryFor(key, profileId));
      }, () => {if (!this.loading) m.redraw();}, data, {
        details: async id => {
          await ensureTurns();
          const events = await this.readRows(turnEventsQuery(id));
          if (!number(events[0]?.has_inference)) return events;
          // Keep turn navigation available even if optional server data fails.
          const matches = await this.readRows(turnInferenceQuery(id)).catch(() => []);
          const byResponse = new Map(matches.map(row => [number(row.message_id), row]));
          for (const event of events) {
            const match = byResponse.get(number(event.id));
            if (!match) continue;
            event.inference_steps = match.recorded_steps ?? null;
            event.inference_prefill = match.prefill_steps ?? null;
            event.inference_decode = match.decode_steps ?? null;
            event.inference_prompt_tokens = match.prompt_tokens ?? null;
            event.inference_completion_tokens = match.completion_tokens ?? null;
            const ids = new Set(value(match.span_ids).split(',').map(Number));
            const labels = this.linkedSpans.filter(({span}) => ids.has(span.id))
              .flatMap(({span}) => span.acceleratorLabels ?? []);
            event.inference_devices = JSON.stringify([...new Set(labels)]);
            event.inference_span_ids = match.span_ids ?? null;
          }
          return events;
        },
        page: async offset => {
          await ensureTurns();
          const rows = await this.readRows(turnsPageQuery(offset, profileId));
          for (let i = 0; !this.disposed && i < rows.length; i += 16) {
            await Promise.all(rows.slice(i, i + 16).map(row => loader.openTurn(number(row.prompt_id))));
          }
          return rows;
        },
      });
      entry = {loader, data};
      this.profileCaches.set(cacheKey, entry);
    }
    return entry;
  }

  private baselineCacheData(): Partial<Record<Section, State>> | undefined {
    if (this.baselineCaptureId === undefined || this.baselineCaptureId === this.selectedProfileId) {
      return undefined;
    }
    const entry = this.ensureProfileCache(this.baselineCaptureId);
    if (this.tab === 'Summary' || this.tab === 'Turns' || this.tab === 'Tools' || this.tab === 'Context') {
      entry.loader.open(this.tab);
    }
    return entry.data;
  }

  private selectProfile(profileId: number | undefined): void {
    if (this.selectedProfileId !== profileId) {
      if (this.selectedProfileId !== undefined && this.tab === 'Inference' &&
          !this.linkedSpans.some(item => item.root === profileId)) {
        this.selectTab('Summary');
      }
      this.selectedSpanId = undefined;
      this.inferenceMessageId = undefined;
      this.expandedSessions.clear();
      this.expandedScripts.clear();
      this.tableSorts.clear();
      this.showAllTables.clear();
    }
    this.selectedProfileId = profileId;
    const entry = this.ensureProfileCache(profileId);
    this.loader = entry.loader;
    this.data = entry.data;
    if (this.loadGeneration > 0) {
      this.loadSteps = [];
      this.totalLoadMs = undefined;
      this.loadStartedAt = performance.now();
    }
    void this.prepareProfile(profileId, entry.loader);
  }

  private selectInference(key = 'summary', spanId?: number, messageId?: number) {
    if (!this.trace) return;
    if (spanId !== undefined) this.selectedSpanId = spanId;
    this.inferenceMessageId = messageId;
    this.tab = 'Inference';
    this.customTabKey = undefined;
    navigate(this.trace, key === 'summary' ? '/agentprof/inference' : '/agentprof/inference/' + key);
  }

  private selectTab(tab: Tab) {
    const changed = this.tab !== tab || this.customTabKey !== undefined;
    if (tab !== 'Inference') this.inferenceMessageId = undefined;
    this.tab = tab;
    this.customTabKey = undefined;
    this.loader?.open(tab);
    if (this.trace && changed) {
      navigate(this.trace, `/agentprof/${tab.toLowerCase()}`);
    }
  }

  private selectCustomTab(key: string): void {
    if (this.trace === undefined) return;
    if (getCustomTabStore(this.trace).getTabByKey(key) === undefined) return;
    this.customTabKey = key;
    navigate(this.trace, `/agentprof/${key}`);
  }

  private closeCustomTab(trace: Trace, tab: CustomTabState): void {
    getCustomTabStore(trace).removeTab(tab.id);
    if (this.customTabKey === tab.key) {
      this.customTabKey = undefined;
      this.tab = 'Summary';
      this.loader?.open('Summary');
      navigate(trace, '/agentprof/summary');
    }
  }

  private isBaseline(row: Row): boolean {
    return this.baselineCaptureId !== undefined &&
      row.capture_id !== null && row.capture_id !== undefined &&
      number(row.capture_id) === this.baselineCaptureId;
  }

  /** Look up the pinned baseline profile from the trace's profile list (so
   * baseline deltas stay available while viewing a different profile). */
  private baselineRowFor(rows?: Row[]): Row | undefined {
    if (this.baselineCaptureId === undefined) return undefined;
    const fromProfiles = this.profiles?.find(row => number(row.capture_id) === this.baselineCaptureId);
    if (fromProfiles !== undefined) return fromProfiles;
    return rows?.find(row => number(row.capture_id) === this.baselineCaptureId &&
      (row.root_capture_id === undefined || number(row.root_capture_id) === this.baselineCaptureId));
  }

  private deltaSpan(row: Row, key: string, baselineRow?: Row): m.Children {
    if (baselineRow === undefined || this.deltaMode === 'off' || this.isBaseline(row)) return undefined;
    const kind = DELTA_KINDS[key];
    if (kind === undefined) return undefined;
    if (key === 'context_share') {
      if (row[key] === null || row[key] === undefined || baselineRow[key] === null || baselineRow[key] === undefined) return undefined;
      const window = number(row.context_window_tokens), baseWindow = number(baselineRow.context_window_tokens);
      if (!(window > 0) || !(baseWindow > 0)) return undefined;
      if (window !== baseWindow) return m('span.ap-delta', {
        title: 'Context windows differ between these sessions, so context share is not compared; peak context tokens are.',
      }, 'different windows');
    }
    const polarity = DELTA_POLARITIES[key] ?? 'neutral';
    const info = deltaInfo(row[key], baselineRow[key], kind, this.deltaMode, polarity);
    const baselineTitle = kind === 'duration' ? `Baseline value: ${duration(baselineRow[key])}`
      : kind === 'share' ? `Baseline value: ${(number(baselineRow[key]) * 100).toFixed(1)}%`
      : kind === 'tokens' ? `Baseline value: ${tokens(baselineRow[key])}`
      : `Baseline value: ${value(baselineRow[key])}`;
    return renderDelta(info, baselineTitle);
  }

  private differsBadge(row: Row, baselineRow?: Row): m.Children {
    if (baselineRow === undefined || this.isBaseline(row)) return undefined;
    const differs = ['harness', 'model', 'effort'].filter(key => value(row[key]) !== value(baselineRow[key]));
    if (differs.length === 0) return undefined;
    return m('span.ap-differs-badge', {
      title: `Baseline ${differs.map(key => `${key}: ${value(baselineRow[key])}`).join(' · ')}`,
    }, 'differs');
  }

  private baselineBar(): m.Children {
    if (this.baselineCaptureId === undefined) return undefined;
    const row = this.baselineRowFor(this.data.runs?.rows) ?? this.baselineRowFor(this.data.sessions?.rows);
    const viewingBaseline = this.selectedProfileId !== undefined && this.selectedProfileId === this.baselineCaptureId;
    const modes: [DeltaMode, string][] = [['both', '± + %'], ['percent', '%'], ['off', 'Off']];
    return m('.ap-baseline-bar', {role: 'status'},
      m('span.ap-baseline-bar__label',
        m('span.ap-baseline-bar__swatch', {'aria-hidden': 'true', title: 'Green bars mark baseline values'}),
        viewingBaseline ? 'Baseline profile: ' : 'Comparing against baseline: ',
        row && m('span.ap-baseline-bar__icon', harnessIcons(row.harness)),
        m('strong', row ? profileDisplayLabel(row) : `profile ${this.baselineCaptureId}`),
        row && m('span.ap-muted', ` · ${value(row.harness)} · ${value(row.model)}`)),
      m('span.ap-baseline-bar__modes', m('span.ap-label', 'Deltas'), modes.map(([mode, label]) =>
        m(Button, {label, compact: true, 'aria-pressed': String(this.deltaMode === mode),
          variant: this.deltaMode === mode ? ButtonVariant.Filled : ButtonVariant.Minimal,
          onclick: () => {this.deltaMode = mode;}}))),
      m(Button, {label: 'Clear baseline', icon: 'bookmark_remove', compact: true,
        variant: ButtonVariant.Minimal, onclick: () => {this.baselineCaptureId = undefined;}}));
  }

  private renderProfilePicker(profiles: Row[], selected: Row): m.Children {
    const selectedIndex = profiles.findIndex(row => number(row.capture_id) === number(selected.capture_id));
    const current = profilePickerOption(selected, Math.max(0, selectedIndex));
    return m('.ap-profile-picker',
      m(Popup, {
        className: 'pf-popup-menu ap-profile-menu',
        position: PopupPosition.BottomStart,
        showArrow: false,
        fitContent: true,
        onChange: (open) => {
          this.profilePickerOpen = open;
          if (!open) this.profilePickerTrigger?.focus();
        },
        trigger: m(MenuItem, {
          'id': 'agentprof-profile',
          'className': 'ap-profile-trigger',
          'label': current.content,
          'title': current.description,
          'aria-label': current.description,
          'aria-expanded': String(this.profilePickerOpen),
          'aria-haspopup': 'menu',
          'rightIcon': 'expand_more',
          'closePopupOnClick': false,
          'oncreate': ({dom}) => {this.profilePickerTrigger = dom as HTMLButtonElement;},
          'onremove': () => {this.profilePickerOpen = false; this.profilePickerTrigger = undefined;},
          'onkeydown': (e: KeyboardEvent) => {
            if (!this.profilePickerOpen && e.key === 'ArrowDown') {
              e.preventDefault();
              this.profilePickerTrigger?.click();
            }
          },
        }),
      },
      this.profilePickerOpen && m(Menu, {
        'role': 'menu',
        'aria-label': 'Profiles',
        'onkeydown': (e: KeyboardEvent) => {
          if (e.key === 'Tab') {
            this.profilePickerTrigger?.click();
            return;
          }
          const item = e.target as HTMLButtonElement;
          const menu = e.currentTarget as HTMLElement;
          let next: Element | null;
          switch (e.key) {
            case 'Home': next = menu.firstElementChild; break;
            case 'End': next = menu.lastElementChild; break;
            case 'ArrowDown': next = item.nextElementSibling ?? menu.firstElementChild; break;
            case 'ArrowUp': next = item.previousElementSibling ?? menu.lastElementChild; break;
            default: return;
          }
          if (next instanceof HTMLButtonElement) {e.preventDefault(); next.focus();}
        },
      },
      profiles.map((candidate, index) => {
        const option = profilePickerOption(candidate, index);
        const candidateId = number(candidate.capture_id);
        const isCurrent = candidateId === number(selected.capture_id);
        return m(MenuItem, {
          'key': candidateId,
          'label': option.content,
          'title': option.description,
          'aria-label': option.description,
          'role': 'menuitemradio',
          'aria-checked': String(isCurrent),
          'tabindex': -1,
          'active': isCurrent,
          'rightIcon': isCurrent ? 'check' : undefined,
          'className': 'ap-profile-item',
          'oncreate': ({dom}) => {if (isCurrent) (dom as HTMLButtonElement).focus();},
          'onclick': () => {if (!isCurrent) this.selectProfile(candidateId);},
        });
      }))),
      m('span.ap-profile-count', `${profiles.length} profile${profiles.length === 1 ? '' : 's'}`));
  }

  /** Toggle a table's sort: clicking the active column reverses direction;
   * a new column sorts text ascending and numbers descending. No state means
   * the query order. */
  private toggleTableSort(id: string, column: string, rows: Row[]): void {
    const current = this.tableSorts.get(id);
    if (current?.column === column) {
      this.tableSorts.set(id, {column, direction: current.direction === 'desc' ? 'asc' : 'desc'});
      return;
    }
    const numeric = rows.some(row => {
      const v = tableSortText(row, column);
      return v !== null && v !== undefined && (typeof v === 'number' || typeof v === 'bigint');
    }) && !rows.some(row => {
      const v = tableSortText(row, column);
      return typeof v === 'string' && v !== '';
    });
    this.tableSorts.set(id, {column, direction: numeric ? 'desc' : 'asc'});
  }

  private sortedTableRows(rows: Row[], id: string): Row[] {
    const state = this.tableSorts.get(id);
    if (state === undefined) return rows;
    const dir = state.direction === 'asc' ? 1 : -1;
    return rows.map((row, index) => ({row, index}))
      .sort((a, b) => compareSortValues(tableSortText(a.row, state.column), tableSortText(b.row, state.column), dir) || a.index - b.index)
      .map(({row}) => row);
  }

  private sortableHeader(id: string, key: string, label: string, rows: Row[], title?: string, className?: string): m.Children {
    const state = this.tableSorts.get(id);
    const active = state?.column === key;
    return m('th.ap-sortable', {
      className: [className, active ? 'ap-sortable--active' : undefined].filter(Boolean).join(' ') || undefined,
      'aria-sort': active ? (state.direction === 'asc' ? 'ascending' : 'descending') : 'none',
      tabindex: 0,
      title: title ?? `Sort by ${label.toLowerCase()}`,
      onclick: () => this.toggleTableSort(id, key, rows),
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {e.preventDefault(); this.toggleTableSort(id, key, rows);}
      },
    }, m('span.ap-sortable__label', label));
  }

  /** Show-all state for capped tables: the first `limit` rows render by
   * default and a button reveals the rest of the loaded rows. */
  private showAllButton(id: string, limit: number, total: number, noun: string): m.Children {
    if (total <= limit) return undefined;
    const showingAll = this.showAllTables.has(id);
    return m('.ap-show-all', m(Button, {
      label: showingAll ? `Show top ${limit} ${noun}` : `Show all ${total} ${noun}`,
      variant: ButtonVariant.Minimal,
      onclick: () => {
        if (showingAll) this.showAllTables.delete(id); else this.showAllTables.add(id);
      },
    }));
  }

  private section(key: Section, render: (rows: Row[]) => m.Children, allowEmpty = false): m.Children {
    const state = this.data[key];
    if (state?.error) return m('.ap-error', {role: 'alert'}, `Could not read this section: ${state.error}`,
      (key === 'turns' || key === 'turn_unassigned') && m(Button, {
        label: 'Retry turns', onclick: () => this.loader?.retryTurns(),
      }));
    if (!state?.rows) return m('.ap-muted', {role: 'status'}, 'Reading the trace…');
    if (!allowEmpty && state.rows.length === 0) return m('.ap-muted', 'Not recorded in this trace.');
    return render(state.rows);
  }

  private context(trace: Trace, baselineData?: Partial<Record<Section, State>>): m.Children {
    const baseline = baselineData && (baselineData.context_latest?.rows || baselineData.context_snapshots?.rows ||
      baselineData.context_history?.rows) ? {
        latest: baselineData.context_latest?.rows ?? [],
        snapshots: baselineData.context_snapshots?.rows ?? [],
        history: baselineData.context_history?.rows ?? [],
        compactions: baselineData.context_compactions?.rows ?? [],
      } : undefined;
    return this.section('context_latest', latest => this.section('context_snapshots', snapshots =>
      this.section('context_changes', changes => this.section('context_history', history =>
        this.section('context_compactions', compactions =>
          m(ContextView, {
            trace, latest, snapshots, changes, history, compactions,
            detailed: true, baseline, deltaMode: this.deltaMode,
          }), true), true), true), true), true);
  }

  private card(title: string, description: string, body: m.Children, tab?: Tab): m.Children {
    return m(Card, {className: 'ap-card'},
      m('.ap-card-header', m('h2', title), tab && m(Button, {
        label: `Explore ${tab.toLowerCase()}`, rightIcon: 'arrow_forward',
        variant: ButtonVariant.Minimal, onclick: () => this.selectTab(tab),
      })),
      m('p.ap-muted', description), body);
  }

  private scriptTable(rows: Row[], children: Row[], trace: Trace): m.Children {
    const ordered = this.sortedTableRows(rows, 'scripts');
    const visible = this.showAllTables.has('scripts') ? ordered : ordered.slice(0, 100);
    const tableNode = m('.ap-table-scroll', m('table.ap-script-table',
      m('thead', m('tr', [
        m('th', {'aria-label': 'Expand script'}),
        this.sortableHeader('scripts', 'script', 'Script', ordered),
        m('th', 'Description'),
        this.sortableHeader('scripts', 'duration_ms', 'Wall time', ordered),
        this.sortableHeader('scripts', 'calls', 'Nested calls', ordered),
        this.sortableHeader('scripts', 'status', 'Status', ordered),
      ])),
      m('tbody', visible.map(row => {
        const id = number(row.id);
        const expanded = this.expandedScripts.has(id);
        const toggle = () => expanded ? this.expandedScripts.delete(id) : this.expandedScripts.add(id);
        const canExpand = number(row.calls) > 0;
        return [m('tr.ap-script-row', canExpand ? disclosureRow(expanded, toggle) : {},
          m('td', canExpand && disclosureToggle(expanded, `${expanded ? 'Collapse' : 'Expand'} script`, toggle)),
          m('td', {'data-label': 'Script'}, m('.ap-disclosure-label',
            m('span.ap-disclosure-text', value(row.script)),
            m(Button, {icon: 'open_in_new', compact: true, className: 'ap-table-link',
            'aria-label': 'Open script in timeline',
            variant: ButtonVariant.Minimal, onclick: (event: MouseEvent) => {
              event.stopPropagation(); navigate(trace, '/viewer');
              trace.selection.selectSqlEvent('slice', id, {scrollToSelection: true});
            }}))),
          m('td.ap-description-cell', {'data-label': 'Description'}, invocationDescription(row)),
          m('td', {'data-label': 'Wall time'}, duration(row.duration_ms)),
          m('td', {'data-label': 'Nested calls'}, value(row.calls)),
          m('td', {'data-label': 'Status'}, number(row.incomplete) ? 'Incomplete' :
            row.is_error === null ? 'Not recorded' : number(row.is_error) ? 'Error' : 'Complete')),
          canExpand && expanded && m('tr.ap-script-expanded', m('td', {colspan: 6},
            this.table(children.filter(child => number(child.script_id) === id), [
              ['tool', 'Call'], ['description', 'Description'], ['duration_ms', 'Observed duration'], ['is_error', 'Error'],
              ['incomplete', 'Incomplete'],
            ], trace, true, undefined, undefined, `script-children-${id}`))),
        ];
      })),
    ));
    return [tableNode, this.showAllButton('scripts', 100, ordered.length, 'scripts')];
  }

  private table(rows: Row[], columns: [string, string][], trace?: Trace, clockAligned = true,
                seriesByCapture?: Map<number, (number | null)[]>, baselineRow?: Row, sortId?: string, limit?: number, noun = 'rows',
                baselineByKey?: {key: string; rows: Map<string, Row>},
                workTotals?: {current: number; baseline?: number}): m.Children {
    const ordered = sortId === undefined ? rows : this.sortedTableRows(rows, sortId);
    const visible = limit === undefined || sortId === undefined || this.showAllTables.has(sortId)
      ? ordered : ordered.slice(0, limit);
    const rateSource = baselineRow !== undefined ? [...ordered, baselineRow] : ordered;
    const rates = columns.some(([key]) => key === 'tokens_per_s') ? rateSource
      .map(row => row.tokens_per_s).filter(rate => rate !== null && rate !== undefined)
      .map(rate => Number(rate)).filter(rate => Number.isFinite(rate) && rate >= 0) : [];
    const fastestRate = rates.length > 1 && Math.max(...rates) > 0 ? Math.max(...rates) : undefined;
    const cellClass = (key: string) => key === 'model' ? 'ap-model-cell' :
      key === 'prompt_text' ? 'ap-prompt-cell' : key === 'description' || key === 'output' ? 'ap-description-cell' : undefined;
    const rowBaseline = (row: Row): Row | undefined => {
      if (baselineByKey !== undefined) {
        const raw = value(row[baselineByKey.key]);
        return baselineByKey.rows.get(raw) ?? baselineByKey.rows.get(raw.toLowerCase());
      }
      return baselineRow;
    };
    const tableNode = m('.ap-table-scroll', m('table', {
      className: columns.some(([key]) => key === 'description')
        ? ['ap-invocation-table',
          columns.some(([key]) => key === 'child_processes') && 'ap-invocation-table--system',
          columns.some(([key]) => key === 'output') && 'ap-invocation-table--output'].filter(Boolean).join(' ')
        : undefined,
    },
      m('thead', m('tr', columns.map(([key, label]) => sortId === undefined ? m('th', {
        className: cellClass(key),
        title: key === 'peak_model_responses' ?
          'Maximum simultaneous measured model-response spans in this session and its subagent sessions' :
          key === 'tokens_per_s' && fastestRate !== undefined ?
            'Output tokens per measured model-response second; dots share a 0-to-fastest-session scale' : undefined,
      }, label) : this.sortableHeader(sortId, key, label, ordered,
          key === 'peak_model_responses' ?
            'Maximum simultaneous measured model-response spans in this session and its subagent sessions' :
            key === 'tokens_per_s' && fastestRate !== undefined ?
              'Output tokens per measured model-response second; dots share a 0-to-fastest-session scale' : undefined,
          cellClass(key))))),
      m('tbody', visible.map(row => {
        const matchedBaseline = rowBaseline(row);
        const comparingRow = matchedBaseline !== undefined && !this.isBaseline(row);
        return m('tr', {className: baselineRow !== undefined && this.isBaseline(row) ? 'ap-row--baseline' : undefined},
        columns.map(([key, label], index) => m('td', {
        'data-label': label,
        className: cellClass(key),
        title: key === 'prompt_text' ? row.prompt_id === null || row.prompt_id === undefined ? value(row.session) : undefined :
          key === 'model' || key === 'harness' || key === 'description' || key === 'output' ? undefined : value(row[key])},
        [key === 'description' ? invocationDescription(row) : key === 'output' ? toolOutput(row) :
        key === 'prompt_text' ? trace ? sessionName(row, trace) :
          m('span.ap-prompt-fallback', sessionExcerpt(row.prompt_text, row.session)) :
          index === 0 && trace && (row.id !== undefined || row.tool_id !== undefined) ? m(Button, {
          label: value(row[key]), 'aria-label': value(row[key]), title: value(row[key]),
          rightIcon: 'open_in_new', compact: true, shrink: true,
          variant: ButtonVariant.Minimal, className: 'ap-table-link',
          onclick: () => {
            navigate(trace, '/viewer');
            trace.selection.selectSqlEvent('slice', number(row.id ?? row.tool_id), {scrollToSelection: true});
          },
        }) : key === 'context_share' ? shareBar(row[key],
          `Highest recorded context share in this session and its subagent sessions`, true,
          comparingRow ? baselineContextShare(row, matchedBaseline) : undefined) :
          key === 'tokens_per_s' ? (() => {
            const cur = numericOrUndefined(row[key]);
            const base = comparingRow ? numericOrUndefined(matchedBaseline?.[key]) : undefined;
            if (cur !== undefined && base !== undefined) {
              const curLabel = cur.toLocaleString('en-US', {maximumFractionDigits: 1});
              const baseLabel = base.toLocaleString('en-US', {maximumFractionDigits: 1});
              return parallelBarPair(cur, base, fastestRate,
                `${curLabel} tok/s vs baseline ${baseLabel} tok/s`, curLabel);
            }
            return rateMarker(row[key], fastestRate);
          })() :
          key === 'model_busy_ms' ? !clockAligned ? 'Unavailable' :
            row[key] === null || row[key] === undefined ? 'Not recorded' :
              number(row.duration_ms) > 0 ? shareBar(number(row[key]) / number(row.duration_ms),
                'Share of this session’s recorded window', true,
                comparingRow ? baselineBusyShare(matchedBaseline) : undefined) : 'Not recorded' :
          key === 'work_ms' && workTotals && workTotals.current > 0 && row[key] !== null && row[key] !== undefined ? (() => {
            const curMs = number(row[key]);
            const curShare = curMs / workTotals.current;
            const baseMs = comparingRow ? numericOrUndefined(matchedBaseline?.[key]) : undefined;
            const baseShare = baseMs !== undefined && workTotals.baseline && workTotals.baseline > 0
              ? baseMs / workTotals.baseline : undefined;
            return m('.ap-work-cell',
              m('span.ap-work-cell__duration', duration(row[key])),
              shareBar(curShare, 'Share of completed tool work', true, baseShare));
          })() :
          key === 'peak_model_responses' && !clockAligned ? 'Unavailable' :
          key === 'duration_ms' && seriesByCapture ? recordedWindow(row[key],
            seriesByCapture.get(number(row.capture_id)), clockAligned) :
          key.endsWith('_ms') ? duration(row[key]) :
          key.endsWith('_bytes') ? formatBytes(row[key]) :
          key.endsWith('_pct') ? formatPct(row[key]) :
          key === 'is_main_thread' && row[key] !== null && row[key] !== undefined ? (number(row[key]) ? 'Yes' : 'No') :
          key.endsWith('_tokens') || key === 'peak_context' ? tokens(row[key]) :
          key === 'harness' ? harnessIcons(row[key]) :
          key === 'model' ? modelIdentity(row) :
          key === 'effort' && typeof row[key] === 'string' ? row[key].split(',').map(v => v.charAt(0).toUpperCase() + v.slice(1)).join(', ') :
          (key === 'is_error' || key === 'incomplete') && trace && row.id !== undefined && row[key] !== null
            ? (number(row[key]) ? 'Yes' : 'No') :
            key === 'session' && value(row[key]).length > 20 ? `${value(row[key]).slice(0, 12)}…` : value(row[key]),
        key === 'model' && baselineByKey === undefined ? this.differsBadge(row, matchedBaseline) : undefined,
        this.deltaSpan(row, key, matchedBaseline)])));
      })),
    ));
    return [tableNode, limit !== undefined && sortId !== undefined
      ? this.showAllButton(sortId, limit, ordered.length, noun) : undefined];
  }

  private sessionDetails(row: Row, clockAligned: boolean,
                         fastestRate: number | undefined, nested: boolean,
                         baselineRow?: Row, systemRow?: Row): m.Children {
    const fact = (key: string) => this.deltaSpan(row, key, baselineRow);
    const hasSys = systemRow !== undefined && number(systemRow.has_system_data) === 1;
    const hasThreadState = hasSys && number(systemRow.has_thread_state) === 1;
    const comparingRow = baselineRow !== undefined && !this.isBaseline(row);
    return m('.ap-session-details',
      sessionFact('Session ID', m('code', value(row.session))),
      sessionFact('Role', value(row.role)),
      sessionFact('Capture', value(row.capture)),
      sessionFact('Effort', typeof row.effort === 'string' ? row.effort.split(',').map(v =>
        v.charAt(0).toUpperCase() + v.slice(1)).join(', ') : value(row.effort)),
      sessionFact('Input tokens', [tokens(row.input_tokens), fact('input_tokens')]),
      sessionFact('Output tokens', [tokens(row.output_tokens), fact('output_tokens')]),
      nested && sessionFact('Tokens/s', rateMarker(row.tokens_per_s, fastestRate)),
      nested && sessionFact('Context usage', shareBar(row.context_share,
        'Highest recorded context share in this capture', true)),
      sessionFact('Peak context', [tokens(row.peak_context), fact('peak_context')]),
      sessionFact('Max context window', tokens(row.context_window_tokens)),
      sessionFact('Model busy', !clockAligned ? 'Unavailable' :
        row.model_busy_ms === null || row.model_busy_ms === undefined ? 'Not recorded' :
          number(row.duration_ms) > 0 ? [
            shareBar(number(row.model_busy_ms) / number(row.duration_ms),
              'Share of this capture’s recorded window', true,
              comparingRow ? baselineBusyShare(baselineRow) : undefined),
            fact('model_busy_ms'),
          ] : 'Not recorded'),
      sessionFact('Peak responses', !clockAligned ? 'Unavailable' : [value(row.peak_model_responses), fact('peak_model_responses')]),
      sessionFact('Responses', [value(row.responses), fact('responses')]),
      sessionFact('Tool calls', [value(row.tools), fact('tools')]),
      hasSys && sessionFact('Harness CPU', hasThreadState ? duration(systemRow.harness_cpu_ms) : 'Not recorded'),
      hasSys && sessionFact('Child CPU', hasThreadState ? duration(systemRow.child_cpu_ms) : 'Not recorded'),
      hasSys && sessionFact('Runnable delay', hasThreadState ? duration(systemRow.runnable_delay_ms) : 'Not recorded'),
      hasSys && sessionFact('D-state I/O', hasThreadState ? duration(systemRow.uninterruptible_ms) : 'Not recorded'),
      hasSys && sessionFact('Peak tree RSS', formatBytes(systemRow.peak_tree_rss_bytes)),
      hasSys && sessionFact('Spawned processes', value(systemRow.child_processes)),
      number(row.incomplete) > 0 && sessionFact('Incomplete operations', [value(row.incomplete), fact('incomplete')]));
  }

  private sessionTable(rows: Row[], allRows: Row[], trace: Trace, clockAligned: boolean,
                       seriesByCapture: Map<number, (number | null)[]>, nested = false,
                       systemByCapture?: Map<number, Row>): m.Children {
    const baselineRow = nested ? undefined : this.baselineRowFor(allRows);
    const rateSource = baselineRow !== undefined ? [...allRows, baselineRow] : allRows;
    const rates = rateSource.map(row => row.tokens_per_s).filter(rate => rate !== null && rate !== undefined)
      .map(rate => Number(rate)).filter(rate => Number.isFinite(rate) && rate >= 0);
    const fastestRate = rates.length > 1 && Math.max(...rates) > 0 ? Math.max(...rates) : undefined;
    const columns: [string, string][] = nested ? [
      ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
      ['role', 'Role'], ['duration_ms', 'Recorded window'], ['turns', 'Turns'],
    ] : [
      ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
      ['tokens_per_s', 'Tokens/s'], ['context_share', 'Context usage'],
      ['duration_ms', 'Recorded window'], ['turns', 'Turns'],
      ['subagents', 'Subagents'], ['baseline', ''],
    ];
    const ordered = this.sortedTableRows(rows, nested ? 'sessions-subagents' : 'sessions');
    return m('table.ap-session-table', {className: nested ? 'ap-session-table--subagents' : undefined},
      m('thead', m('tr', columns.map(([key, label]) =>
        key === 'baseline' ? m('th', {'aria-label': 'Baseline'}, label) :
          this.sortableHeader(nested ? 'sessions-subagents' : 'sessions', key, label, ordered)))),
      m('tbody', ordered.flatMap(row => {
        const id = number(row.capture_id);
        const expanded = this.expandedSessions.has(id);
        const toggle = () => {
          if (this.expandedSessions.has(id)) this.expandedSessions.delete(id);
          else this.expandedSessions.add(id);
        };
        const children = nested ? [] : allRows.filter(child =>
          number(child.root_capture_id) === id && number(child.capture_id) !== id);
        const isBaseline = !nested && this.isBaseline(row);
        const cells = columns.map(([key, label]) => m('td', {'data-label': label},
          [key === 'harness' ? m('.ap-disclosure-label',
            disclosureToggle(expanded,
              `${expanded ? 'Hide' : 'Show'} details for session ${value(row.session)}`,
              toggle, {controls: `ap-session-details-${id}`}),
            harnessIcons(row.harness)) :
          key === 'model' ? [modelIdentity(row), this.differsBadge(row, baselineRow)] :
          key === 'prompt_text' ? [sessionName(row, trace, true),
            isBaseline && m('span.ap-baseline-badge', 'Baseline')] :
          key === 'baseline' ? m(Button, {
            icon: isBaseline ? 'bookmark' : 'bookmark_border',
            'aria-label': isBaseline ? `Remove baseline from session ${value(row.session)}` :
              `Set session ${value(row.session)} as baseline`,
            'aria-pressed': String(isBaseline),
            title: isBaseline ? 'Baseline session — click to clear' : 'Set as baseline',
            compact: true, variant: ButtonVariant.Minimal,
            onclick: (event: MouseEvent) => {
              event.stopPropagation();
              this.baselineCaptureId = isBaseline ? undefined : id;
            },
          }) :
          key === 'tokens_per_s' ? (() => {
            const cur = numericOrUndefined(row.tokens_per_s);
            const base = !isBaseline && baselineRow ? numericOrUndefined(baselineRow.tokens_per_s) : undefined;
            if (cur !== undefined && base !== undefined) {
              const curLabel = cur.toLocaleString('en-US', {maximumFractionDigits: 1});
              const baseLabel = base.toLocaleString('en-US', {maximumFractionDigits: 1});
              return parallelBarPair(cur, base, fastestRate,
                `${curLabel} tok/s vs baseline ${baseLabel} tok/s`, curLabel);
            }
            return rateMarker(row.tokens_per_s, fastestRate);
          })() :
          key === 'context_share' ? shareBar(row.context_share,
            'Highest recorded context share in this capture', true,
            !isBaseline ? baselineContextShare(row, baselineRow) : undefined) :
          key === 'duration_ms' ? recordedWindow(row.duration_ms,
            seriesByCapture.get(id), clockAligned) :
          key === 'subagents' ? String(children.length) :
          value(row[key]),
          key === 'baseline' ? undefined : this.deltaSpan(row, key, baselineRow)]));
        return [m('tr.ap-session-row', {...disclosureRow(expanded, toggle),
          className: [expanded ? 'ap-session-row--expanded' : undefined,
            isBaseline ? 'ap-session-row--baseline' : undefined].filter(Boolean).join(' ') || undefined}, cells),
          expanded && m('tr.ap-session-expanded',
            m('td', {colSpan: columns.length, id: `ap-session-details-${id}`},
              this.sessionDetails(row, clockAligned, fastestRate, nested, baselineRow, systemByCapture?.get(id)),
              children.length > 0 && [
                m('h3.ap-subheading', 'Subagent sessions'),
                this.sessionTable(children, allRows, trace, clockAligned, seriesByCapture, true, systemByCapture),
              ]))];
      })));
  }

  private inferenceSummary(coverage: Row, spans: ProfilerSpan[], hasAccelerator: boolean) {
    // A device can appear in several windows belonging to the same profile.
    const acceleratorLabels = [...new Set(spans.flatMap(span => span.acceleratorLabels ?? []))];
    const {hardwareText, icons} = spanAcceleratorPresentation({acceleratorLabels});
    const responses = number(coverage.matched_responses);
    const steps = number(coverage.recorded_steps);
    return m('section.ap-inference-summary', {'aria-label': 'SGLang inference'},
      m('.ap-inference-overview',
        m('h3', 'SGLang inference'),
        m('span.ap-muted', `${responses} matched response${responses === 1 ? '' : 's'} · ` +
          `${steps} recorded step${steps === 1 ? '' : 's'}`)),
      (hardwareText || hasAccelerator) && m('.ap-inference-device',
        icons ?? m(Icon, {icon: 'developer_board'}),
        hasAccelerator ? m(Button, {
          label: hardwareText || 'Accelerator', rightIcon: 'arrow_forward',
          title: 'Open Accelerator', 'aria-label': `Open Accelerator: ${hardwareText || 'device details'}`,
          variant: ButtonVariant.Minimal,
          onclick: () => this.selectInference('accelerator', this.linkedSpans.find(item =>
            item.root === this.selectedProfileId && number(item.coverage.accelerator) > 0)?.span.id),
        }) : m('span', hardwareText)),
      m(Button, {
        label: 'Explore inference', rightIcon: 'arrow_forward',
        'aria-label': 'Explore inference', variant: ButtonVariant.Minimal,
        onclick: () => this.selectInference(),
      }),
      m(Button, {
        label: 'Explore in Turns', rightIcon: 'arrow_forward',
        'aria-label': 'Explore SGLang inference in Turns',
        variant: ButtonVariant.Minimal,
        onclick: () => this.selectTab('Turns'),
      }));
  }

  private renderInference(trace: Trace, linked: LinkedSpan[], section: string) {
    const window = linked.find(item => item.span.id === this.selectedSpanId) ?? linked[0];
    const profileId = this.selectedProfileId;
    if (!window || profileId === undefined) return m('p.ap-muted', 'No linked inference window.');
    const active = window.span;
    const model = String(window.coverage.models ?? '');
    const {hardwareText, icons} = spanAcceleratorPresentation(active);
    const analysis = (steps: boolean) => [m(InferenceAnalysis, {
      key: `${profileId}:${active.id}:${steps ? this.inferenceMessageId ?? 'all' : 'summary'}`, trace, profileId, spanId: active.id, steps,
      messageId: steps ? this.inferenceMessageId : undefined,
      read: (sql: string) => this.readDetails(sql),
      selectSteps: (messageId?: number) => this.selectInference('steps', active.id, messageId),
    })];
    return m('.ap-profiler-tab',
      m('.ap-inference-header',
        m('h1', 'Inference'),
        m('strong', 'SGLang'),
        model && m('span', model),
        hardwareText && m('span.ap-inference-hardware', icons, hardwareText),
        linked.length > 1 && m('label.ap-selector', 'Profiling window ',
          m('select', {
            value: String(active.id),
            onchange: (e: Event) => this.selectInference('summary', Number((e.target as HTMLSelectElement).value)),
          }, linked.map(({span}) => m('option', {value: String(span.id)}, `${span.name} #${span.id}`)))),
        m('span.ap-muted', `${duration(Number(active.duration) / 1e6)} profiling window`)),
      m(PyTorchOverview, {
        trace, spans: [active],
        embedded: {
          tab: section, select: (key: string) => this.selectInference(key),
          steps: analysis(true), summary: analysis(false),
        },
      }),
    );
  }

  view({attrs: {trace, subpage}}: m.CVnode<Attrs>): m.Children {
    this.trace = trace;
    const effectiveSubpage = overviewSubpage(trace, subpage);
    const subpageChanged = effectiveSubpage !== this.lastSubpage;
    this.lastSubpage = effectiveSubpage;
    const routeTab = tabFromSubpage(effectiveSubpage);
    const routeCustomKey = customTabKeyFromSubpage(effectiveSubpage);
    if (routeCustomKey !== undefined) {
      if (getCustomTabStore(trace).getTabByKey(routeCustomKey) !== undefined) {
        this.customTabKey = routeCustomKey;
      } else if (this.customTabKey === routeCustomKey) {
        this.customTabKey = undefined;
      }
    } else if (routeTab !== undefined) {
      this.customTabKey = undefined;
      if (routeTab !== this.tab) {
        this.tab = routeTab;
        this.loader?.open(routeTab);
      }
    } else if (subpageChanged && effectiveSubpage === '' && (this.tab !== 'Summary' || this.customTabKey !== undefined)) {
      this.customTabKey = undefined;
      this.tab = 'Summary';
      this.loader?.open('Summary');
    }
    const customTabs = getCustomTabStore(trace).listTabs();
    const customTab = this.customTabKey !== undefined
      ? customTabs.find((candidate) => candidate.key === this.customTabKey)
      : undefined;
    const currentRoutePage = trace.getCurrentRoute?.()?.page ?? '/agentprof';
    const isWideViewport = isWideSplitViewport();
    const splitEnabled = isSplitSecondaryEnabled(trace.settings);
    const systemSummary = this.data.system_summary?.rows?.[0];
    const hasSystemData = number(systemSummary?.has_system_data) === 1;
    const unalignedSystem = number(systemSummary?.unaligned_system_machine) === 1;
    const showSystemTab = hasSystemData || unalignedSystem || this.tab === 'System';
    const linked = this.linkedSpans.filter(item => item.root === this.selectedProfileId);
    const inference = linked[0]?.coverage;
    const inferenceSection = effectiveSubpage?.split('/')[2] || 'summary';
    const tabs: [Tab, string][] = [
      ['Summary', 'dashboard'], ['Turns', 'forum'],
      ['Tools', 'build'], ['Context', 'data_usage'], ['Sessions', 'account_tree'],
      ...(showSystemTab ? [['System', 'memory'] as [Tab, string]] : []),
      ...(inference ? [['Inference', 'developer_board'] as [Tab, string]] : []),
    ];
    if (isWideViewport && isOverviewCollapsed()) {
      const expandOverview = () => {
        setOverviewCollapsed(false);
        if (
          currentRoutePage === '' ||
          currentRoutePage === '/' ||
          currentRoutePage === '/agentprof'
        ) {
          closeSecondaryPane(trace);
        }
      };
      const recordingTitle = trace.traceInfo.traceTitle || 'multiple traces';
      const iphoneStyle = isIPhone();
      return m(
        'aside.ap-page.ap-page--collapsed',
        {
          'className': iphoneStyle ? 'ap-page--collapsed-iphone' : undefined,
          'aria-label': `Collapsed overview (${recordingTitle})`,
          'onclick': expandOverview,
        },
        m(
          '.ap-collapsed-bubble.ap-collapsed-bubble--single',
          m(
            'button.ap-collapsed-btn',
            {
              'type': 'button',
              'title': `Expand overview · ${recordingTitle}`,
              'aria-label': 'Expand overview',
              'onclick': (e: MouseEvent) => {
                e.stopPropagation();
                expandOverview();
              },
            },
            m(Icon, {icon: 'left_panel_open'}),
          ),
        ),
        m(
          '.ap-collapsed-bubble',
          {'role': 'toolbar', 'aria-label': 'Overview sections'},
          tabs.map(([tab, icon]) =>
            m(
              'button.ap-collapsed-btn',
              {
                'type': 'button',
                'title': tab,
                'aria-label': tab,
                'aria-pressed': String(this.tab === tab),
                'onclick': (e: MouseEvent) => {
                  e.stopPropagation();
                  this.tab = tab;
                  this.loader?.open(tab);
                  setOverviewCollapsed(false);
                  navigate(trace, `/agentprof/${tab.toLowerCase()}`);
                },
              },
              m(Icon, {icon, filled: this.tab === tab}),
            ),
          ),
        ),
      );
    }
    const summary = this.data.summary?.rows?.[0];
    const profiles = this.profiles;
    const selectedProfile = profiles?.find(row => number(row.capture_id) === this.selectedProfileId);
    const baselineProfile = this.baselineRowFor();
    const baselineData = this.baselineCacheData();
    const comparingProfile = baselineProfile !== undefined && selectedProfile !== undefined &&
      number(selectedProfile.capture_id) !== number(baselineProfile.capture_id);
    const aligned = summary !== undefined && number(summary.clock_errors) === 0;
    const baselineSummary = baselineData?.summary?.rows?.[0];
    const baselineAligned = baselineSummary !== undefined && number(baselineSummary.clock_errors) === 0;
    const singleSession = summary !== undefined && number(summary.sessions) === 1;
    const singleModel = singleSession && number(summary?.single_model) === 1;
    const scope = number(summary?.subagents) > 0 ? 'this profile and its subagents' : 'this profile';
    const baselineModelsByKey = comparingProfile && baselineData?.models?.rows
      ? {key: 'model', rows: new Map(baselineData.models.rows.map(row => [value(row.model), row]))}
      : undefined;
    const baselineToolsRows = comparingProfile ? baselineData?.tools?.rows : undefined;
    const baselineToolsByKey = baselineToolsRows
      ? {key: 'tool', rows: new Map(baselineToolsRows.map(row => [value(row.tool).toLowerCase(), row]))}
      : undefined;
    const baselineToolsTotalMs = baselineToolsRows?.reduce((sum, row) => sum + number(row.work_ms), 0);
    const models = () => this.section('models', rows => this.table(rows, [
      ['model', 'Model'], ['responses', 'Responses'],
      ['first_content_ms', 'Avg first content'], ['duration_ms', 'Avg message'],
      ['latency_samples', 'With first content'],
      ['input_tokens', 'Input tokens'], ['output_tokens', 'Output tokens'],
      ['cache_read_tokens', 'Cache read'], ['input_samples', 'With input usage'],
      ['output_samples', 'With output usage'],
    ], undefined, true, undefined, undefined, 'models', undefined, 'rows', baselineModelsByKey));
    const systemToolSummaryByTool = hasSystemData && this.data.system_tool_summary?.rows
      ? new Map(this.data.system_tool_summary.rows.map(r => [value(r.tool), r]))
      : undefined;
    const tools = () => this.section('tools', rows => {
      const currentTotalMs = rows.reduce((sum, row) => sum + number(row.work_ms), 0);
      const enrich = systemToolSummaryByTool !== undefined && systemToolSummaryByTool.size > 0;
      const mergedRows: Row[] = enrich ? rows.map(r => {
        const sys = systemToolSummaryByTool.get(value(r.tool));
        return sys ? {
          ...r,
          cpu_ms: sys.cpu_ms ?? null,
          uninterruptible_ms: sys.uninterruptible_ms ?? null,
          spawned_children: sys.spawned_children ?? null,
          concurrent_calls: sys.concurrent_calls ?? null,
        } : r;
      }) : rows;
      const columns: [string, string][] = [
        ['tool', 'Tool'], ['calls', 'Calls'], ['work_ms', 'Completed work'],
        ['longest_ms', 'Longest completed'],
        ...(enrich ? [
          ['cpu_ms', 'CPU time'] as [string, string],
          ['uninterruptible_ms', 'I/O (D)'] as [string, string],
          ['spawned_children', 'Children'] as [string, string],
        ] : []),
        ['errors', 'Errors'], ['outcomes', 'Known outcomes'], ['incomplete', 'Incomplete'],
      ];
      const hasOverlap = enrich && mergedRows.some(r => number(r.concurrent_calls) > 0);
      return [
        this.table(mergedRows, columns, undefined, true, undefined, undefined, 'tools', undefined, 'rows',
          baselineToolsByKey, currentTotalMs > 0 ? {current: currentTotalMs, baseline: baselineToolsTotalMs} : undefined),
        hasOverlap && m('p.ap-muted', 'CPU and child counts on overlapping tool calls include shared process-tree activity.'),
      ];
    });
    setOverviewActiveContext(trace, {
      activeTabKey: customTab?.key ?? (this.tab === 'Inference' && inferenceSection !== 'summary'
        ? 'inference/' + inferenceSection : this.tab.toLowerCase()),
      selectedCaptureId: this.selectedProfileId,
      baselineCaptureId: this.baselineCaptureId,
      sessions: profiles?.map((row) => ({
        captureId: number(row.capture_id),
        session: value(row.session),
        harness: value(row.harness),
        model: value(row.model),
      })),
    });
    const profilerActive = !customTab && this.tab === 'Inference';
    const builtinContent = profilerActive ? undefined : m('.ap-content',
        m('h1', this.tab === 'Summary' ? 'What your trace says about agent activity' : this.tab),
        this.tab === 'Turns'
          ? (this.data.turns?.rows?.length ?? 0) > 0 && m('p.ap-intro', 'Expand a turn to inspect model responses and tool calls.')
          : m('p.ap-intro', 'Explore the recorded work, then follow an operation into the timeline.'),
        this.profilesError && m('.ap-error', {role: 'alert'}, `Could not list profiles: ${this.profilesError}`),
        this.tab === 'Summary' ? [
          this.card('What happened in this profile?',
            number(summary?.subagents) > 0 ? 'Profile totals including subagent sessions.' : 'Profile totals and session summary.', [
            inference && this.inferenceSummary(inference, linked.map(item => item.span),
              linked.some(item => number(item.coverage.accelerator) > 0)),
            this.section('headline', ([headline]) => {
              if (!headline) return null;
              const curRate = numericOrUndefined(headline.output_tokens_per_s);
              const baseRate = comparingProfile ? numericOrUndefined(baselineProfile?.tokens_per_s) : undefined;
              const curWall = aligned ? numericOrUndefined(headline.wall_window_ms) : undefined;
              const baseWall = comparingProfile && aligned ? numericOrUndefined(baselineProfile?.duration_ms) : undefined;
              const baseBusyFrac = comparingProfile && aligned ? baselineBusyShare(baselineProfile) : undefined;
              return m('.ap-headline-row',
              headlineMetric('TOKENS/S', headline.output_tokens_per_s === null ? 'Not recorded' :
                number(headline.output_tokens_per_s).toLocaleString('en-US', {maximumFractionDigits: 1}),
              'Reported output tokens divided by the summed durations of responses with output usage.',
              [curRate !== undefined && baseRate !== undefined
                ? parallelBarPair(curRate, baseRate, undefined,
                  `${curRate.toLocaleString('en-US', {maximumFractionDigits: 1})} tok/s vs baseline ${baseRate.toLocaleString('en-US', {maximumFractionDigits: 1})} tok/s`)
                : undefined,
              selectedProfile && this.deltaSpan(selectedProfile, 'tokens_per_s', baselineProfile)]),
              headlineMetric('WALL WINDOW', aligned ? duration(headline.wall_window_ms) : 'Unavailable',
                'Elapsed time from the first recorded event to the last in this profile.',
                [curWall !== undefined && baseWall !== undefined
                  ? parallelBarPair(curWall, baseWall, undefined,
                    `${duration(curWall)} vs baseline ${duration(baseWall)}`)
                  : undefined,
                aligned && selectedProfile ? this.deltaSpan(selectedProfile, 'duration_ms', baselineProfile) : undefined]),
              headlineMetric('MODEL BUSY', aligned ? duration(headline.model_busy_ms) : 'Unavailable',
                'Time when at least one measured model response was active; overlapping responses count once.',
                [aligned && headline.model_busy_ms !== null && number(headline.wall_window_ms) > 0 ?
                  shareBar(number(headline.model_busy_ms) / number(headline.wall_window_ms),
                    'Share of this profile’s wall window', true, baseBusyFrac) : undefined,
                  aligned && selectedProfile ? this.deltaSpan(selectedProfile, 'model_busy_ms', baselineProfile) : undefined]),
              headlineMetric('PEAK RESPONSES', aligned ? value(headline.peak_model_responses) : 'Unavailable',
                'Maximum simultaneous measured model-response spans in this profile.',
                aligned && selectedProfile ? this.deltaSpan(selectedProfile, 'peak_model_responses', baselineProfile) : undefined));
            }),
            m('h3.ap-subheading', 'Session'),
            m('.ap-session-summary', this.section('runs', rows => this.section('session_activity', seriesRows => {
              const seriesByCapture = activitySeries(seriesRows);
              const columns: [string, string][] = [
                ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
                ['input_tokens', 'Input tokens'], ['output_tokens', 'Output tokens'],
                ['tokens_per_s', 'Tokens/s'], ['context_share', 'Context usage'],
                ['duration_ms', 'Recorded window'], ['model_busy_ms', 'Model busy'],
              ];
              return this.table(rows, columns, trace, aligned, seriesByCapture, baselineProfile, 'summary-runs');
            }))),
            m('p.ap-muted', 'Session totals include subagents. Tokens/s uses measured responses with output tokens.'),
            comparingProfile && m('p.ap-muted',
              'Green/red deltas indicate direction (higher tokens/s, or lower latency, tokens, context usage, and errors). Profiles may be different tasks, models, or harnesses; a difference is not evidence that one run was better.'),
          ], 'Sessions'),
          this.card('Where was time spent?', `Measured model-response and completed tool intervals across ${scope}. Concurrent work is counted once.`,
            this.section('activity', ([a]) => {
              if (!a) return null;
              if (!summary) return m('p', 'Reading clock information…');
              if (!aligned) return answer('Clock conversion errors were reported; combined time metrics are unavailable.');
              const baseA = comparingProfile && baselineAligned ? baselineData?.activity?.rows?.[0] : undefined;
              const includeScripts = number(summary.scripts) > 0 || (baseA !== undefined && number(baselineSummary?.scripts) > 0);
              const segments: [string, number, string, number | undefined][] = [
                ['Model responses only', number(a.models_only_ms), 'model', baseA ? number(baseA.models_only_ms) : undefined],
                ['Tools only', number(a.tools_only_ms), 'tool', baseA ? number(baseA.tools_only_ms) : undefined],
                ['Model responses + tools', number(a.overlap_ms), 'overlap', baseA ? number(baseA.overlap_ms) : undefined],
              ];
              if (includeScripts) {
                segments.push(['Scripts only', number(a.scripts_only_ms), 'script', baseA ? number(baseA.scripts_only_ms) : undefined]);
              }
              const total = segments.reduce((n, [, ms]) => n + ms, 0);
              const baseTotal = baseA !== undefined ? segments.reduce((n, [, , , bms]) => n + (bms ?? 0), 0) : undefined;
              const hasBase = baseTotal !== undefined && (total > 0 || baseTotal > 0);
              const scale = hasBase ? Math.max(total, baseTotal) : total;
              const totalDelta = baseTotal !== undefined
                ? renderDelta(deltaInfo(total, baseTotal, 'duration', this.deltaMode, 'lower_is_better'),
                  `Baseline value: ${duration(baseTotal)}`)
                : undefined;
              const meterBar = (items: [string, number, string][], barTotal: number, labelPrefix: string) =>
                barTotal > 0 ? m('.ap-meter', {
                  role: 'img',
                  'aria-label': `${labelPrefix}${items.map(([name, ms]) => `${name}: ${duration(ms)}`).join(', ')}`,
                  style: scale > 0 && barTotal < scale ? {width: `${Math.max(2, barTotal / scale * 100).toFixed(1)}%`} : undefined,
                }, items.map(([name, ms, cls]) => m(`span.ap-${cls}`, {
                  style: {width: `${ms / barTotal * 100}%`},
                  title: `${name}: ${duration(ms)} (${(ms / barTotal * 100).toFixed(1)}%)`,
                }))) : m('.ap-meter.ap-meter--empty');
              return [answer(`${duration(total)} of measured activity. Uncovered time is not classified as waiting.`),
                m(Card, {className: 'ap-meter-card'},
                m('.ap-label', 'Measured activity split'),
                m('.ap-compare-headline',
                  m('strong.ap-meter-value', duration(total)),
                  totalDelta),
                hasBase ? m('.ap-compare-bars-stack',
                  m('.ap-compare-bar-row',
                    m('span.ap-compare-bar-row__label', 'Current'),
                    m('.ap-compare-bar-row__track', meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), total, '')),
                    m('span.ap-compare-bar-row__value', duration(total))),
                  m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
                    m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), 'Baseline'),
                    m('.ap-compare-bar-row__track', meterBar(segments.map(([name, , cls, bms]) => [name, bms ?? 0, cls]), baseTotal, 'Baseline: ')),
                    m('span.ap-compare-bar-row__value', duration(baseTotal))))
                  : total > 0 ? meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), total, '') : null,
                m('.ap-legend', segments.map(([name, ms, cls, bms]) => m('span',
                  m(`i.ap-${cls}`),
                  `${name}: ${duration(ms)}`,
                  bms !== undefined && renderDelta(
                    deltaInfo(ms, bms, 'duration', this.deltaMode, 'lower_is_better'),
                    `Baseline ${name}: ${duration(bms)}`,
                    '')))),
                hasSystemData && systemSummary && number(systemSummary.has_thread_state) > 0 && m('p.ap-muted',
                  `OS execution: ${duration(systemSummary.harness_cpu_ms)} harness CPU · ${duration(systemSummary.child_cpu_ms)} child CPU · ${duration(systemSummary.runnable_delay_ms)} runnable · ${duration(systemSummary.uninterruptible_ms)} D-state I/O`)),
                m('p.ap-muted', 'Provider response-header time is not full request latency. Missing model durations and unfinished tools are excluded.')];
            })),
          this.card('What filled the context?', 'Combined composition from each session’s latest recorded breakdown.',
            this.section('context_latest', rows => contextSummary(
              rows, comparingProfile ? baselineData?.context_latest?.rows : undefined, this.deltaMode), true), 'Context'),
          this.card(singleModel ? 'How responsive was the model?' : 'How responsive were model responses?', `Responses grouped by provider and model across ${scope}. Token totals include reported usage only. First content is measured from message start and may include thinking or tool calls; it is not provider-measured time to first token.`, models(), 'Turns'),
          this.card('Which tools took the most time?', `Completed tool work across ${scope}. Work can overlap; its sum is not elapsed wall time.`, tools(), 'Tools'),
          this.card('Was work happening in parallel?', `Concurrency of completed tools across ${scope}, over their measured active time.`,
            this.section('activity', ([a]) => !a ? null : !aligned ? answer('Combined concurrency is unavailable because clock conversion errors were reported.') : [
              answer(number(a.peak_tools) > 1 ? `Up to ${value(a.peak_tools)} tools ran at once.` : 'No overlap was observed among completed tools.'),
              m('.ap-metrics', metric('Peak concurrent tools', value(a.peak_tools)),
                metric('Time with 2+ tools', duration(a.parallel_ms)), metric('Tool-active time', duration(a.tool_active_ms))),
              this.section('concurrency', rows => [
                m('.ap-concurrency', {role: 'img', 'aria-label': 'Peak concurrent completed tools across 40 equal time windows'},
                  rows.map(row => m('span', {style: {height: `${number(row.tools) / Math.max(1, number(a.peak_tools)) * 100}%`},
                    title: `${duration(row.offset_ms)} from first measured activity: ${value(row.tools)} tools`}))),
                m('p.ap-muted', 'Peak concurrent tools in each of 40 equal windows, from first to last measured activity.'),
              ]),
            ])),
          (hasSystemData || unalignedSystem) && systemSummary && this.card(
            'How did the host and processes perform?',
            `Companion Linux system trace aligned to ${scope}.`,
            [
              systemCoverageBadges(systemSummary),
              unalignedSystem && answer(
                'A system trace was loaded on a different machine ID than this capture. Stamp machine_id (or capture with AgentProf’s tracebox collector) to align processes and scheduling.'),
              hasSystemData && m('.ap-headline-row',
                headlineMetric('HARNESS CPU',
                  number(systemSummary.has_thread_state) > 0 ? duration(systemSummary.harness_cpu_ms) : 'Not recorded',
                  'CPU running time of the harness process across the capture window (requires kernel scheduling).'),
                headlineMetric('CHILD TOOL CPU',
                  number(systemSummary.has_thread_state) > 0 ? duration(systemSummary.child_cpu_ms) : 'Not recorded',
                  'CPU running time of spawned tool child and descendant processes.',
                  m('span.ap-muted', `${value(systemSummary.child_processes)} spawned child process${number(systemSummary.child_processes) === 1 ? '' : 'es'}`)),
                headlineMetric('RUNNABLE + I/O WAIT',
                  number(systemSummary.has_thread_state) > 0
                    ? duration(number(systemSummary.runnable_delay_ms) + number(systemSummary.uninterruptible_ms))
                    : 'Not recorded',
                  'Time threads waited in the CPU run queue or in uninterruptible sleep (D-state).',
                  number(systemSummary.has_thread_state) > 0
                    ? m('span.ap-muted', `Runnable ${duration(systemSummary.runnable_delay_ms)} · D-state ${duration(systemSummary.uninterruptible_ms)}`)
                    : undefined),
                headlineMetric('HOST CPU & MEMORY',
                  formatPct(systemSummary.host_cpu_busy_pct),
                  'Host-wide CPU busy percentage across the capture window and peak process-tree RSS.',
                  m('span.ap-muted', [
                    systemSummary.peak_tree_rss_bytes !== null && systemSummary.peak_tree_rss_bytes !== undefined
                      ? `Tree RSS ${formatBytes(systemSummary.peak_tree_rss_bytes)}` : undefined,
                    systemSummary.min_mem_available_pct !== null && systemSummary.min_mem_available_pct !== undefined
                      ? `Min free ${formatPct(systemSummary.min_mem_available_pct)}` : undefined,
                  ].filter(Boolean).join(' · ') || 'Host counters'))),
            ], 'System'),
          this.card('Is the recording complete?', `Capture health across ${scope}. Missing measurements remain unknown; incomplete operations are separate from observed errors.`, [
            summary && number(summary.machines) > 1 && m('p.ap-muted', 'Cross-machine timing uses recorded wall clocks and depends on the hosts’ clock synchronization.'),
            summary && answer(`${value(summary.incomplete)} incomplete operations recorded.${aligned ? '' : ' Clock conversion errors were reported.'}`),
            summary && number(summary.unavailable_children) > 0 && answer(
              `${value(summary.unavailable_children)} child sessions have no retained recording. Their model work and token usage are unavailable.`),
            this.section('health', rows => [
              rows.some(row => row.metric === 'Lane overflows' && number(row.value) > 0) &&
                answer('Some concurrent calls could not be recorded because the tool lane limit was reached. Tool counts and timings are incomplete.'),
              this.table(rows, [['metric', 'Capture metric'], ['value', 'Maximum recorded value']], undefined, true, undefined, undefined, 'health'),
            ]),
            m('p.ap-muted', 'Approval waits, queue delays, retries, and full child execution are not yet summarized. Absence of capture counters does not establish a clean capture.'),
          ]),
        ] : this.tab === 'Turns' ? [
          this.section('turns', rows => {
            if (!rows.length || !this.loader) return undefined;
            const systemByPrompt = hasSystemData && this.data.system_turns?.rows
              ? new Map(this.data.system_turns.rows.map(r => [number(r.prompt_id), r]))
              : undefined;
            return m(TurnsView, {trace, rows, read: (sql: string) => this.readDetails(sql),
              exploreInference: (spanId: number, messageId: number) => this.selectInference('steps', spanId, messageId),
              loader: this.loader, clockAligned: aligned, systemByPrompt});
          }, true),
          this.section('turn_unassigned', ([row]) => row && number(row.events) > 0 &&
            m('p.ap-muted', `${value(row.events)} operations could not be attributed unambiguously to a turn. Inspect them in the full timeline.`)),
          this.data.turns?.rows?.length === 0 && this.card('Recorded model responses', 'First 200 responses; no user-turn boundaries are available in this recording.',
            m('.ap-recorded-responses', this.section('responses', rows => this.table(rows,
              [['session', 'Session'], ['model', 'Model'], ['first_content_ms', 'First content'],
                ['duration_ms', 'Message duration'], ['input_tokens', 'Input tokens'],
                ['output_tokens', 'Output tokens']], trace, true, undefined, undefined, 'responses')))),
        ] : this.tab === 'Tools' ? [
          this.card('Tool summary', 'Completed work is the sum of completed tool durations; concurrent calls each contribute their full duration, so the sum is not elapsed wall time. Incomplete operations and script and model-call time are excluded. See Scripted tool use for scripts and the model calls they run.', tools()),
          number(summary?.scripts) > 0 && this.card('Scripted tool use',
            'Agent-written scripts and the tool calls they execute. A script\'s wall time includes the nested work it runs and is excluded from tool totals; nested calls are counted once in their own rows and in the script\'s nested-call count.',
            this.section('scripts', rows => this.section('script_calls', children => [
              this.scriptTable(rows, children, trace),
              children.some(child => child.kind === 'model-call') && m('p.ap-muted',
                'Model-call intervals may include queue time; they are excluded from model-response speed and busy metrics. Calls first seen completed have no recorded start: their duration is not recorded, but the classifier answers, usage, and cost are.'),
            ], true))),
          hasSystemData && this.section('system_processes', rows => {
            const children = rows.filter(r => number(r.depth) >= 1);
            if (children.length === 0) return null;
            return this.card('Spawned tool processes',
              'Child and descendant OS processes launched by the harness during this profile.',
              this.table(children, [
                ['process_name', 'Process'], ['pid', 'PID'], ['relation', 'Relation'],
                ['thread_count', 'Threads'], ['running_ms', 'CPU running'],
                ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
                ['peak_rss_bytes', 'Peak RSS'],
              ], undefined, true, undefined, undefined, 'tools-children', 50, 'processes'));
          }, true),
          this.card('Slow and incomplete calls', 'Up to 500 calls, slowest 100 shown by default. Unfinished durations are not recorded; partial calls show only the observed interval.',
            this.section('slow', rows => {
              const sysByToolId = hasSystemData && this.data.system_tools?.rows
                ? new Map(this.data.system_tools.rows.map(r => [number(r.tool_id), r]))
                : undefined;
              const enrich = sysByToolId !== undefined && sysByToolId.size > 0;
              const mergedRows: Row[] = enrich ? rows.map(r => {
                const sys = sysByToolId.get(number(r.id));
                if (!sys) return r;
                const hasCpu = sys.harness_running_ms !== null || sys.child_running_ms !== null;
                return {
                  ...r,
                  cpu_ms: hasCpu ? number(sys.harness_running_ms) + number(sys.child_running_ms) : null,
                  uninterruptible_ms: sys.uninterruptible_ms ?? null,
                  child_processes: sys.child_processes ?? null,
                };
              }) : rows;
              const columns: [string, string][] = [
                ['tool', 'Tool'], ['description', 'Description'],
                ...(rows.some(row => typeof row.output === 'string') ? [['output', 'Output'] as [string, string]] : []),
                ['duration_ms', 'Observed duration'],
                ...(enrich ? [
                  ['cpu_ms', 'CPU'] as [string, string],
                  ['uninterruptible_ms', 'I/O (D)'] as [string, string],
                  ['child_processes', 'Child processes'] as [string, string],
                ] : []),
                ['is_error', 'Error'], ['incomplete', 'Incomplete'],
              ];
              return this.table(mergedRows, columns, trace, true, undefined, undefined, 'slow', 100, 'calls');
            })),
        ] : this.tab === 'Context' ? this.card('Context over time',
          'Inspect up to the latest 2,000 observations and 500 largest item changes. The timeline retains all data.', this.context(trace, baselineData))
          : this.tab === 'System' ? [
            this.card('Companion system overview', `Host and OS process telemetry aligned to ${scope}. Missing data sources remain Not recorded rather than zero.`,
              this.section('system_summary', ([sys]) => {
                if (!sys || (number(sys.has_system_data) === 0 && number(sys.unaligned_system_machine) === 0)) {
                  return m('p.ap-muted', 'No companion system trace data is loaded for this profile. Open a .system.pftrace file alongside the agent trace to inspect CPU scheduling, child processes, and host stats.');
                }
                return [
                  systemCoverageBadges(sys),
                  number(sys.unaligned_system_machine) > 0 && answer(
                    'A system trace was loaded on a different machine ID than this capture. Stamp machine_id (or capture with AgentProf’s tracebox collector) to align processes and scheduling.'),
                  number(sys.has_system_data) > 0 && [
                    m('.ap-headline-row',
                      headlineMetric('HARNESS CPU',
                        number(sys.has_thread_state) > 0 ? duration(sys.harness_cpu_ms) : 'Not recorded',
                        'CPU running time of the harness process across the capture window.'),
                      headlineMetric('CHILD TOOL CPU',
                        number(sys.has_thread_state) > 0 ? duration(sys.child_cpu_ms) : 'Not recorded',
                        'CPU running time of spawned tool child and descendant processes.',
                        m('span.ap-muted', `${value(sys.child_processes)} spawned child process${number(sys.child_processes) === 1 ? '' : 'es'}`)),
                      headlineMetric('RUNNABLE DELAY',
                        number(sys.has_thread_state) > 0 ? duration(sys.runnable_delay_ms) : 'Not recorded',
                        'Time process-tree threads waited in the CPU run queue.'),
                      headlineMetric('UNINTERRUPTIBLE (D)',
                        number(sys.has_thread_state) > 0 ? duration(sys.uninterruptible_ms) : 'Not recorded',
                        'Time process-tree threads spent in uninterruptible sleep (often disk/filesystem I/O).',
                        number(sys.has_thread_state) > 0 ? m('span.ap-muted', `I/O wait ${duration(sys.io_wait_ms)}`) : undefined)),
                    m('.ap-metrics',
                      metric('Host CPU busy', formatPct(sys.host_cpu_busy_pct)),
                      metric('Host I/O wait', formatPct(sys.host_cpu_iowait_pct)),
                      metric('Peak tree RSS', formatBytes(sys.peak_tree_rss_bytes)),
                      metric('Min free memory', formatPct(sys.min_mem_available_pct)),
                      metric('Host forks', value(sys.host_forks)),
                      metric('Major page faults', value(sys.major_page_faults))),
                  ],
                ];
              }, true)),
            this.card('Harness and spawned processes', 'Process tree rooted at the harness capture on the same machine, bounded to the capture window.',
              this.section('system_processes', rows => this.table(rows, [
                ['process_name', 'Process'], ['pid', 'PID'], ['relation', 'Relation'],
                ['thread_count', 'Threads'], ['running_ms', 'CPU running'],
                ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
                ['peak_rss_bytes', 'Peak RSS'], ['perf_samples', 'Perf samples'],
              ], undefined, true, undefined, undefined, 'system-processes', 50, 'processes'))),
            number(systemSummary?.has_thread_state) > 0 && this.card('Hot threads',
              'Threads in the harness and spawned process tree ranked by active scheduling time.',
              this.section('system_threads', rows => this.table(rows, [
                ['process_name', 'Process'], ['thread_name', 'Thread'], ['is_main_thread', 'Main'],
                ['running_ms', 'CPU running'], ['runnable_ms', 'Runnable'],
                ['uninterruptible_ms', 'D-state'], ['io_wait_ms', 'I/O wait'],
                ['max_runnable_ms', 'Max runnable'], ['top_blocked_function', 'Top blocked'],
              ], undefined, true, undefined, undefined, 'system-threads', 50, 'threads'))),
            hasSystemData && this.card('Tool system activity',
              'Completed tool calls correlated with overlapping process-tree CPU, scheduling delay, and newly spawned child processes. When concurrent_tools > 0, overlapping tool windows share process-tree activity.',
              this.section('system_tools', rows => this.table(rows, [
                ['tool', 'Tool'], ['duration_ms', 'Duration'], ['concurrent_tools', 'Concurrent'],
                ['harness_running_ms', 'Harness CPU'], ['child_running_ms', 'Child CPU'],
                ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
                ['spawned_children', 'Children'], ['child_processes', 'Child processes'],
              ], trace, true, undefined, undefined, 'system-tools', 50, 'calls'))),
          ]
          : this.card('Captured sessions', 'Sessions in this profile. Expand a session for its details and subagent sessions. Use the Profile menu above to switch profiles or set a baseline.',
          this.section('sessions', rows => this.section('capture_activity', seriesRows => {
            const systemByCapture = hasSystemData && this.data.system_sessions?.rows
              ? new Map(this.data.system_sessions.rows.map(r => [number(r.capture_id), r]))
              : undefined;
            return [
              this.baselineCaptureId !== undefined && this.selectedProfileId !== this.baselineCaptureId && m('p.ap-muted',
                'Differences versus the baseline describe these recordings only; they are not evidence that one run was better.'),
              this.sessionTable(rows.filter(row => number(row.capture_id) === number(row.root_capture_id)),
                rows, trace, aligned, activitySeries(seriesRows), false, systemByCapture),
            ];
          }))),
      );
    const content = customTab !== undefined
      ? m('.ap-content',
          m('h1', customTab.title),
          m('p.ap-intro', 'Custom cards created through the Intelletto assistant. Ask it to add, update, or remove cards on this tab.'),
          m(CustomTabView, {trace, tab: customTab, onTabEmpty: () => this.closeCustomTab(trace, customTab)}))
      : builtinContent;
    const splitTimelineOpen =
      splitEnabled && isWideViewport && currentRoutePage === '/viewer';
    const isCurrentBaseline =
      this.selectedProfileId !== undefined && this.baselineCaptureId === this.selectedProfileId;
    return m('main.ap-page', m('.ap-inner',
      m('header.ap-header',
        m('.ap-toolbar',
          m('.ap-selectors',
            profiles !== undefined && profiles.length > 0 && selectedProfile &&
              m('.ap-selector',
                m('label.ap-label', {for: 'agentprof-profile'}, 'Profile'),
                this.renderProfilePicker(profiles, selectedProfile))),
          m('.ap-toolbar-actions',
            selectedProfile && ((profiles?.length ?? 0) > 1 || this.baselineCaptureId !== undefined) &&
              m(Button, {
                label: isCurrentBaseline ? 'Clear baseline' : 'Set as baseline',
                icon: 'compare_arrows',
                active: isCurrentBaseline,
                variant: ButtonVariant.Outlined,
                onclick: () => {
                  this.baselineCaptureId = isCurrentBaseline ? undefined : number(selectedProfile.capture_id);
                },
              }),
            m(Button, {
              label: splitTimelineOpen ? 'Close timeline' : 'Open timeline',
              icon: 'timeline',
              variant: splitTimelineOpen ? ButtonVariant.Outlined : ButtonVariant.Filled,
              onclick: () => splitTimelineOpen ? closeSecondaryPane(trace) : navigate(trace, '/viewer'),
            }),
            isWideViewport && splitEnabled && m(Button, {
              icon: 'left_panel_close',
              title: 'Collapse overview',
              'aria-label': 'Collapse overview',
              variant: ButtonVariant.Minimal,
              onclick: () => {
                setOverviewCollapsed(true);
                if (currentRoutePage === '/agentprof') {
                  navigate(trace, '/viewer');
                }
              },
            }))),
        (profiles?.length ?? 0) > 1 && this.baselineCaptureId === undefined &&
          m('p.ap-baseline-hint',
            'To compare profiles, select a profile, choose ',
            m('strong', 'Set as baseline'),
            ', then select another profile.'),
        m('.ap-banner', m(Icon, {icon: 'smart_toy'}), `Recording ${trace.traceInfo.traceTitle || 'multiple traces'}`),
        this.baselineBar()),
      this.loading ? this.renderLoadProgress() : [
      m(Tabs, {className: 'ap-tabs', activeTabKey: customTab?.key ?? this.tab,
        onTabChange: key => {
          if (isCustomTabKey(key)) this.selectCustomTab(key);
          else this.selectTab(key as Tab);
        },
        tabs: [
          ...tabs.map(([tab, icon]) => ({key: tab, title: tab, leftIcon: icon,
            content: customTab === undefined && tab === this.tab ? content : undefined})),
          ...customTabs.map((custom) => ({key: custom.key, title: custom.title, leftIcon: custom.icon,
            closeButton: true, onClose: () => this.closeCustomTab(trace, custom),
            content: customTab?.key === custom.key ? content : undefined})),
        ],
      }),
      // Keep a single component mounted across profiler tabs so links between
      // functions, operators and kernels retain the selected span and focus.
      profilerActive && this.renderInference(trace, linked, inferenceSection),
      this.loadSteps.length > 0 && m('details.ap-profile-load-timings',
        m('summary', 'Profile load timings'),
        renderProfileLoadTimings({steps: this.loadSteps, totalLoadMs: this.totalLoadMs, className: 'ap-card'})),
      ],
    ));
  }
}

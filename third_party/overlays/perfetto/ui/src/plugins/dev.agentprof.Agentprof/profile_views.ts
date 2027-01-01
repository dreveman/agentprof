// SPDX-License-Identifier: Apache-2.0
// The cards of an agent profile. They draw loaded rows and never load any, so
// the UI's tabs and evidence reports can both use them.
import m from 'mithril';
import {disclosureRow, disclosureToggle} from '../../core/embedder/agentprof_disclosure';
import {eventLinkIcon, eventLinkTitle, type ViewHost} from '../../core/embedder/agentprof_view_host';
import {viewState} from '../../core/embedder/agentprof_view_state';
import type {SqlValue} from '../../trace_processor/query_result';
import {Button, ButtonVariant} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {deltaInfo, type DeltaKind, type DeltaMode, type MetricPolarity} from './baseline';
import {ContextView, contextSummary} from './context_view';
import {modelDisplayName} from './model_display';
import type {OverviewSection, OverviewTab, QueryState} from './overview_loader';
import {
  activitySeries, answer, baselineBusyShare, baselineContextShare, harnessIcons, headlineMetric,
  invocationDescription, metric, modelIdentity, parallelBarPair, rateMarker, recordedWindow,
  renderDelta, sessionFact, sessionName, shareBar, systemCoverageBadges, toolOutput,
} from './profile_cells';
import {
  duration, formatBytes, formatCostUsd, formatPct, number, numericOrUndefined, sessionExcerpt, tokens, value, type Row,
} from './profile_format';
import {toolDescription} from './tool_description';

export type ProfileData = Partial<Record<OverviewSection, QueryState<Row>>>;

/** What to draw: the rows of one profile, and of the profile it is compared with. */
export interface ProfileScope {
  readonly data: ProfileData;
  readonly profiles?: Row[];
  readonly profileId?: number;
  readonly baselineCaptureId?: number;
  readonly baselineData?: ProfileData;
  readonly deltaMode: DeltaMode;
  /** True when prompts, arguments and outputs were left out of a report. */
  readonly contentOmitted?: boolean;
}

/** Actions of the page around the cards. Controls without an action are hidden. */
export interface ProfileActions {
  readonly openTab?: (tab: OverviewTab) => void;
  readonly setBaseline?: (captureId: number | undefined) => void;
  readonly retryTurns?: () => void;
}

type SortDirection = 'asc' | 'desc';
interface TableSortState {column: string; direction: SortDirection;}

const isTableSort = (value: unknown): value is TableSortState => {
  const {column, direction} = (value ?? {}) as Partial<TableSortState>;
  return typeof column === 'string' && (direction === 'asc' || direction === 'desc');
};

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

function promptCoverage(row: Row): m.Children {
  const samples = numericOrUndefined(row.prompt_samples);
  const total = numericOrUndefined(row.responses);
  if (samples === undefined || total === undefined || samples <= 0 || samples >= total) return undefined;
  return m('span.ap-muted', ` (${samples.toLocaleString('en-US')}/${total.toLocaleString('en-US')} responses)`);
}

function hasRecordedCost(row: Row | undefined): boolean {
  return numericOrUndefined(row?.cost_usd) !== undefined;
}

function costCoverage(row: Row): m.Children {
  const samples = numericOrUndefined(row.cost_samples);
  const total = numericOrUndefined(row.responses);
  if (samples === undefined || total === undefined || samples <= 0 || samples >= total) return undefined;
  return m('span.ap-muted', ` (${samples.toLocaleString('en-US')}/${total.toLocaleString('en-US')} responses)`);
}

const DELTA_KINDS: Record<string, DeltaKind> = {
  input_tokens: 'tokens', prompt_tokens: 'tokens', cache_read_tokens: 'tokens',
  output_tokens: 'tokens', peak_context: 'tokens',
  cost_usd: 'cost', cost_input_usd: 'cost', cost_output_usd: 'cost',
  cost_cache_read_usd: 'cost', cost_cache_write_usd: 'cost', auxiliary_cost_usd: 'cost',
  tokens_per_s: 'rate', context_share: 'share', duration_ms: 'duration',
  model_busy_ms: 'duration', turns: 'count', root_turns: 'count', completed_turns: 'count',
  responses: 'count', model_calls: 'count', tools: 'count',
  subagents: 'count', peak_model_responses: 'count', incomplete: 'count',
  first_content_ms: 'duration', work_ms: 'duration', longest_ms: 'duration',
  calls: 'count', errors: 'count',
  total_turn_ms: 'duration', avg_turn_ms: 'duration', longest_turn_ms: 'duration',
  models_only_ms: 'duration', tools_only_ms: 'duration', overlap_ms: 'duration',
  unattributed_ms: 'duration', avg_responses_per_turn: 'rate', avg_tools_per_turn: 'rate',
  harness_cpu_ms: 'duration', child_cpu_ms: 'duration', total_cpu_ms: 'duration',
  runnable_delay_ms: 'duration', uninterruptible_ms: 'duration', wait_ms: 'duration',
  io_wait_ms: 'duration', running_ms: 'duration', runnable_ms: 'duration', cpu_ms: 'duration',
  child_processes: 'count', spawned_children: 'count', instances: 'count',
  thread_count: 'count', perf_samples: 'count', host_forks: 'count',
  major_page_faults: 'count', concurrent_calls: 'count',
  peak_tree_rss_bytes: 'bytes', peak_rss_bytes: 'bytes',
  host_cpu_busy_pct: 'percent', host_cpu_iowait_pct: 'percent',
  min_mem_available_pct: 'percent',
};

const DELTA_POLARITIES: Record<string, MetricPolarity> = {
  tokens_per_s: 'higher_is_better',
  min_mem_available_pct: 'higher_is_better',
  duration_ms: 'lower_is_better',
  first_content_ms: 'lower_is_better',
  model_busy_ms: 'lower_is_better',
  peak_context: 'lower_is_better',
  context_share: 'lower_is_better',
  input_tokens: 'lower_is_better',
  prompt_tokens: 'lower_is_better',
  cache_read_tokens: 'neutral',
  output_tokens: 'lower_is_better',
  cost_usd: 'lower_is_better',
  cost_input_usd: 'lower_is_better',
  cost_output_usd: 'lower_is_better',
  cost_cache_read_usd: 'lower_is_better',
  cost_cache_write_usd: 'lower_is_better',
  auxiliary_cost_usd: 'lower_is_better',
  work_ms: 'lower_is_better',
  longest_ms: 'lower_is_better',
  errors: 'lower_is_better',
  incomplete: 'lower_is_better',
  total_turn_ms: 'lower_is_better',
  avg_turn_ms: 'lower_is_better',
  longest_turn_ms: 'lower_is_better',
  models_only_ms: 'lower_is_better',
  tools_only_ms: 'lower_is_better',
  overlap_ms: 'lower_is_better',
  unattributed_ms: 'lower_is_better',
  harness_cpu_ms: 'lower_is_better',
  child_cpu_ms: 'lower_is_better',
  total_cpu_ms: 'lower_is_better',
  runnable_delay_ms: 'lower_is_better',
  uninterruptible_ms: 'lower_is_better',
  wait_ms: 'lower_is_better',
  io_wait_ms: 'lower_is_better',
  running_ms: 'lower_is_better',
  runnable_ms: 'lower_is_better',
  cpu_ms: 'lower_is_better',
  child_processes: 'lower_is_better',
  spawned_children: 'lower_is_better',
  host_forks: 'lower_is_better',
  major_page_faults: 'lower_is_better',
  peak_tree_rss_bytes: 'lower_is_better',
  peak_rss_bytes: 'lower_is_better',
  host_cpu_busy_pct: 'lower_is_better',
  host_cpu_iowait_pct: 'lower_is_better',
  turns: 'neutral',
  root_turns: 'neutral',
  completed_turns: 'neutral',
  responses: 'neutral',
  model_calls: 'neutral',
  tools: 'neutral',
  calls: 'neutral',
  subagents: 'neutral',
  peak_model_responses: 'neutral',
  avg_responses_per_turn: 'neutral',
  avg_tools_per_turn: 'neutral',
  instances: 'neutral',
  thread_count: 'neutral',
  perf_samples: 'neutral',
  concurrent_calls: 'neutral',
};

/** Everything about one profile that UI state files keep. The names of other
 * views of a profile start with this, so they are reset together. */
export const PROFILE_STATE = 'agentprof.profile';

export class ProfileViews {
  private scope: ProfileScope = {data: {}, deltaMode: 'both'};
  private readonly state;
  private readonly expandedSessions;
  private readonly expandedScripts;
  private readonly showAllTables;

  constructor(
    private readonly host: ViewHost,
    private readonly actions: ProfileActions = {},
  ) {
    this.state = viewState(host, PROFILE_STATE);
    this.expandedSessions = this.state.ids('sessions');
    this.expandedScripts = this.state.ids('scripts');
    this.showAllTables = this.state.names('showAll');
  }

  private tableSort(id: string) {
    return this.state.part('sort').optional(id, isTableSort);
  }

  /** Selects what the cards draw from now on. Sorting and open rows are kept. */
  show(scope: ProfileScope): void {
    this.scope = scope;
  }

  /** Closes all rows and forgets sorting, for example for another profile. */
  reset(): void {
    this.state.clear();
  }

  private facts() {
    const {data, baselineData, profiles, profileId} = this.scope;
    const summary = data.summary?.rows?.[0];
    const systemSummary = data.system_summary?.rows?.[0];
    const baselineSummary = baselineData?.summary?.rows?.[0];
    const profile = profiles?.find(row => number(row.capture_id) === profileId);
    const baselineProfile = this.baselineRowFor();
    return {
      summary, systemSummary, baselineSummary, baselineData, profile, baselineProfile,
      comparingProfile: baselineProfile !== undefined && profile !== undefined &&
        number(profile.capture_id) !== number(baselineProfile.capture_id),
      aligned: summary !== undefined && number(summary.clock_errors) === 0,
      baselineAligned: baselineSummary !== undefined && number(baselineSummary.clock_errors) === 0,
      singleModel: summary !== undefined && number(summary.sessions) === 1 && number(summary.single_model) === 1,
      hasSystemData: number(systemSummary?.has_system_data) === 1,
      unalignedSystem: number(systemSummary?.unaligned_system_machine) === 1,
      scope: number(summary?.subagents) > 0 ? 'this profile and its subagents' : 'this profile',
    };
  }

  /** Headline numbers and the session row. */
  overviewCard(inference?: m.Children): m.Children {
    const {summary, profile, baselineProfile, comparingProfile, aligned} = this.facts();
    const run = this.scope.data.runs?.rows?.[0] ?? profile;
    const curCost = numericOrUndefined(run?.cost_usd);
    const baseCost = comparingProfile ? numericOrUndefined(baselineProfile?.cost_usd) : undefined;
    const showCostHeadline = curCost !== undefined || baseCost !== undefined;
    const costSamples = numericOrUndefined(run?.cost_samples);
    const responseCount = numericOrUndefined(run?.responses);
    const auxCost = numericOrUndefined(run?.auxiliary_cost_usd);
    return this.card('What happened in this profile?',
      number(summary?.subagents) > 0 ? 'Profile totals including subagent sessions.' : 'Profile totals and session summary.', [
      inference,
      this.section('headline', ([headline]) => {
        if (!headline) return null;
        const curRate = numericOrUndefined(headline.output_tokens_per_s);
        const baseRate = comparingProfile ? numericOrUndefined(baselineProfile?.tokens_per_s) : undefined;
        const curWall = aligned ? numericOrUndefined(headline.wall_window_ms) : undefined;
        const baseWall = comparingProfile && aligned ? numericOrUndefined(baselineProfile?.duration_ms) : undefined;
        const baseBusyFrac = comparingProfile && aligned ? baselineBusyShare(baselineProfile) : undefined;
        return m(showCostHeadline ? '.ap-headline-row.ap-headline-row--5' : '.ap-headline-row',
        headlineMetric('TOKENS/S', headline.output_tokens_per_s === null ? 'Not recorded' :
          number(headline.output_tokens_per_s).toLocaleString('en-US', {maximumFractionDigits: 1}),
        'Reported output tokens divided by the summed durations of responses with output usage.',
        [curRate !== undefined && baseRate !== undefined
          ? parallelBarPair(curRate, baseRate, undefined,
            `${curRate.toLocaleString('en-US', {maximumFractionDigits: 1})} tok/s vs baseline ${baseRate.toLocaleString('en-US', {maximumFractionDigits: 1})} tok/s`)
          : undefined,
        profile && this.deltaSpan(profile, 'tokens_per_s', baselineProfile)]),
        headlineMetric('WALL WINDOW', aligned ? duration(headline.wall_window_ms) : 'Unavailable',
          'Elapsed time from the first recorded event to the last in this profile.',
          [curWall !== undefined && baseWall !== undefined
            ? parallelBarPair(curWall, baseWall, undefined,
              `${duration(curWall)} vs baseline ${duration(baseWall)}`)
            : undefined,
          aligned && profile ? this.deltaSpan(profile, 'duration_ms', baselineProfile) : undefined]),
        headlineMetric('MODEL BUSY', aligned ? duration(headline.model_busy_ms) : 'Unavailable',
          'Time when at least one measured model response was active; overlapping responses count once.',
          [aligned && headline.model_busy_ms !== null && number(headline.wall_window_ms) > 0 ?
            shareBar(number(headline.model_busy_ms) / number(headline.wall_window_ms),
              'Share of this profile’s wall window', true, baseBusyFrac) : undefined,
            aligned && profile ? this.deltaSpan(profile, 'model_busy_ms', baselineProfile) : undefined]),
        headlineMetric('PEAK RESPONSES', aligned ? value(headline.peak_model_responses) : 'Unavailable',
          'Maximum simultaneous measured model-response spans in this profile.',
          aligned && profile ? this.deltaSpan(profile, 'peak_model_responses', baselineProfile) : undefined),
        showCostHeadline && headlineMetric('TOTAL COST', formatCostUsd(curCost),
          'Total recorded USD spend across responses, subagents, compactions, and nested model calls.',
          [curCost !== undefined && baseCost !== undefined
            ? parallelBarPair(curCost, baseCost, undefined,
              `${formatCostUsd(curCost)} vs baseline ${formatCostUsd(baseCost)}`)
            : undefined,
          run ? this.deltaSpan(run, 'cost_usd', baselineProfile) : undefined,
          costSamples !== undefined && responseCount !== undefined && costSamples > 0 && costSamples < responseCount
            ? m('span.ap-muted', `${costSamples.toLocaleString('en-US')}/${responseCount.toLocaleString('en-US')} responses priced`)
            : auxCost !== undefined && auxCost > 0
              ? m('span.ap-muted', `Includes ${formatCostUsd(auxCost)} compaction/helper`)
              : undefined]));
      }),
      m('h3.ap-subheading', 'Session'),
      this.section('runs', rows => this.section('session_activity', seriesRows => {
        const seriesByCapture = activitySeries(seriesRows);
        const showCost = rows.some(hasRecordedCost) || hasRecordedCost(baselineProfile);
        const columns: [string, string][] = [
          ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
          ['prompt_tokens', 'Prompt tokens'], ['cache_read_tokens', 'Cache read'],
          ['output_tokens', 'Output tokens'],
          ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
          ['tokens_per_s', 'Tokens/s'], ['context_share', 'Context usage'],
          ['duration_ms', 'Recorded window'], ['model_busy_ms', 'Model busy'],
        ];
        return m(showCost ? '.ap-session-summary.ap-session-summary--with-cost' : '.ap-session-summary',
          this.table(rows, columns, this.host, aligned, seriesByCapture, baselineProfile, 'summary-runs'));
      })),
      m('p.ap-muted', 'Session totals include subagents. Tokens/s uses measured responses with output tokens.'),
      comparingProfile && m('p.ap-muted',
        `Green/red deltas indicate direction (higher tokens/s, or lower ${showCostHeadline ? 'cost, ' : ''}latency, tokens, context usage, and errors). Profiles may be different tasks, models, or harnesses; a difference is not evidence that one run was better.`),
    ], 'Sessions');
  }

  costCard(): m.Children {
    const {profile, baselineProfile, baselineData, comparingProfile, scope} = this.facts();
    const run = this.scope.data.runs?.rows?.[0] ?? profile;
    const baseRun = comparingProfile ? (baselineData?.runs?.rows?.[0] ?? baselineProfile) : undefined;
    if (!hasRecordedCost(run) && !hasRecordedCost(baseRun)) return null;
    return this.card('Where did the money go?', `Recorded USD spend across ${scope}. Unrecorded events are excluded rather than treated as $0.`,
      this.section('runs', ([row]) => {
        if (!row) return null;
        const curTotal = numericOrUndefined(row.cost_usd);
        const baseTotal = numericOrUndefined(baseRun?.cost_usd);
        if (curTotal === undefined && baseTotal === undefined) return null;
        if (curTotal === undefined) {
          return answer(`Cost was not recorded in this profile (baseline: ${formatCostUsd(baseTotal)}).`);
        }
        const curInput = numericOrUndefined(row.cost_input_usd);
        const curWrite = numericOrUndefined(row.cost_cache_write_usd);
        const curRead = numericOrUndefined(row.cost_cache_read_usd);
        const curOutput = numericOrUndefined(row.cost_output_usd);
        const curAux = numericOrUndefined(row.auxiliary_cost_usd);
        const hasSplit = curInput !== undefined || curWrite !== undefined || curRead !== undefined || curOutput !== undefined;
        const baseInput = numericOrUndefined(baseRun?.cost_input_usd);
        const baseWrite = numericOrUndefined(baseRun?.cost_cache_write_usd);
        const baseRead = numericOrUndefined(baseRun?.cost_cache_read_usd);
        const baseOutput = numericOrUndefined(baseRun?.cost_output_usd);
        const baseAux = numericOrUndefined(baseRun?.auxiliary_cost_usd);
        const baseHasSplit = baseRun !== undefined &&
          (baseInput !== undefined || baseWrite !== undefined || baseRead !== undefined || baseOutput !== undefined);
        const segments: [string, number, string, number | undefined][] = [];
        if (hasSplit || baseHasSplit) {
          segments.push(
            ['Uncached input', curInput ?? 0, 'cost-input', baseHasSplit ? (baseInput ?? 0) : undefined],
            ['Cache write', curWrite ?? 0, 'cost-cache-write', baseHasSplit ? (baseWrite ?? 0) : undefined],
            ['Cache read', curRead ?? 0, 'cost-cache-read', baseHasSplit ? (baseRead ?? 0) : undefined],
            ['Output', curOutput ?? 0, 'cost-output', baseHasSplit ? (baseOutput ?? 0) : undefined],
          );
          const curSplitSum = (curInput ?? 0) + (curWrite ?? 0) + (curRead ?? 0) + (curOutput ?? 0);
          const curOther = Math.max(0, curTotal - curSplitSum);
          const baseOther = baseHasSplit && baseTotal !== undefined
            ? Math.max(0, baseTotal - ((baseInput ?? 0) + (baseWrite ?? 0) + (baseRead ?? 0) + (baseOutput ?? 0)))
            : undefined;
          if (curOther > 0.00005 || (baseOther !== undefined && baseOther > 0.00005)) {
            segments.push(['Other / unsplit', curOther, 'cost-other', baseOther]);
          }
        }
        const hasBase = baseTotal !== undefined && (curTotal > 0 || baseTotal > 0);
        const scale = hasBase ? Math.max(curTotal, baseTotal) : curTotal;
        const totalDelta = baseTotal !== undefined
          ? renderDelta(deltaInfo(curTotal, baseTotal, 'cost', this.scope.deltaMode, 'lower_is_better'),
            `Baseline value: ${formatCostUsd(baseTotal)}`)
          : undefined;
        const meterBar = (items: [string, number, string][], barTotal: number, labelPrefix: string) =>
          barTotal > 0 ? m('.ap-meter', {
            role: 'img',
            'aria-label': `${labelPrefix}${items.map(([name, usd]) => `${name}: ${formatCostUsd(usd)}`).join(', ')}`,
            style: scale > 0 && barTotal < scale ? {width: `${Math.max(2, barTotal / scale * 100).toFixed(1)}%`} : undefined,
          }, items.map(([name, usd, cls]) => m(`span.ap-${cls}`, {
            style: {width: `${usd / barTotal * 100}%`},
            title: `${name}: ${formatCostUsd(usd)} (${(usd / barTotal * 100).toFixed(1)}%)`,
          }))) : m('.ap-meter.ap-meter--empty');
        const topSeg = hasSplit && curTotal > 0
          ? [...segments].sort((a, b) => b[1] - a[1])[0]
          : undefined;
        const summaryLine = topSeg && topSeg[1] > 0
          ? `${topSeg[0]} accounts for ${(topSeg[1] / curTotal * 100).toFixed(1)}% (${formatCostUsd(topSeg[1])}) of ${formatCostUsd(curTotal)} recorded spend.`
          : `${formatCostUsd(curTotal)} recorded spend across ${scope}.`;
        const samples = numericOrUndefined(row.cost_samples);
        const totalResponses = numericOrUndefined(row.responses);
        return [
          answer(summaryLine),
          m(Card, {className: 'ap-meter-card'},
            m('.ap-label', 'Recorded spend breakdown'),
            m('.ap-compare-headline',
              m('strong.ap-meter-value', formatCostUsd(curTotal)),
              totalDelta),
            segments.length > 0 && (hasBase && baseHasSplit ? m('.ap-compare-bars-stack',
              m('.ap-compare-bar-row',
                m('span.ap-compare-bar-row__label', 'Current'),
                m('.ap-compare-bar-row__track', meterBar(segments.map(([name, usd, cls]) => [name, usd, cls]), curTotal, '')),
                m('span.ap-compare-bar-row__value', formatCostUsd(curTotal))),
              m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
                m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), 'Baseline'),
                m('.ap-compare-bar-row__track', meterBar(segments.map(([name, , cls, busd]) => [name, busd ?? 0, cls]), baseTotal, 'Baseline: ')),
                m('span.ap-compare-bar-row__value', formatCostUsd(baseTotal))))
              : curTotal > 0 ? meterBar(segments.map(([name, usd, cls]) => [name, usd, cls]), curTotal, '') : null),
            segments.length > 0 && m('.ap-legend', segments.map(([name, usd, cls, busd]) => m('span',
              m(`i.ap-${cls}`),
              `${name}: ${formatCostUsd(usd)}`,
              busd !== undefined && renderDelta(
                deltaInfo(usd, busd, 'cost', this.scope.deltaMode, 'lower_is_better'),
                `Baseline ${name}: ${formatCostUsd(busd)}`,
                '')))),
            !hasSplit && m('p.ap-muted', 'Per-category cost breakdown (input, cache write, cache read, output) was not recorded in this trace.'),
            ((curAux !== undefined && curAux > 0) || (baseAux !== undefined && baseAux > 0)) && m('p.ap-muted',
              `Includes ${formatCostUsd(curAux ?? 0)} from compactions and helper model calls.`,
              baseAux !== undefined && renderDelta(
                deltaInfo(curAux ?? 0, baseAux, 'cost', this.scope.deltaMode, 'lower_is_better'),
                `Baseline compaction/helper cost: ${formatCostUsd(baseAux)}`))),
          samples !== undefined && totalResponses !== undefined && samples > 0 && samples < totalResponses && m('p.ap-muted',
            `Cost was recorded for ${samples.toLocaleString('en-US')} of ${totalResponses.toLocaleString('en-US')} assistant responses.`),
        ];
      }), 'Sessions');
  }

  activityCard(): m.Children {
    const {summary, systemSummary, hasSystemData, baselineData, comparingProfile, aligned, baselineSummary, baselineAligned, scope} = this.facts();
    return this.card('Where was time spent?', `Measured model-response and completed tool intervals across ${scope}. Concurrent work is counted once.`,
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
          ? renderDelta(deltaInfo(total, baseTotal, 'duration', this.scope.deltaMode, 'lower_is_better'),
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
              deltaInfo(ms, bms, 'duration', this.scope.deltaMode, 'lower_is_better'),
              `Baseline ${name}: ${duration(bms)}`,
              '')))),
          hasSystemData && systemSummary && number(systemSummary.has_thread_state) > 0 && m('p.ap-muted',
            `OS execution: ${duration(systemSummary.harness_cpu_ms)} harness CPU · ${duration(systemSummary.child_cpu_ms)} child CPU · ${duration(systemSummary.runnable_delay_ms)} runnable · ${duration(systemSummary.uninterruptible_ms)} D-state I/O`)),
          m('p.ap-muted', 'Provider response-header time is not full request latency. Missing model durations and unfinished tools are excluded.')];
      }));
  }

  contextSummaryCard(): m.Children {
    const {baselineData, comparingProfile} = this.facts();
    return this.card('What filled the context?', 'Combined composition from each session’s latest recorded breakdown.',
      this.section('context_latest', rows => contextSummary(
        rows, comparingProfile ? baselineData?.context_latest?.rows : undefined, this.scope.deltaMode), true), 'Context');
  }

  modelsCard(): m.Children {
    const {singleModel, scope} = this.facts();
    return this.card(singleModel ? 'How responsive was the model?' : 'How responsive were model responses?', `Responses grouped by provider and model across ${scope}. Token totals include reported usage only. First content is measured from message start and may include thinking or tool calls; it is not provider-measured time to first token.`, this.modelsTable(), 'Turns');
  }

  topToolsCard(): m.Children {
    const {scope} = this.facts();
    return this.card('Which tools took the most time?', `Completed tool work across ${scope}. Work can overlap; its sum is not elapsed wall time.`, this.toolsTable(), 'Tools');
  }

  parallelCard(): m.Children {
    const {aligned, scope} = this.facts();
    return this.card('Was work happening in parallel?', `Concurrency of completed tools across ${scope}, over their measured active time.`,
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
      ]));
  }

  /** Host and process summary, when a system trace was recorded with the agent. */
  hostCard(): m.Children {
    const {systemSummary, baselineData, comparingProfile, hasSystemData, unalignedSystem, scope} = this.facts();
    const rawBaseSys = comparingProfile ? baselineData?.system_summary?.rows?.[0] : undefined;
    const baseSys = rawBaseSys && number(rawBaseSys.has_system_data) === 1 ? rawBaseSys : undefined;
    const curHasThread = number(systemSummary?.has_thread_state) > 0;
    const baseThreadSys = curHasThread && baseSys && number(baseSys.has_thread_state) > 0 ? baseSys : undefined;
    const curWaitMs = curHasThread
      ? (numericOrUndefined(systemSummary?.wait_ms) ??
        (number(systemSummary?.runnable_delay_ms) + number(systemSummary?.uninterruptible_ms)))
      : undefined;
    const baseWaitMs = baseThreadSys
      ? (numericOrUndefined(baseThreadSys.wait_ms) ??
        (number(baseThreadSys.runnable_delay_ms) + number(baseThreadSys.uninterruptible_ms)))
      : undefined;
    const curHarness = curHasThread ? numericOrUndefined(systemSummary?.harness_cpu_ms) : undefined;
    const baseHarness = baseThreadSys ? numericOrUndefined(baseThreadSys.harness_cpu_ms) : undefined;
    const curChild = curHasThread ? numericOrUndefined(systemSummary?.child_cpu_ms) : undefined;
    const baseChild = baseThreadSys ? numericOrUndefined(baseThreadSys.child_cpu_ms) : undefined;
    const curHostBusy = numericOrUndefined(systemSummary?.host_cpu_busy_pct);
    const baseHostBusy = baseSys ? numericOrUndefined(baseSys.host_cpu_busy_pct) : undefined;
    return (hasSystemData || unalignedSystem) && systemSummary && this.card(
      'How did the host and processes perform?',
      `Companion Linux system trace aligned to ${scope}.`,
      [
        systemCoverageBadges(systemSummary),
        unalignedSystem && answer(
          'A system trace was loaded on a different machine ID than this capture. Stamp machine_id (or capture with AgentProf’s tracebox collector) to align processes and scheduling.'),
        hasSystemData && m('.ap-headline-row',
          headlineMetric('HARNESS CPU',
            curHasThread ? duration(systemSummary.harness_cpu_ms) : 'Not recorded',
            'CPU running time of the harness process across the capture window (requires kernel scheduling).',
            [curHarness !== undefined && baseHarness !== undefined
              ? parallelBarPair(curHarness, baseHarness, undefined,
                `${duration(curHarness)} vs baseline ${duration(baseHarness)}`)
              : undefined,
            this.deltaSpan(systemSummary, 'harness_cpu_ms', baseThreadSys)]),
          headlineMetric('CHILD TOOL CPU',
            curHasThread ? duration(systemSummary.child_cpu_ms) : 'Not recorded',
            'CPU running time of spawned tool child and descendant processes.',
            [curChild !== undefined && baseChild !== undefined
              ? parallelBarPair(curChild, baseChild, undefined,
                `${duration(curChild)} vs baseline ${duration(baseChild)}`)
              : undefined,
            this.deltaSpan(systemSummary, 'child_cpu_ms', baseThreadSys),
            m('span.ap-muted', `${value(systemSummary.child_processes)} spawned child process${number(systemSummary.child_processes) === 1 ? '' : 'es'}`),
            this.deltaSpan(systemSummary, 'child_processes', baseSys)]),
          headlineMetric('RUNNABLE + I/O WAIT',
            curHasThread ? duration(curWaitMs) : 'Not recorded',
            'Time threads waited in the CPU run queue or in uninterruptible sleep (D-state).',
            [curWaitMs !== undefined && baseWaitMs !== undefined
              ? parallelBarPair(curWaitMs, baseWaitMs, undefined,
                `${duration(curWaitMs)} vs baseline ${duration(baseWaitMs)}`)
              : undefined,
            curWaitMs !== undefined && baseWaitMs !== undefined
              ? renderDelta(deltaInfo(curWaitMs, baseWaitMs, 'duration', this.scope.deltaMode, 'lower_is_better'),
                `Baseline value: ${duration(baseWaitMs)}`)
              : undefined,
            curHasThread
              ? m('span.ap-muted', `Runnable ${duration(systemSummary.runnable_delay_ms)} · D-state ${duration(systemSummary.uninterruptible_ms)}`)
              : undefined]),
          headlineMetric('HOST CPU & MEMORY',
            formatPct(systemSummary.host_cpu_busy_pct),
            'Host-wide CPU busy percentage across the capture window and peak process-tree RSS.',
            [curHostBusy !== undefined && baseHostBusy !== undefined
              ? parallelBarPair(curHostBusy, baseHostBusy, 100,
                `${formatPct(curHostBusy)} vs baseline ${formatPct(baseHostBusy)}`)
              : undefined,
            this.deltaSpan(systemSummary, 'host_cpu_busy_pct', baseSys),
            m('span.ap-muted', [
              systemSummary.peak_tree_rss_bytes !== null && systemSummary.peak_tree_rss_bytes !== undefined
                ? `Tree RSS ${formatBytes(systemSummary.peak_tree_rss_bytes)}` : undefined,
              systemSummary.min_mem_available_pct !== null && systemSummary.min_mem_available_pct !== undefined
                ? `Min free ${formatPct(systemSummary.min_mem_available_pct)}` : undefined,
            ].filter(Boolean).join(' · ') || 'Host counters'),
            this.deltaSpan(systemSummary, 'peak_tree_rss_bytes', baseSys)])),
      ], 'System');
  }

  healthCard(): m.Children {
    const {summary, aligned, scope} = this.facts();
    return this.card('Is the recording complete?', `Capture health across ${scope}. Missing measurements remain unknown; incomplete operations are separate from observed errors.`, [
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
    ]);
  }

  /** Cross-profile turn comparison scorecard and root-turn table on the Turns tab. */
  turnComparisonCard(): m.Children {
    const {comparingProfile, baselineData, aligned, baselineAligned} = this.facts();
    if (!comparingProfile) return null;
    const curState = this.scope.data.turn_summary;
    const baseState = baselineData?.turn_summary;
    if (!curState?.rows && !curState?.error) return null;
    const cur = curState.rows?.[0];
    const base = baseState?.rows?.[0];
    if (!cur || (number(cur.turns) === 0 && number(base?.turns) === 0)) return null;
    const showCost = hasRecordedCost(cur) || hasRecordedCost(base);
    const curTotalMs = numericOrUndefined(cur.total_turn_ms);
    const baseTotalMs = numericOrUndefined(base?.total_turn_ms);
    const curAvgMs = numericOrUndefined(cur.avg_turn_ms);
    const baseAvgMs = numericOrUndefined(base?.avg_turn_ms);
    const curRespPerTurn = numericOrUndefined(cur.avg_responses_per_turn);
    const baseRespPerTurn = numericOrUndefined(base?.avg_responses_per_turn);
    const curToolsPerTurn = numericOrUndefined(cur.avg_tools_per_turn);
    const baseToolsPerTurn = numericOrUndefined(base?.avg_tools_per_turn);
    const curCost = numericOrUndefined(cur.cost_usd);
    const baseCost = numericOrUndefined(base?.cost_usd);

    const fmtRate = (v: number | undefined) =>
      v === undefined ? 'Not recorded' : v.toLocaleString('en-US', {maximumFractionDigits: 1});
    const segments: [string, number, string, number | undefined][] = [
      ['Model', number(cur.models_only_ms), 'model', base ? number(base.models_only_ms) : undefined],
      ['Tools', number(cur.tools_only_ms), 'tool', base ? number(base.tools_only_ms) : undefined],
      ['Overlap', number(cur.overlap_ms), 'overlap', base ? number(base.overlap_ms) : undefined],
      ['Unattributed', number(cur.unattributed_ms), 'sys-gap', base ? number(base.unattributed_ms) : undefined],
    ];
    const segTotal = segments.reduce((n, [, ms]) => n + ms, 0);
    const baseSegTotal = base ? segments.reduce((n, [, , , bms]) => n + (bms ?? 0), 0) : undefined;
    const hasBaseBar = aligned && baselineAligned && baseSegTotal !== undefined && (segTotal > 0 || baseSegTotal > 0);
    const barScale = hasBaseBar ? Math.max(segTotal, baseSegTotal) : segTotal;
    const meterBar = (items: [string, number, string][], barTotal: number, labelPrefix: string) =>
      barTotal > 0 ? m('.ap-meter', {
        role: 'img',
        'aria-label': `${labelPrefix}${items.map(([name, ms]) => `${name}: ${duration(ms)}`).join(', ')}`,
        style: barScale > 0 && barTotal < barScale
          ? {width: `${Math.max(2, barTotal / barScale * 100).toFixed(1)}%`} : undefined,
      }, items.map(([name, ms, cls]) => m(`span.ap-${cls}`, {
        style: {width: `${ms / barTotal * 100}%`},
        title: `${name}: ${duration(ms)} (${(ms / barTotal * 100).toFixed(1)}%)`,
      }))) : m('.ap-meter.ap-meter--empty');

    const normalizeTurnRow = (row: Row, sysByPrompt?: Map<number, Row>): Row => {
      const durMs = numericOrUndefined(row.duration_ms) ??
        (row.display_end_ts != null && row.start_ts != null
          ? Number(BigInt(row.display_end_ts as bigint) - BigInt(row.start_ts as bigint)) / 1e6 : null);
      const sys = sysByPrompt?.get(number(row.prompt_id));
      const hasCpu = sys !== undefined && (sys.harness_cpu_ms != null || sys.child_cpu_ms != null);
      return {
        ...row,
        turn_label: `Turn ${value(row.turn_number)}`,
        duration_ms: durMs,
        models_only_ms: number(row.models_only_ns) / 1e6,
        tools_only_ms: number(row.tools_only_ns) / 1e6,
        cpu_ms: hasCpu ? number(sys!.harness_cpu_ms) + number(sys!.child_cpu_ms) : null,
      };
    };
    const curSysByPrompt = this.scope.data.system_turns?.rows
      ? new Map(this.scope.data.system_turns.rows.map(r => [number(r.prompt_id), r])) : undefined;
    const baseSysByPrompt = baselineData?.system_turns?.rows
      ? new Map(baselineData.system_turns.rows.map(r => [number(r.prompt_id), r])) : undefined;
    const curRootTurns = (this.scope.data.turns?.rows ?? [])
      .filter(r => number(r.is_subagent) === 0)
      .map(r => normalizeTurnRow(r, curSysByPrompt));
    const baseRootTurns = (baselineData?.turns?.rows ?? [])
      .filter(r => number(r.is_subagent) === 0)
      .map(r => normalizeTurnRow(r, baseSysByPrompt));
    const baseByTurn = baseRootTurns.length > 0
      ? {key: 'turn_number', rows: new Map(baseRootTurns.map(r => [value(r.turn_number), r]))}
      : undefined;
    const showTurnCpu = curRootTurns.some(r => r.cpu_ms != null) || baseRootTurns.some(r => r.cpu_ms != null);
    const turnCols: [string, string][] = [
      ['turn_label', 'Turn'], ['duration_ms', 'Duration'],
      ['models_only_ms', 'Model'], ['tools_only_ms', 'Tools'],
      ['model_calls', 'Responses'], ['tools', 'Tool calls'],
      ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
      ...(showTurnCpu ? [['cpu_ms', 'System CPU'] as [string, string]] : []),
    ];

    return this.card('How do turns compare?',
      'Profile turn totals and matching root turns compared against the pinned baseline. Individual turns are matched by turn number across root sessions.',
      [
        m(showCost ? '.ap-headline-row.ap-headline-row--5' : '.ap-headline-row',
          headlineMetric('TOTAL TURN TIME', aligned ? duration(cur.total_turn_ms) : 'Unavailable',
            'Sum of observed turn durations across this profile.',
            [aligned && curTotalMs !== undefined && baseTotalMs !== undefined
              ? parallelBarPair(curTotalMs, baseTotalMs, undefined,
                `${duration(curTotalMs)} vs baseline ${duration(baseTotalMs)}`)
              : undefined,
            aligned ? this.deltaSpan(cur, 'total_turn_ms', base) : undefined,
            m('span.ap-muted', `${value(cur.turns)} turn${number(cur.turns) === 1 ? '' : 's'}`),
            this.deltaSpan(cur, 'turns', base)]),
          headlineMetric('AVG TURN', aligned ? duration(cur.avg_turn_ms) : 'Unavailable',
            'Mean observed turn duration across this profile.',
            [aligned && curAvgMs !== undefined && baseAvgMs !== undefined
              ? parallelBarPair(curAvgMs, baseAvgMs, undefined,
                `${duration(curAvgMs)} vs baseline ${duration(baseAvgMs)}`)
              : undefined,
            aligned ? this.deltaSpan(cur, 'avg_turn_ms', base) : undefined,
            aligned && cur.longest_turn_ms != null
              ? m('span.ap-muted', `Longest ${duration(cur.longest_turn_ms)}`)
              : undefined]),
          headlineMetric('RESPONSES / TURN', fmtRate(curRespPerTurn),
            'Average assistant responses per turn.',
            [curRespPerTurn !== undefined && baseRespPerTurn !== undefined
              ? parallelBarPair(curRespPerTurn, baseRespPerTurn, undefined,
                `${fmtRate(curRespPerTurn)} vs baseline ${fmtRate(baseRespPerTurn)}`)
              : undefined,
            this.deltaSpan(cur, 'avg_responses_per_turn', base),
            m('span.ap-muted', `${value(cur.model_calls)} total`),
            this.deltaSpan(cur, 'model_calls', base)]),
          headlineMetric('TOOLS / TURN', fmtRate(curToolsPerTurn),
            'Average tool executions per turn.',
            [curToolsPerTurn !== undefined && baseToolsPerTurn !== undefined
              ? parallelBarPair(curToolsPerTurn, baseToolsPerTurn, undefined,
                `${fmtRate(curToolsPerTurn)} vs baseline ${fmtRate(baseToolsPerTurn)}`)
              : undefined,
            this.deltaSpan(cur, 'avg_tools_per_turn', base),
            m('span.ap-muted', `${value(cur.tools)} total`),
            this.deltaSpan(cur, 'tools', base)]),
          showCost && headlineMetric('TURN COST', formatCostUsd(curCost),
            'Total recorded USD spend attributed to turns.',
            [curCost !== undefined && baseCost !== undefined
              ? parallelBarPair(curCost, baseCost, undefined,
                `${formatCostUsd(curCost)} vs baseline ${formatCostUsd(baseCost)}`)
              : undefined,
            this.deltaSpan(cur, 'cost_usd', base)])),
        aligned && segTotal > 0 && m(Card, {className: 'ap-meter-card'},
          m('.ap-label', 'Turn time breakdown'),
          m('.ap-compare-headline',
            m('strong.ap-meter-value', duration(segTotal)),
            baseSegTotal !== undefined && renderDelta(
              deltaInfo(segTotal, baseSegTotal, 'duration', this.scope.deltaMode, 'lower_is_better'),
              `Baseline value: ${duration(baseSegTotal)}`)),
          hasBaseBar ? m('.ap-compare-bars-stack',
            m('.ap-compare-bar-row',
              m('span.ap-compare-bar-row__label', 'Current'),
              m('.ap-compare-bar-row__track', meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), segTotal, '')),
              m('span.ap-compare-bar-row__value', duration(segTotal))),
            m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
              m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), 'Baseline'),
              m('.ap-compare-bar-row__track', meterBar(segments.map(([name, , cls, bms]) => [name, bms ?? 0, cls]), baseSegTotal, 'Baseline: ')),
              m('span.ap-compare-bar-row__value', duration(baseSegTotal))))
            : meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), segTotal, ''),
          m('.ap-legend', segments.map(([name, ms, cls, bms]) => m('span',
            m(`i.ap-${cls}`),
            `${name}: ${duration(ms)}`,
            bms !== undefined && renderDelta(
              deltaInfo(ms, bms, 'duration', this.scope.deltaMode, 'lower_is_better'),
              `Baseline ${name}: ${duration(bms)}`,
              ''))))),
        curRootTurns.length > 0 && [
          m('h3.ap-subheading', 'Root turns compared by turn number'),
          this.table(curRootTurns, turnCols, undefined, aligned, undefined, undefined, 'turns-compare', 25, 'turns', baseByTurn),
        ],
      ]);
  }

  /** The turn list, drawn by the caller once its rows are loaded. */
  turns(draw: (rows: Row[]) => m.Children): m.Children {
    return this.section('turns', rows => rows.length ? draw(rows) : undefined, true);
  }

  /** Shown with the turns when some work belongs to none of them. */
  unassignedTurnsNote(): m.Children {
    return this.section('turn_unassigned', ([row]) => row && number(row.events) > 0 &&
      m('p.ap-muted', `${value(row.events)} operations could not be attributed unambiguously to a turn. Inspect them in the ${this.host.live ? 'full timeline' : 'trace'}.`));
  }

  responsesCard(): m.Children {
    return this.card('Recorded model responses', 'First 200 responses; no user-turn boundaries are available in this recording.',
      this.section('responses', rows => {
        const showCost = rows.some(hasRecordedCost);
        const columns: [string, string][] = [
          ['session', 'Session'], ['model', 'Model'], ['first_content_ms', 'First content'],
          ['duration_ms', 'Message duration'], ['prompt_tokens', 'Prompt tokens'],
          ['cache_read_tokens', 'Cache read'], ['output_tokens', 'Output tokens'],
          ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
        ];
        return m(showCost ? '.ap-recorded-responses.ap-recorded-responses--with-cost' : '.ap-recorded-responses',
          this.table(rows, columns, this.host, true, undefined, undefined, 'responses'));
      }));
  }

  toolSummaryCard(): m.Children {
    return this.card('Tool summary', 'Completed work is the sum of completed tool durations; concurrent calls each contribute their full duration, so the sum is not elapsed wall time. Incomplete operations and script and model-call time are excluded. See Scripted tool use for scripts and the model calls they run.', this.toolsTable());
  }

  scriptsCard(): m.Children {
    const {summary} = this.facts();
    return number(summary?.scripts) > 0 && this.card('Scripted tool use',
      'Agent-written scripts and the tool calls they execute. A script\'s wall time includes the nested work it runs and is excluded from tool totals; nested calls are counted once in their own rows and in the script\'s nested-call count.',
      this.section('scripts', rows => this.section('script_calls', children => [
        this.scriptTable(rows, children, this.host),
        children.some(child => child.kind === 'model-call') && m('p.ap-muted',
          'Model-call intervals may include queue time; they are excluded from model-response speed and busy metrics. Calls first seen completed have no recorded start: their duration is not recorded, but the classifier answers, usage, and cost are.'),
      ], true)));
  }

  toolProcessesCard(): m.Children {
    const {hasSystemData} = this.facts();
    return hasSystemData && this.section('system_processes', rows => {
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
    }, true);
  }

  toolCallsCard(): m.Children {
    const {hasSystemData} = this.facts();
    return this.card('Slow and incomplete calls', 'Up to 500 calls, slowest 100 shown by default. Unfinished durations are not recorded; partial calls show only the observed interval.',
      this.section('slow', rows => {
        const sysByToolId = hasSystemData && this.scope.data.system_tools?.rows
          ? new Map(this.scope.data.system_tools.rows.map(r => [number(r.tool_id), r]))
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
        return this.table(mergedRows, columns, this.host, true, undefined, undefined, 'slow', 100, 'calls');
      }));
  }

  contextCard(): m.Children {
    const {baselineData} = this.facts();
    return this.card('Context over time',
      'Inspect up to the latest 2,000 observations and 500 largest item changes. The ' +
      (this.host.live ? 'timeline' : 'trace') + ' retains all data.', this.context(baselineData));
  }

  systemCard(): m.Children {
    const {scope, comparingProfile, baselineData} = this.facts();
    const rawBaseSys = comparingProfile ? baselineData?.system_summary?.rows?.[0] : undefined;
    const baseSys = rawBaseSys && number(rawBaseSys.has_system_data) === 1 ? rawBaseSys : undefined;
    return this.card('Companion system overview', `Host and OS process telemetry aligned to ${scope}. Missing data sources remain Not recorded rather than zero.`,
      this.section('system_summary', ([sys]) => {
        if (!sys || (number(sys.has_system_data) === 0 && number(sys.unaligned_system_machine) === 0)) {
          return m('p.ap-muted', 'No companion system trace data is loaded for this profile. Open a .system.pftrace file alongside the agent trace to inspect CPU scheduling, child processes, and host stats.');
        }
        const curHasThread = number(sys.has_thread_state) > 0;
        const baseThreadSys = curHasThread && baseSys && number(baseSys.has_thread_state) > 0 ? baseSys : undefined;
        const curHarness = curHasThread ? numericOrUndefined(sys.harness_cpu_ms) : undefined;
        const baseHarness = baseThreadSys ? numericOrUndefined(baseThreadSys.harness_cpu_ms) : undefined;
        const curChild = curHasThread ? numericOrUndefined(sys.child_cpu_ms) : undefined;
        const baseChild = baseThreadSys ? numericOrUndefined(baseThreadSys.child_cpu_ms) : undefined;
        const curRun = curHasThread ? numericOrUndefined(sys.runnable_delay_ms) : undefined;
        const baseRun = baseThreadSys ? numericOrUndefined(baseThreadSys.runnable_delay_ms) : undefined;
        const curDState = curHasThread ? numericOrUndefined(sys.uninterruptible_ms) : undefined;
        const baseDState = baseThreadSys ? numericOrUndefined(baseThreadSys.uninterruptible_ms) : undefined;

        const segments: [string, number, string, number | undefined][] = [
          ['Harness CPU', number(sys.harness_cpu_ms), 'sys-harness', baseThreadSys ? number(baseThreadSys.harness_cpu_ms) : undefined],
          ['Child CPU', number(sys.child_cpu_ms), 'sys-child', baseThreadSys ? number(baseThreadSys.child_cpu_ms) : undefined],
          ['Runnable delay', number(sys.runnable_delay_ms), 'sys-runnable', baseThreadSys ? number(baseThreadSys.runnable_delay_ms) : undefined],
          ['D-state I/O', number(sys.uninterruptible_ms), 'sys-iowait', baseThreadSys ? number(baseThreadSys.uninterruptible_ms) : undefined],
        ];
        const total = segments.reduce((n, [, ms]) => n + ms, 0);
        const baseTotal = baseThreadSys ? segments.reduce((n, [, , , bms]) => n + (bms ?? 0), 0) : undefined;
        const hasBaseBar = baseTotal !== undefined && (total > 0 || baseTotal > 0);
        const scale = hasBaseBar ? Math.max(total, baseTotal) : total;
        const meterBar = (items: [string, number, string][], barTotal: number, labelPrefix: string) =>
          barTotal > 0 ? m('.ap-meter', {
            role: 'img',
            'aria-label': `${labelPrefix}${items.map(([name, ms]) => `${name}: ${duration(ms)}`).join(', ')}`,
            style: scale > 0 && barTotal < scale ? {width: `${Math.max(2, barTotal / scale * 100).toFixed(1)}%`} : undefined,
          }, items.map(([name, ms, cls]) => m(`span.ap-${cls}`, {
            style: {width: `${ms / barTotal * 100}%`},
            title: `${name}: ${duration(ms)} (${(ms / barTotal * 100).toFixed(1)}%)`,
          }))) : m('.ap-meter.ap-meter--empty');

        return [
          systemCoverageBadges(sys),
          comparingProfile && rawBaseSys && !baseSys && m('p.ap-muted',
            'Baseline profile has no companion system trace; system deltas are unavailable.'),
          number(sys.unaligned_system_machine) > 0 && answer(
            'A system trace was loaded on a different machine ID than this capture. Stamp machine_id (or capture with AgentProf’s tracebox collector) to align processes and scheduling.'),
          number(sys.has_system_data) > 0 && [
            m('.ap-headline-row',
              headlineMetric('HARNESS CPU',
                curHasThread ? duration(sys.harness_cpu_ms) : 'Not recorded',
                'CPU running time of the harness process across the capture window.',
                [curHarness !== undefined && baseHarness !== undefined
                  ? parallelBarPair(curHarness, baseHarness, undefined,
                    `${duration(curHarness)} vs baseline ${duration(baseHarness)}`)
                  : undefined,
                this.deltaSpan(sys, 'harness_cpu_ms', baseThreadSys)]),
              headlineMetric('CHILD TOOL CPU',
                curHasThread ? duration(sys.child_cpu_ms) : 'Not recorded',
                'CPU running time of spawned tool child and descendant processes.',
                [curChild !== undefined && baseChild !== undefined
                  ? parallelBarPair(curChild, baseChild, undefined,
                    `${duration(curChild)} vs baseline ${duration(baseChild)}`)
                  : undefined,
                this.deltaSpan(sys, 'child_cpu_ms', baseThreadSys),
                m('span.ap-muted', `${value(sys.child_processes)} spawned child process${number(sys.child_processes) === 1 ? '' : 'es'}`),
                this.deltaSpan(sys, 'child_processes', baseSys)]),
              headlineMetric('RUNNABLE DELAY',
                curHasThread ? duration(sys.runnable_delay_ms) : 'Not recorded',
                'Time process-tree threads waited in the CPU run queue.',
                [curRun !== undefined && baseRun !== undefined
                  ? parallelBarPair(curRun, baseRun, undefined,
                    `${duration(curRun)} vs baseline ${duration(baseRun)}`)
                  : undefined,
                this.deltaSpan(sys, 'runnable_delay_ms', baseThreadSys)]),
              headlineMetric('UNINTERRUPTIBLE (D)',
                curHasThread ? duration(sys.uninterruptible_ms) : 'Not recorded',
                'Time process-tree threads spent in uninterruptible sleep (often disk/filesystem I/O).',
                [curDState !== undefined && baseDState !== undefined
                  ? parallelBarPair(curDState, baseDState, undefined,
                    `${duration(curDState)} vs baseline ${duration(baseDState)}`)
                  : undefined,
                this.deltaSpan(sys, 'uninterruptible_ms', baseThreadSys),
                curHasThread ? m('span.ap-muted', `I/O wait ${duration(sys.io_wait_ms)}`) : undefined,
                this.deltaSpan(sys, 'io_wait_ms', baseThreadSys)])),
            curHasThread && total > 0 && m(Card, {className: 'ap-meter-card'},
              m('.ap-label', 'Process-tree CPU & wait breakdown'),
              m('.ap-compare-headline',
                m('strong.ap-meter-value', duration(total)),
                baseTotal !== undefined && renderDelta(
                  deltaInfo(total, baseTotal, 'duration', this.scope.deltaMode, 'lower_is_better'),
                  `Baseline value: ${duration(baseTotal)}`)),
              hasBaseBar ? m('.ap-compare-bars-stack',
                m('.ap-compare-bar-row',
                  m('span.ap-compare-bar-row__label', 'Current'),
                  m('.ap-compare-bar-row__track', meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), total, '')),
                  m('span.ap-compare-bar-row__value', duration(total))),
                m('.ap-compare-bar-row.ap-compare-bar-row--baseline',
                  m('span.ap-compare-bar-row__label', m('span.ap-baseline-swatch', {'aria-hidden': 'true'}), 'Baseline'),
                  m('.ap-compare-bar-row__track', meterBar(segments.map(([name, , cls, bms]) => [name, bms ?? 0, cls]), baseTotal, 'Baseline: ')),
                  m('span.ap-compare-bar-row__value', duration(baseTotal))))
                : meterBar(segments.map(([name, ms, cls]) => [name, ms, cls]), total, ''),
              m('.ap-legend', segments.map(([name, ms, cls, bms]) => m('span',
                m(`i.ap-${cls}`),
                `${name}: ${duration(ms)}`,
                bms !== undefined && renderDelta(
                  deltaInfo(ms, bms, 'duration', this.scope.deltaMode, 'lower_is_better'),
                  `Baseline ${name}: ${duration(bms)}`,
                  ''))))),
            m('.ap-metrics',
              metric('Host CPU busy', formatPct(sys.host_cpu_busy_pct), this.deltaSpan(sys, 'host_cpu_busy_pct', baseSys)),
              metric('Host I/O wait', formatPct(sys.host_cpu_iowait_pct), this.deltaSpan(sys, 'host_cpu_iowait_pct', baseSys)),
              metric('Peak tree RSS', formatBytes(sys.peak_tree_rss_bytes), this.deltaSpan(sys, 'peak_tree_rss_bytes', baseSys)),
              metric('Min free memory', formatPct(sys.min_mem_available_pct), this.deltaSpan(sys, 'min_mem_available_pct', baseSys)),
              metric('Host forks', value(sys.host_forks), this.deltaSpan(sys, 'host_forks', baseSys)),
              metric('Major page faults', value(sys.major_page_faults), this.deltaSpan(sys, 'major_page_faults', baseSys))),
          ],
        ];
      }, true));
  }

  processGroupsCard(): m.Children {
    const {hasSystemData, comparingProfile, baselineData} = this.facts();
    if (!hasSystemData) return null;
    const baseGroups = comparingProfile ? baselineData?.system_process_groups?.rows : undefined;
    const baselineByKey = baseGroups
      ? {key: 'process_group_key', rows: new Map(baseGroups.map(row => [value(row.process_group_key), row]))}
      : undefined;
    return this.section('system_process_groups', rows => rows.length === 0 ? null : this.card(
      'Processes by program',
      'Process tree grouped by program name and tree relation so CPU, memory, and subprocess counts can be compared across profiles even though OS PIDs differ.',
      this.table(rows, [
        ['process_name', 'Program'], ['relation', 'Relation'], ['instances', 'Processes'],
        ['thread_count', 'Threads'], ['running_ms', 'CPU running'],
        ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
        ['peak_rss_bytes', 'Peak RSS'], ['perf_samples', 'Perf samples'],
      ], undefined, true, undefined, undefined, 'system-process-groups', 50, 'programs', baselineByKey),
    ), true);
  }

  toolSystemSummaryCard(): m.Children {
    const {hasSystemData, comparingProfile, baselineData} = this.facts();
    if (!hasSystemData) return null;
    const baseTools = comparingProfile ? baselineData?.system_tool_summary?.rows : undefined;
    const baselineByKey = baseTools
      ? {key: 'tool', rows: new Map(baseTools.map(row => [value(row.tool).toLowerCase(), row]))}
      : undefined;
    return this.section('system_tool_summary', rows => rows.length === 0 ? null : this.card(
      'Tool system summary',
      'Aggregated process-tree CPU, scheduling wait, and spawned children per tool name. Overlapping tool calls share process-tree activity.',
      this.table(rows, [
        ['tool', 'Tool'], ['calls', 'Calls'], ['cpu_ms', 'CPU time'],
        ['harness_cpu_ms', 'Harness CPU'], ['child_cpu_ms', 'Child CPU'],
        ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
        ['spawned_children', 'Children'],
      ], undefined, true, undefined, undefined, 'system-tool-summary', 50, 'tools', baselineByKey),
    ), true);
  }

  processesCard(): m.Children {
    return this.card('Harness and spawned processes', 'Process tree rooted at the harness capture on the same machine, bounded to the capture window.',
      this.section('system_processes', rows => this.table(rows, [
        ['process_name', 'Process'], ['pid', 'PID'], ['relation', 'Relation'],
        ['thread_count', 'Threads'], ['running_ms', 'CPU running'],
        ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
        ['peak_rss_bytes', 'Peak RSS'], ['perf_samples', 'Perf samples'],
      ], undefined, true, undefined, undefined, 'system-processes', 50, 'processes')));
  }

  threadsCard(): m.Children {
    const {systemSummary} = this.facts();
    return number(systemSummary?.has_thread_state) > 0 && this.card('Hot threads',
      'Threads in the harness and spawned process tree ranked by active scheduling time.',
      this.section('system_threads', rows => this.table(rows, [
        ['process_name', 'Process'], ['thread_name', 'Thread'], ['is_main_thread', 'Main'],
        ['running_ms', 'CPU running'], ['runnable_ms', 'Runnable'],
        ['uninterruptible_ms', 'D-state'], ['io_wait_ms', 'I/O wait'],
        ['max_runnable_ms', 'Max runnable'], ['top_blocked_function', 'Top blocked'],
      ], undefined, true, undefined, undefined, 'system-threads', 50, 'threads')));
  }

  toolSystemCard(): m.Children {
    const {hasSystemData} = this.facts();
    return hasSystemData && this.card('Tool system activity',
      'Completed tool calls correlated with overlapping process-tree CPU, scheduling delay, and newly spawned child processes. When concurrent_tools > 0, overlapping tool windows share process-tree activity.',
      this.section('system_tools', rows => this.table(rows, [
        ['tool', 'Tool'], ['duration_ms', 'Duration'], ['concurrent_tools', 'Concurrent'],
        ['harness_running_ms', 'Harness CPU'], ['child_running_ms', 'Child CPU'],
        ['runnable_ms', 'Runnable'], ['uninterruptible_ms', 'D-state'],
        ['spawned_children', 'Children'], ['child_processes', 'Child processes'],
      ], this.host, true, undefined, undefined, 'system-tools', 50, 'calls')));
  }

  sessionsCard(): m.Children {
    const {hasSystemData, aligned, comparingProfile, baselineData} = this.facts();
    return this.card('Captured sessions', 'Sessions in this profile. Expand a session for its details and subagent sessions.' +
      (this.actions.setBaseline ? ' Use the Profile menu above to switch profiles or set a baseline.' : ''),
    this.section('sessions', rows => this.section('capture_activity', seriesRows => {
      const systemByCapture = hasSystemData && this.scope.data.system_sessions?.rows
        ? new Map(this.scope.data.system_sessions.rows.map(r => [number(r.capture_id), r]))
        : undefined;
      const baselineSystemRow = comparingProfile && baselineData?.system_sessions?.rows
        ? baselineData.system_sessions.rows.find(r => number(r.capture_id) === this.scope.baselineCaptureId && number(r.has_system_data) === 1)
        : undefined;
      return [
        this.scope.baselineCaptureId !== undefined && this.scope.profileId !== this.scope.baselineCaptureId && m('p.ap-muted',
          'Differences versus the baseline describe these recordings only; they are not evidence that one run was better.'),
        this.sessionTable(rows.filter(row => number(row.capture_id) === number(row.root_capture_id)),
          rows, this.host, aligned, activitySeries(seriesRows), false, systemByCapture, baselineSystemRow),
      ];
    })));
  }

  private modelsTable(): m.Children {
    const {comparingProfile, baselineData} = this.facts();
    const baselineModelsRows = comparingProfile ? baselineData?.models?.rows : undefined;
    const baselineModelsByKey = baselineModelsRows
      ? {key: 'model', rows: new Map(baselineModelsRows.map(row => [value(row.model), row]))}
      : undefined;
    return this.section('models', rows => {
      const showCost = rows.some(hasRecordedCost) || (baselineModelsRows?.some(hasRecordedCost) ?? false);
      const columns: [string, string][] = [
        ['model', 'Model'], ['responses', 'Responses'],
        ['first_content_ms', 'Avg first content'], ['duration_ms', 'Avg message'],
        ['latency_samples', 'With first content'],
        ['prompt_tokens', 'Prompt tokens'], ['cache_read_tokens', 'Cache read'],
        ['output_tokens', 'Output tokens'],
        ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
        ['prompt_samples', 'With prompt usage'],
        ['output_samples', 'With output usage'],
      ];
      return this.table(rows, columns, undefined, true, undefined, undefined, 'models', undefined, 'rows', baselineModelsByKey);
    });
  }

  private toolsTable(): m.Children {
    const {comparingProfile, baselineData, hasSystemData} = this.facts();
    const baselineToolsRows = comparingProfile ? baselineData?.tools?.rows : undefined;
    const baseSysToolByTool = comparingProfile && baselineData?.system_tool_summary?.rows
      ? new Map(baselineData.system_tool_summary.rows.map(r => [value(r.tool).toLowerCase(), r]))
      : undefined;
    const baselineToolsByKey = baselineToolsRows
      ? {
        key: 'tool',
        rows: new Map(baselineToolsRows.map(row => {
          const key = value(row.tool).toLowerCase();
          const sys = baseSysToolByTool?.get(key);
          return [key, sys ? {
            ...row,
            cpu_ms: sys.cpu_ms ?? null,
            uninterruptible_ms: sys.uninterruptible_ms ?? null,
            spawned_children: sys.spawned_children ?? null,
          } : row];
        })),
      }
      : undefined;
    const baselineToolsTotalMs = baselineToolsRows?.reduce((sum, row) => sum + number(row.work_ms), 0);
    const systemToolSummaryByTool = hasSystemData && this.scope.data.system_tool_summary?.rows
      ? new Map(this.scope.data.system_tool_summary.rows.map(r => [value(r.tool), r]))
      : undefined;
    return this.section('tools', rows => {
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
  }

  isBaseline(row: Row): boolean {
    return this.scope.baselineCaptureId !== undefined &&
      row.capture_id !== null && row.capture_id !== undefined &&
      number(row.capture_id) === this.scope.baselineCaptureId;
  }

  /** Look up the pinned baseline profile from the trace's profile list (so
   * baseline deltas stay available while viewing a different profile). */
  baselineRowFor(rows?: Row[]): Row | undefined {
    if (this.scope.baselineCaptureId === undefined) return undefined;
    const fromProfiles = this.scope.profiles?.find(row => number(row.capture_id) === this.scope.baselineCaptureId);
    if (fromProfiles !== undefined) return fromProfiles;
    return rows?.find(row => number(row.capture_id) === this.scope.baselineCaptureId &&
      (row.root_capture_id === undefined || number(row.root_capture_id) === this.scope.baselineCaptureId));
  }

  private deltaSpan(row: Row, key: string, baselineRow?: Row): m.Children {
    if (baselineRow === undefined || this.scope.deltaMode === 'off' || this.isBaseline(row)) return undefined;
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
    const info = deltaInfo(row[key], baselineRow[key], kind, this.scope.deltaMode, polarity);
    const baselineTitle = kind === 'duration' ? `Baseline value: ${duration(baselineRow[key])}`
      : kind === 'cost' ? `Baseline value: ${formatCostUsd(baselineRow[key])}`
      : kind === 'bytes' ? `Baseline value: ${formatBytes(baselineRow[key])}`
      : kind === 'percent' ? `Baseline value: ${formatPct(baselineRow[key])}`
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

  /** Toggle a table's sort: clicking the active column reverses direction;
   * a new column sorts text ascending and numbers descending. No state means
   * the query order. */
  private toggleTableSort(id: string, column: string, rows: Row[]): void {
    const current = this.tableSort(id).get();
    if (current?.column === column) {
      this.tableSort(id).set({column, direction: current.direction === 'desc' ? 'asc' : 'desc'});
      return;
    }
    const numeric = rows.some(row => {
      const v = tableSortText(row, column);
      return v !== null && v !== undefined && (typeof v === 'number' || typeof v === 'bigint');
    }) && !rows.some(row => {
      const v = tableSortText(row, column);
      return typeof v === 'string' && v !== '';
    });
    this.tableSort(id).set({column, direction: numeric ? 'desc' : 'asc'});
  }

  private sortedTableRows(rows: Row[], id: string): Row[] {
    const state = this.tableSort(id).get();
    if (state === undefined) return rows;
    const dir = state.direction === 'asc' ? 1 : -1;
    return rows.map((row, index) => ({row, index}))
      .sort((a, b) => compareSortValues(tableSortText(a.row, state.column), tableSortText(b.row, state.column), dir) || a.index - b.index)
      .map(({row}) => row);
  }

  private sortableHeader(id: string, key: string, label: string, rows: Row[], title?: string, className?: string): m.Children {
    const state = this.tableSort(id).get();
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
        this.showAllTables.toggle(id);
      },
    }));
  }

  private section(key: OverviewSection, render: (rows: Row[]) => m.Children, allowEmpty = false): m.Children {
    const state = this.scope.data[key];
    if (state?.error) return m('.ap-error', {role: 'alert'}, `Could not read this section: ${state.error}`,
      (key === 'turns' || key === 'turn_unassigned') && m(Button, {
        label: 'Retry turns', onclick: () => this.actions.retryTurns?.(),
      }));
    if (!state?.rows) return m('.ap-muted', {role: 'status'}, 'Reading the trace…');
    if (!allowEmpty && state.rows.length === 0) return m('.ap-muted', 'Not recorded in this trace.');
    return render(state.rows);
  }

  private context(baselineData?: ProfileData): m.Children {
    const baseline = baselineData && (baselineData.context_latest?.rows || baselineData.context_snapshots?.rows ||
      baselineData.context_history?.rows || baselineData.context_cache?.rows) ? {
        latest: baselineData.context_latest?.rows ?? [],
        snapshots: baselineData.context_snapshots?.rows ?? [],
        history: baselineData.context_history?.rows ?? [],
        compactions: baselineData.context_compactions?.rows ?? [],
        cache: baselineData.context_cache?.rows ?? [],
      } : undefined;
    return this.section('context_latest', latest => this.section('context_snapshots', snapshots =>
      this.section('context_changes', changes => this.section('context_history', history =>
        this.section('context_compactions', compactions => {
          const cacheState = this.scope.data.context_cache;
          if (cacheState?.error) {
            return m('.ap-error', {role: 'alert'}, `Could not read this section: ${cacheState.error}`);
          }
          if (cacheState !== undefined && !cacheState.rows) {
            return m('.ap-muted', {role: 'status'}, 'Reading the trace…');
          }
          return m(ContextView, {
            host: this.host, latest, snapshots, changes, history, compactions,
            cache: cacheState?.rows ?? [],
            detailed: true, baseline, deltaMode: this.scope.deltaMode,
          });
        }, true), true), true), true), true);
  }

  private card(title: string, description: string, body: m.Children, tab?: OverviewTab): m.Children {
    const {openTab} = this.actions;
    return m(Card, {className: 'ap-card'},
      m('.ap-card-header', m('h2', title), tab && openTab && m(Button, {
        label: `Explore ${tab.toLowerCase()}`, rightIcon: 'arrow_forward',
        variant: ButtonVariant.Minimal, onclick: () => openTab(tab),
      })),
      m('p.ap-muted', description), body);
  }

  private scriptTable(rows: Row[], children: Row[], host: ViewHost): m.Children {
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
        const toggle = () => this.expandedScripts.toggle(id);
        const canExpand = number(row.calls) > 0;
        return [m('tr.ap-script-row', canExpand ? disclosureRow(expanded, toggle) : {},
          m('td', canExpand && disclosureToggle(expanded, `${expanded ? 'Collapse' : 'Expand'} script`, toggle)),
          m('td', {'data-label': 'Script'}, m('.ap-disclosure-label',
            m('span.ap-disclosure-text', value(row.script)),
            m(Button, {icon: eventLinkIcon(host), compact: true, className: 'ap-table-link',
            'aria-label': eventLinkTitle(host, 'script'),
            variant: ButtonVariant.Minimal, onclick: (event: MouseEvent) => {
              event.stopPropagation(); host.open({id: id});
            }}))),
          m('td.ap-description-cell', {'data-label': 'Description'}, invocationDescription(row, this.scope.contentOmitted ? 'Not included' : undefined)),
          m('td', {'data-label': 'Wall time'}, duration(row.duration_ms)),
          m('td', {'data-label': 'Nested calls'}, value(row.calls)),
          m('td', {'data-label': 'Status'}, number(row.incomplete) ? 'Incomplete' :
            row.is_error === null ? 'Not recorded' : number(row.is_error) ? 'Error' : 'Complete')),
          canExpand && expanded && m('tr.ap-script-expanded', m('td', {colspan: 6},
            this.table(children.filter(child => number(child.script_id) === id), [
              ['tool', 'Call'], ['description', 'Description'], ['duration_ms', 'Observed duration'], ['is_error', 'Error'],
              ['incomplete', 'Incomplete'],
            ], host, true, undefined, undefined, `script-children-${id}`))),
        ];
      })),
    ));
    return [tableNode, this.showAllButton('scripts', 100, ordered.length, 'scripts')];
  }

  private table(rows: Row[], columns: [string, string][], host?: ViewHost, clockAligned = true,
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
          key === 'model' || key === 'harness' || key === 'description' || key === 'output' ? undefined :
          key.endsWith('_usd') ? formatCostUsd(row[key]) : value(row[key])},
        [key === 'description' ? invocationDescription(row, this.scope.contentOmitted ? 'Not included' : undefined) : key === 'output' ? toolOutput(row) :
        key === 'prompt_text' ? host ? sessionName(row, host) :
          m('span.ap-prompt-fallback', sessionExcerpt(row.prompt_text, row.session)) :
          index === 0 && host && (row.id !== undefined || row.tool_id !== undefined) ? m(Button, {
          label: value(row[key]), 'aria-label': value(row[key]), title: value(row[key]),
          rightIcon: eventLinkIcon(host), compact: true, shrink: true,
          variant: ButtonVariant.Minimal, className: 'ap-table-link',
          onclick: () => {
            host.open({id: number(row.id ?? row.tool_id)});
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
          key === 'prompt_tokens' ? m('span',
            tokens(row[key]),
            !columns.some(([c]) => c === 'prompt_samples') && promptCoverage(row)) :
          key === 'cost_usd' ? m('span',
            formatCostUsd(row[key]),
            !columns.some(([c]) => c === 'cost_samples') && costCoverage(row)) :
          key.endsWith('_usd') ? formatCostUsd(row[key]) :
          key.endsWith('_tokens') || key === 'peak_context' ? tokens(row[key]) :
          key === 'harness' ? harnessIcons(row[key]) :
          key === 'model' ? modelIdentity(row) :
          key === 'effort' && typeof row[key] === 'string' ? row[key].split(',').map(v => v.charAt(0).toUpperCase() + v.slice(1)).join(', ') :
          (key === 'is_error' || key === 'incomplete') && host && row.id !== undefined && row[key] !== null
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
                         baselineRow?: Row, systemRow?: Row, baselineSystemRow?: Row): m.Children {
    const fact = (key: string) => this.deltaSpan(row, key, baselineRow);
    const hasSys = systemRow !== undefined && number(systemRow.has_system_data) === 1;
    const hasThreadState = hasSys && number(systemRow.has_thread_state) === 1;
    const baseThreadSys = hasThreadState && baselineSystemRow && number(baselineSystemRow.has_thread_state) === 1
      ? baselineSystemRow : undefined;
    const sysFact = (key: string, base?: Row) => systemRow ? this.deltaSpan(systemRow, key, base) : undefined;
    const comparingRow = baselineRow !== undefined && !this.isBaseline(row);
    return m('.ap-session-details',
      sessionFact('Session ID', m('code', value(row.session))),
      sessionFact('Role', value(row.role)),
      sessionFact('Capture', value(row.capture)),
      sessionFact('Effort', typeof row.effort === 'string' ? row.effort.split(',').map(v =>
        v.charAt(0).toUpperCase() + v.slice(1)).join(', ') : value(row.effort)),
      sessionFact('Prompt tokens', [tokens(row.prompt_tokens), promptCoverage(row), fact('prompt_tokens')]),
      sessionFact('Cache read', [tokens(row.cache_read_tokens), fact('cache_read_tokens')]),
      sessionFact('Output tokens', [tokens(row.output_tokens), fact('output_tokens')]),
      (row.cost_input_usd != null || baselineRow?.cost_input_usd != null) &&
        sessionFact('Input cost', [formatCostUsd(row.cost_input_usd), fact('cost_input_usd')]),
      (row.cost_cache_write_usd != null || baselineRow?.cost_cache_write_usd != null) &&
        sessionFact('Cache write cost', [formatCostUsd(row.cost_cache_write_usd), fact('cost_cache_write_usd')]),
      (row.cost_cache_read_usd != null || baselineRow?.cost_cache_read_usd != null) &&
        sessionFact('Cache read cost', [formatCostUsd(row.cost_cache_read_usd), fact('cost_cache_read_usd')]),
      (row.cost_output_usd != null || baselineRow?.cost_output_usd != null) &&
        sessionFact('Output cost', [formatCostUsd(row.cost_output_usd), fact('cost_output_usd')]),
      ((numericOrUndefined(row.auxiliary_cost_usd) !== undefined && number(row.auxiliary_cost_usd) > 0) ||
        (numericOrUndefined(baselineRow?.auxiliary_cost_usd) !== undefined && number(baselineRow?.auxiliary_cost_usd) > 0)) &&
        sessionFact('Compaction / helper cost', [formatCostUsd(row.auxiliary_cost_usd), fact('auxiliary_cost_usd')]),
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
      hasSys && sessionFact('Harness CPU', [hasThreadState ? duration(systemRow.harness_cpu_ms) : 'Not recorded', sysFact('harness_cpu_ms', baseThreadSys)]),
      hasSys && sessionFact('Child CPU', [hasThreadState ? duration(systemRow.child_cpu_ms) : 'Not recorded', sysFact('child_cpu_ms', baseThreadSys)]),
      hasSys && sessionFact('Runnable delay', [hasThreadState ? duration(systemRow.runnable_delay_ms) : 'Not recorded', sysFact('runnable_delay_ms', baseThreadSys)]),
      hasSys && sessionFact('D-state I/O', [hasThreadState ? duration(systemRow.uninterruptible_ms) : 'Not recorded', sysFact('uninterruptible_ms', baseThreadSys)]),
      hasSys && sessionFact('Peak tree RSS', [formatBytes(systemRow.peak_tree_rss_bytes), sysFact('peak_tree_rss_bytes', baselineSystemRow)]),
      hasSys && sessionFact('Spawned processes', [value(systemRow.child_processes), sysFact('child_processes', baselineSystemRow)]),
      number(row.incomplete) > 0 && sessionFact('Incomplete operations', [value(row.incomplete), fact('incomplete')]));
  }

  private sessionTable(rows: Row[], allRows: Row[], host: ViewHost, clockAligned: boolean,
                       seriesByCapture: Map<number, (number | null)[]>, nested = false,
                       systemByCapture?: Map<number, Row>, baselineSystemRow?: Row): m.Children {
    const baselineRow = nested ? undefined : this.baselineRowFor(allRows);
    const rateSource = baselineRow !== undefined ? [...allRows, baselineRow] : allRows;
    const rates = rateSource.map(row => row.tokens_per_s).filter(rate => rate !== null && rate !== undefined)
      .map(rate => Number(rate)).filter(rate => Number.isFinite(rate) && rate >= 0);
    const fastestRate = rates.length > 1 && Math.max(...rates) > 0 ? Math.max(...rates) : undefined;
    const showCost = rows.some(hasRecordedCost) || hasRecordedCost(baselineRow);
    const columns: [string, string][] = nested ? [
      ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
      ['role', 'Role'], ['duration_ms', 'Recorded window'],
      ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
      ['turns', 'Turns'],
    ] : [
      ['harness', 'Agent'], ['model', 'Model'], ['prompt_text', 'Session'],
      ['tokens_per_s', 'Tokens/s'], ['context_share', 'Context usage'],
      ['duration_ms', 'Recorded window'],
      ...(showCost ? [['cost_usd', 'Cost'] as [string, string]] : []),
      ['turns', 'Turns'],
      ['subagents', 'Subagents'], ...(this.actions.setBaseline ? [['baseline', ''] as [string, string]] : []),
    ];
    const ordered = this.sortedTableRows(rows, nested ? 'sessions-subagents' : 'sessions');
    return m('table.ap-session-table', {
      className: [
        nested ? 'ap-session-table--subagents' : undefined,
        showCost ? 'ap-session-table--with-cost' : undefined,
      ].filter(Boolean).join(' ') || undefined,
    },
      m('thead', m('tr', columns.map(([key, label]) =>
        key === 'baseline' ? m('th', {'aria-label': 'Baseline'}, label) :
          this.sortableHeader(nested ? 'sessions-subagents' : 'sessions', key, label, ordered)))),
      m('tbody', ordered.flatMap(row => {
        const id = number(row.capture_id);
        const expanded = this.expandedSessions.has(id);
        const toggle = () => this.expandedSessions.toggle(id);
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
          key === 'prompt_text' ? [sessionName(row, host, true),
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
              this.actions.setBaseline?.(isBaseline ? undefined : id);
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
          key === 'cost_usd' ? m('span', formatCostUsd(row.cost_usd), costCoverage(row)) :
          key === 'subagents' ? String(children.length) :
          value(row[key]),
          key === 'baseline' ? undefined : this.deltaSpan(row, key, baselineRow)]));
        return [m('tr.ap-session-row', {...disclosureRow(expanded, toggle),
          className: [expanded ? 'ap-session-row--expanded' : undefined,
            isBaseline ? 'ap-session-row--baseline' : undefined].filter(Boolean).join(' ') || undefined}, cells),
          expanded && m('tr.ap-session-expanded',
            m('td', {colSpan: columns.length, id: `ap-session-details-${id}`},
              this.sessionDetails(row, clockAligned, fastestRate, nested, baselineRow, systemByCapture?.get(id), nested ? undefined : baselineSystemRow),
              children.length > 0 && [
                m('h3.ap-subheading', 'Subagent sessions'),
                this.sessionTable(children, allRows, host, clockAligned, seriesByCapture, true, systemByCapture),
              ]))];
      })));
  }
}

// SPDX-License-Identifier: Apache-2.0
// The elements of a report. Each one names the data it needs and the UI view
// that draws it: load() runs while the report is made, view() in the browser.
import m from 'mithril';
import type {QueryEngine, ViewHost} from '../core/embedder/agentprof_view_host';
import {
  executeCustomCardQuery,
  formatCustomCellValue,
  normalizeColumnFormat,
  type CustomCardKind,
  type CustomCardState,
  type CustomColumnSpec,
} from '../plugins/dev.agentprof.Agentprof/custom_tabs';
import {CustomSqlCard} from '../plugins/dev.agentprof.Agentprof/custom_tab_view';
import {harnessName} from '../plugins/dev.agentprof.Agentprof/harness_icon';
import {InferenceAnalysis} from '../plugins/dev.agentprof.Agentprof/inference_analysis';
import {modelDisplayName} from '../plugins/dev.agentprof.Agentprof/model_display';
import type {OverviewSection, QueryState} from '../plugins/dev.agentprof.Agentprof/overview_loader';
import {
  inferenceStagesQuery,
  inferenceStepsQuery,
  inferenceWindowQuery,
  LINKED_SPANS_QUERY,
  overviewQueryFor,
  PROFILES_QUERY,
  turnEventsQuery,
  turnInferenceQuery,
  turnsPageQuery,
} from '../plugins/dev.agentprof.Agentprof/overview_queries';
import {number, numericOrUndefined, type Row} from '../plugins/dev.agentprof.Agentprof/profile_format';
import {ProfileViews, type ProfileData} from '../plugins/dev.agentprof.Agentprof/profile_views';
import {addInference} from '../plugins/dev.agentprof.Agentprof/turn_inference';
import {TurnsView} from '../plugins/dev.agentprof.Agentprof/turns_view';
import {
  loadCallInstances,
  loadKernelInstanceMetrics,
  loadProfilerSpanData,
  loadProfilerSpans,
  loadRecordingWaterfall,
  loadSampleWaterfall,
  type ProfilerSpan,
  type ProfilerSpanData,
} from '../plugins/org.pytorch.PyTorchProfiler/overview_data';
import {SpanViews} from '../plugins/org.pytorch.PyTorchProfiler/profile_views';
import {RecordingEngine} from './engine';
import type {LinkTarget} from './links';
import {
  CONTENT,
  inferenceTables,
  overlapTables,
  sectionTables,
  spanTables,
  turnTables,
  type SpanSection,
  type TextTable,
} from './text';

export type Params = Readonly<Record<string, string>>;

/** An element of the page being made. */
export interface Request {
  readonly params: Params;
  /** The text between the element's tags. */
  readonly body: string;
}

export interface ReportElement {
  /** One line for the element list. */
  readonly about: string;
  readonly params?: Readonly<Record<string, string>>;
  /** What the text between the tags is. Other elements must be empty. */
  readonly body?: 'sql';
  /** Part of a sentence, rather than a block of its own. */
  readonly inline?: boolean;
  load(source: ReportSource, request: Request): Promise<unknown>;
  view(data: never, page: ReportPage, request: Request): m.Children;
  /** What readers will see, for agents: a value in a sentence, or tables. */
  text(data: never, request: Request): string | readonly TextTable[];
}

/** The page while it is read. */
export interface ReportPage {
  readonly host: ViewHost;
  /** Views of one PyTorch profile. Shared, so links open rows in other elements. */
  spanViews(span: ProfilerSpanData): SpanViews;
  /** Opens the UI in another tab, and shows something there. */
  showInUi(target: LinkTarget): void;
}

/** What a link shows in the UI. */
export interface Destination {
  /** The text of a saved state. Without one, it's just the recording. */
  readonly state?: string;
  /** The event that the state selects. */
  readonly event?: number;
}

/** The trace while the report is made. Every query runs once. */
export class ReportSource {
  /** Values that several elements may use. The report stores them once. */
  readonly shared = new Set<object>();
  private readonly cache = new Map<string, Promise<unknown>>();

  /** Keeps its results in the report, for views that query when a row is opened. */
  readonly saving: RecordingEngine;

  constructor(
    readonly engine: QueryEngine,
    readonly includeContent = false,
    readonly resolveLink?: (stateFile?: string) => Promise<Destination>,
  ) {
    this.saving = new RecordingEngine(engine);
  }

  private once<T extends object>(key: string, load: () => Promise<T>): Promise<T> {
    let value = this.cache.get(key) as Promise<T> | undefined;
    if (value === undefined) {
      value = load().then((loaded) => {
        this.shared.add(loaded);
        return loaded;
      });
      this.cache.set(key, value);
    }
    return value;
  }

  rows(sql: string): Promise<Row[]> {
    return this.once(sql, async () => {
      const result = await this.engine.query(sql);
      const columns = result.columns();
      const rows: Row[] = [];
      for (const it = result.iter({}); it.valid(); it.next()) {
        rows.push(Object.fromEntries(columns.map((name) =>
          [name, CONTENT.has(name) && !this.includeContent ? null : it.get(name)])));
      }
      return rows;
    });
  }

  profiles(): Promise<Row[]> {
    return this.rows(PROFILES_QUERY);
  }

  /** The agent profile with this 1-based position, as the UI numbers them. */
  async profile(position: string | undefined): Promise<Row> {
    const profiles = await this.profiles();
    if (profiles.length === 0) throw new Error('This trace has no agent recording.');
    return pick(profiles, position, 'profile');
  }

  spans(): Promise<ProfilerSpan[]> {
    return this.once('spans', async () => [...await loadProfilerSpans(this.engine)]);
  }

  async span(position: string | undefined): Promise<ProfilerSpan> {
    const spans = await this.spans();
    if (spans.length === 0) throw new Error('This trace has no PyTorch or workload profile.');
    return pick(spans, position, 'span');
  }

  spanData(span: ProfilerSpan): Promise<ProfilerSpanData> {
    return this.once(`span ${span.id}`, () => loadProfilerSpanData(this.engine, span));
  }
}

/** What `profile` and `span` can select, for `--profiles`. */
export async function listProfiles(source: ReportSource): Promise<string> {
  const profiles = (await source.profiles()).map((row, i) =>
    `profile="${i + 1}"  capture_id ${row.capture_id} · ${row.harness} · ${row.model} · session ${row.session} · ` +
    `${row.turns} turns · ${(number(row.duration_ms) / 1e3).toFixed(2)} s`);
  const spans = (await source.spans()).map((span, i) =>
    `span="${i + 1}"  span_id ${span.id} · ${span.name} · ${(Number(span.duration) / 1e9).toFixed(3)} s`);
  return [...profiles, ...spans].join('\n') || 'This trace has no agent, PyTorch or workload profile.';
}

function pick<T>(items: readonly T[], position: string | undefined, name: string): T {
  const index = position === undefined ? 1 : Number(position);
  const item = Number.isInteger(index) ? items[index - 1] : undefined;
  if (item === undefined) {
    throw new Error(`There is no ${name}="${position}". This trace has 1 to ${items.length}; --profiles lists them.`);
  }
  return item;
}

function count(params: Params, name: string, fallback: number): number {
  const value = params[name] === undefined ? fallback : Number(params[name]);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name}="${params[name]}" must be a whole number above 0.`);
  }
  return value;
}

// ---- Agent profiles ----

interface ProfileSnapshot {
  readonly profiles: Row[];
  readonly profileId: number;
  readonly data: ProfileData;
  readonly baselineCaptureId?: number;
  readonly baselineData?: ProfileData;
  readonly contentOmitted: boolean;
}

const PROFILE_PARAMS = {
  profile: 'Which agent profile to show, by its number in --profiles (default 1)',
  baseline: 'A second profile to compare it with',
};

const BASELINE = ', baseline';

async function sections(source: ReportSource, keys: readonly OverviewSection[], id: number): Promise<ProfileData> {
  const data: Partial<Record<OverviewSection, QueryState<Row>>> = {};
  const load = async (key: OverviewSection) => {
    data[key] = {rows: await source.rows(overviewQueryFor(key, id))};
  };
  await load('summary');
  await load('system_summary');
  for (const key of keys) {
    if (data[key] === undefined && (hasSystem(data) || !key.startsWith('system_'))) await load(key);
  }
  return data;
}

const hasRows = (data: ProfileData, key: OverviewSection) => (data[key]?.rows?.length ?? 0) > 0;
const hasSystem = (data: ProfileData) => number(data.system_summary?.rows?.[0]?.has_system_data) > 0;

function profileElement(
  about: string,
  keys: readonly OverviewSection[],
  draw: (views: ProfileViews) => m.Children,
  recorded: (data: ProfileData) => boolean = () => true,
): ReportElement {
  return {
    about,
    params: PROFILE_PARAMS,
    async load(source, {params}): Promise<ProfileSnapshot> {
      const profile = await source.profile(params.profile);
      const profileId = number(profile.capture_id);
      const data = await sections(source, keys, profileId);
      if (!recorded(data)) throw new Error('This agent profile has no data for this element.');
      const baseline = params.baseline === undefined ? undefined : await source.profile(params.baseline);
      const baselineCaptureId = baseline && number(baseline.capture_id);
      return {
        profiles: baseline ? [profile, baseline] : [profile],
        profileId,
        data,
        baselineCaptureId,
        baselineData: baselineCaptureId === undefined ? undefined : await sections(source, keys, baselineCaptureId),
        contentOmitted: !source.includeContent,
      };
    },
    text: ({data, profileId, baselineData, baselineCaptureId}: ProfileSnapshot) => [
      ...sectionTables(keys, data, profileId),
      ...baselineData ? sectionTables(keys, baselineData, baselineCaptureId!, BASELINE) : [],
    ],
    view: (data: ProfileSnapshot, {host}) => m(ProfileElement, {data, host, draw}),
  };
}

// Keeps one element's sorting and open rows.
class ProfileElement implements m.ClassComponent<{
  data: ProfileSnapshot;
  host: ViewHost;
  draw: (views: ProfileViews) => m.Children;
}> {
  private views?: ProfileViews;

  view({attrs: {data, host, draw}}: m.CVnode<{data: ProfileSnapshot; host: ViewHost; draw: (views: ProfileViews) => m.Children}>) {
    const views = this.views ??= new ProfileViews(host);
    views.show({...data, deltaMode: 'both'});
    const [profile, baseline] = data.profiles;
    // The UI names both profiles in its header.
    return [
      baseline && m('p.report-comparison',
        m('strong', 'Current: '), profileName(profile!), ' · ', m('strong', 'Baseline: '), profileName(baseline)),
      draw(views),
    ];
  }
}

function profileName(row: Row): string {
  return `${harnessName(String(row.harness ?? 'Unknown harness'))}, ${modelDisplayName(String(row.model ?? 'unknown model'))}, ` +
    `session ${String(row.session ?? '').slice(0, 8)}`;
}

interface TurnsSnapshot {
  readonly profiles: Row[];
  readonly profileId: number;
  readonly rows: Row[];
  readonly allRows: Row[];
  readonly data: ProfileData;
  readonly details: Map<number, QueryState<Row>>;
  readonly steps?: Map<string, Row[]>;
  readonly aligned: boolean;
  readonly systemByPrompt?: Map<number, Row>;
  readonly baselineCaptureId?: number;
  readonly baselineData?: ProfileData;
  readonly baselineTurns?: Row[];
  readonly baselineSystemByPrompt?: Map<number, Row>;
  readonly contentOmitted: boolean;
}

const PROMPT_OMITTED = 'Prompt not included in this report';

const TURNS: ReportElement = {
  about: 'Turns with their model responses and tool calls on a timeline',
  params: {
    profile: PROFILE_PARAMS.profile,
    baseline: PROFILE_PARAMS.baseline,
    turn: 'Show only the turn with this number',
    limit: 'Most turns to include (default 10)',
    open: 'Show the turns expanded (no value)',
    steps: 'Include the inference steps and kernels of linked model responses (no value)',
  },
  async load(source, {params}): Promise<TurnsSnapshot> {
    const profile = await source.profile(params.profile);
    const id = number(profile.capture_id);
    const data = await sections(source, ['turn_summary', 'system_turns'], id);
    const all = await source.rows(turnsPageQuery(0, id));
    const matching = params.turn === undefined ? all : all.filter((row) => String(row.turn_number) === params.turn);
    if (params.turn !== undefined && matching.length === 0) throw new Error(`There is no turn="${params.turn}".`);
    const sanitizePrompt = (row: Row, total: Row['total_turns']): Row => ({
      ...row,
      prompt_text: source.includeContent ? row.prompt_text ?? null : PROMPT_OMITTED,
      total_turns: total,
    });
    const allRows = all.map((row) => sanitizePrompt(row, row.total_turns!));
    const rows = matching.slice(0, count(params, 'limit', 10))
      .map((row) => sanitizePrompt(row, params.turn === undefined ? row.total_turns! : matching.length));
    const details = new Map<number, QueryState<Row>>();
    const steps = params.steps === undefined ? undefined : new Map<string, Row[]>();
    for (const row of rows) details.set(number(row.prompt_id), {rows: await turnEvents(source, number(row.prompt_id), steps)});
    const baseline = params.baseline === undefined ? undefined : await source.profile(params.baseline);
    const baselineCaptureId = baseline && number(baseline.capture_id);
    const baselineData = baselineCaptureId === undefined ? undefined : await sections(source, ['turn_summary', 'system_turns'], baselineCaptureId);
    const baselineTurns = baselineCaptureId === undefined ? undefined
      : (await source.rows(turnsPageQuery(0, baselineCaptureId))).map((row) => sanitizePrompt(row, row.total_turns!));
    return {
      profiles: baseline ? [profile, baseline] : [profile],
      profileId: id, rows, allRows, data, details, steps,
      aligned: number(data.summary?.rows?.[0]?.clock_errors) === 0,
      systemByPrompt: data.system_turns?.rows && new Map(data.system_turns.rows.map((row) => [number(row.prompt_id), row])),
      baselineCaptureId,
      baselineData,
      baselineTurns,
      baselineSystemByPrompt: baselineData?.system_turns?.rows &&
        new Map(baselineData.system_turns.rows.map((row) => [number(row.prompt_id), row])),
      contentOmitted: !source.includeContent,
    };
  },
  text: ({profileId, rows, details, systemByPrompt, steps, data, baselineCaptureId, baselineData}: TurnsSnapshot) => [
    ...turnTables(profileId,
      rows.map((row) => row.prompt_text === PROMPT_OMITTED ? {...row, prompt_text: null} : row), details, systemByPrompt,
      [...steps ?? []].flatMap(([, found]) => found.filter((row) => row.match_status !== undefined && row.step_id !== null))),
    ...baselineData ? [
      ...sectionTables(['turn_summary'], data, profileId),
      ...sectionTables(['turn_summary'], baselineData, baselineCaptureId!, BASELINE),
    ] : [],
  ],
  view: (data: TurnsSnapshot, {host}, {params}) => {
    const {steps, baselineCaptureId, baselineData, baselineTurns, baselineSystemByPrompt} = data;
    const [profile, baseline] = data.profiles;
    const comparisonCard = baselineCaptureId !== undefined ? (() => {
      const views = new ProfileViews(host);
      views.show({
        profiles: data.profiles,
        profileId: data.profileId,
        data: {...data.data, turns: {rows: data.allRows}},
        baselineCaptureId,
        baselineData: baselineData ? {...baselineData, turns: {rows: baselineTurns ?? []}} : undefined,
        deltaMode: 'both',
        contentOmitted: data.contentOmitted,
      });
      return [
        baseline && m('p.report-comparison',
          m('strong', 'Current: '), profileName(profile!), ' · ', m('strong', 'Baseline: '), profileName(baseline)),
        views.turnComparisonCard(),
      ];
    })() : undefined;
    return m('.report-turns',
      comparisonCard,
      m(TurnsView, {
        host,
        rows: data.rows,
        clockAligned: data.aligned,
        systemByPrompt: data.systemByPrompt,
        baselineTurns,
        baselineSystemByPrompt,
        deltaMode: 'both',
        open: params.open === undefined ? [] : data.rows.map((row) => number(row.prompt_id)),
        read: steps && ((sql: string) => saved(steps, sql)),
        loader: {turnDetails: data.details, openTurn() {}, retryTurn() {}, moreTurns() {}},
      }));
  },
};

async function saved(tables: ReadonlyMap<string, Row[]>, sql: string): Promise<Row[]> {
  const rows = tables.get(sql);
  if (rows === undefined) throw new Error('This detail is not included in the report.');
  return rows;
}

// A turn's events, with the inference recorded for its model responses.
async function turnEvents(source: ReportSource, promptId: number, steps?: Map<string, Row[]>): Promise<Row[]> {
  const events = (await source.rows(turnEventsQuery(promptId))).map((event) => ({...event}));
  if (!number(events[0]?.has_inference)) return events;
  const matches = new Map((await source.rows(turnInferenceQuery(promptId))).map((row) => [number(row.message_id), row]));
  const spans = new Map((await source.spans()).map((span) => [span.id, span]));
  const read = async (sql: string) => {
    const rows = await source.rows(sql);
    steps?.set(sql, rows);
    return rows;
  };
  for (const event of events) {
    const match = matches.get(number(event.id));
    if (match === undefined) continue;
    addInference(event, match, (id) => spans.get(id)?.acceleratorLabels ?? []);
    if (steps === undefined) continue;
    for (let offset = 0, total = 1; offset < total;) {
      const page = await read(inferenceStepsQuery(number(event.id), offset));
      for (const step of page) if (step.step_id !== null) await read(inferenceStagesQuery(number(step.step_id)));
      total = number(page[0]?.total);
      offset += Math.max(1, page.length);
    }
  }
  return events;
}

// ---- Inference linked to an agent profile ----

interface InferenceSnapshot {
  readonly profileId: number;
  readonly spanId: number;
  readonly tables: Map<string, Row[]>;
}

function inferenceElement(about: string, steps: boolean): ReportElement {
  return {
    about,
    params: {profile: PROFILE_PARAMS.profile},
    async load(source, {params}): Promise<InferenceSnapshot> {
      const profileId = number((await source.profile(params.profile)).capture_id);
      const spans = await source.spans();
      const linked = spans.length === 0 ? [] : await source.rows(LINKED_SPANS_QUERY);
      const link = linked.find((row) => number(row.root_capture_id) === profileId);
      if (link === undefined) throw new Error('No recorded inference is linked to this agent profile.');
      const spanId = number(link.span_id);
      const tables = new Map<string, Row[]>();
      const read = async (sql: string) => {
        const rows = await source.rows(sql);
        tables.set(sql, rows);
        return rows;
      };
      const rows = await read(inferenceWindowQuery(profileId, spanId));
      if (steps) {
        for (const id of new Set(rows.map((row) => row.step_id))) {
          if (id !== null && id !== undefined) await read(inferenceStagesQuery(number(id)));
        }
      }
      return {profileId, spanId, tables};
    },
    text: ({profileId, spanId, tables}: InferenceSnapshot) =>
      inferenceTables(profileId, spanId, tables.get(inferenceWindowQuery(profileId, spanId))!, steps),
    view: (data: InferenceSnapshot, {host}) => m(InferenceElement, {data, host, steps}),
  };
}

class InferenceElement implements m.ClassComponent<{data: InferenceSnapshot; host: ViewHost; steps: boolean}> {
  private messageId?: number;

  view({attrs: {data, host, steps}}: m.CVnode<{data: InferenceSnapshot; host: ViewHost; steps: boolean}>) {
    return m(InferenceAnalysis, {
      host,
      profileId: data.profileId,
      spanId: data.spanId,
      steps,
      messageId: this.messageId,
      read: (sql: string) => saved(data.tables, sql),
      selectSteps: steps ? (id) => {this.messageId = id;} : undefined,
    });
  }
}

// ---- PyTorch profiles ----

interface SpanSnapshot {
  readonly data: ProfilerSpanData;
  readonly baseline?: ProfilerSpanData;
  /** From queries of this element only. */
  readonly more?: readonly TextTable[];
}

type Drilldown = 'function' | 'operator' | 'kernel';
const DRILLDOWN_ROWS = 10;

/** Runs the queries behind opened rows and calls, so the report can answer them. */
async function loadDrilldown(engine: QueryEngine, data: ProfilerSpanData, kind: Drilldown): Promise<void> {
  if (kind === 'kernel') {
    for (const {name, spanId, ugpu} of data.kernels.slice(0, DRILLDOWN_ROWS)) {
      const calls = await loadCallInstances(engine, kind, name, spanId, ugpu);
      for (const call of calls.slice(0, DRILLDOWN_ROWS)) await loadKernelInstanceMetrics(engine, call.id);
    }
    return;
  }
  const rows = kind === 'function' ? data.functions : data.operators;
  for (const {name, spanId} of rows.slice(0, DRILLDOWN_ROWS)) {
    const calls = await loadCallInstances(engine, kind, name, spanId);
    for (const call of calls.slice(0, DRILLDOWN_ROWS)) {
      await loadSampleWaterfall(engine, kind, call.id, name, call.ts, call.duration);
    }
  }
}

function spanElement(
  section: SpanSection,
  about: string,
  draw: (views: SpanViews) => m.Children,
  options: {
    readonly drilldown?: Drilldown;
    readonly prepare?: (engine: QueryEngine, data: ProfilerSpanData) => Promise<readonly TextTable[]>;
    readonly recorded?: (data: ProfilerSpanData) => boolean;
  } = {},
): ReportElement {
  const {drilldown, prepare, recorded} = options;
  return {
    about,
    params: {
      span: 'Which PyTorch profile to show, by its number in --profiles (default 1)',
      baseline: 'A second PyTorch profile to compare it with',
      ...(drilldown && {calls: `Include the calls of the top ${DRILLDOWN_ROWS} rows, up to 500 each (no value)`}),
    },
    async load(source, {params}): Promise<SpanSnapshot> {
      const data = await source.spanData(await source.span(params.span));
      if (recorded && !recorded(data)) throw new Error('This PyTorch profile has no data for this element.');
      const more = await prepare?.(source.saving, data);
      if (drilldown && params.calls !== undefined) await loadDrilldown(source.saving, data, drilldown);
      return {
        data, more,
        baseline: params.baseline === undefined ? undefined : await source.spanData(await source.span(params.baseline)),
      };
    },
    text: ({data, baseline, more = []}: SpanSnapshot) =>
      [...spanTables(section, data), ...more, ...baseline ? spanTables(section, baseline, BASELINE) : []],
    // The container that the UI uses inside an agent profile.
    view: ({data, baseline}: SpanSnapshot, page) => m('.pf-pytorch-overview.pf-pytorch-overview--embedded',
      draw(page.spanViews(data).show({data, baseline}))),
  };
}

// ---- Results of the agent's own queries ----

const COLUMNS = 'name:Label:format, separated by commas. Formats: number, percent, duration_ns, ' +
  'latency_ms, bytes, cost_usd, throughput_tok_s, throughput_req_s, share_bar, bar, string';

function columnSpecs(text: string | undefined): CustomColumnSpec[] | undefined {
  return text?.split(',').map((part) => {
    const [name = '', label, format] = part.split(':').map((item) => item.trim());
    return {name, label: label || undefined, format: checkedFormat(format)};
  });
}

function checkedFormat(format: string | undefined) {
  if (!format || format === 'auto') return undefined;
  const known = normalizeColumnFormat(format);
  if (known === 'auto') throw new Error(`Unknown format "${format}". ${COLUMNS}.`);
  return known;
}

function requireSql(body: string): string {
  if (body === '') throw new Error('Write a PerfettoSQL query between the tags.');
  return body;
}

function requireColumns(specs: readonly CustomColumnSpec[] | undefined, columns: readonly string[]): void {
  for (const {name} of specs ?? []) {
    if (!columns.includes(name)) throw new Error(`The query has no column "${name}". It returns ${columns.join(', ')}.`);
  }
}

/** The rows of a query, formatted as the element draws them. */
function queryTables({params, body}: Request, rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  specs?: readonly CustomColumnSpec[]): TextTable[] {
  const format = (name: string) => specs?.find((spec) => spec.name === name)?.format;
  return [{title: params.title, queries: [body], rows: rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) =>
    [name, value === null ? null : formatCustomCellValue(value as Row[string], format(name))])))}];
}

function cardElement(kind: CustomCardKind, about: string): ReportElement {
  return {
    about,
    body: 'sql',
    params: {title: 'Heading (required)', note: 'A sentence below the heading', columns: COLUMNS, limit: 'Rows shown at first (default 10)'},
    async load(source, {params, body}): Promise<CustomCardState> {
      if (!params.title) throw new Error('title="…" is required.');
      const columns = columnSpecs(params.columns);
      const result = await executeCustomCardQuery(source.engine, requireSql(body));
      if (result.error !== undefined) throw new Error(result.error);
      if (result.rows.length === 0) throw new Error('The query returned no rows.');
      requireColumns(columns, result.columns);
      return {
        id: params.title, kind, title: params.title, description: params.note, sql: body,
        columns, defaultLimit: count(params, 'limit', 10), result,
      };
    },
    view: (card: CustomCardState, {host}) => m(CustomSqlCard, {host, card}),
    text: ({result, columns}: CustomCardState, request) => queryTables(request, result!.rows, columns),
  };
}

interface CompareSnapshot {
  readonly columns: CustomColumnSpec[];
  readonly rows: Row[];
}

const COMPARE: ReportElement = {
  about: 'Two to four values per row as bars on one shared scale',
  body: 'sql',
  params: {title: 'Heading (required)', note: 'A sentence below the heading', columns: `The label column, then the values. ${COLUMNS}`},
  async load(source, {params, body}): Promise<CompareSnapshot> {
    if (!params.title) throw new Error('title="…" is required.');
    const columns = columnSpecs(params.columns) ?? [];
    if (columns.length < 3 || columns.length > 5) throw new Error('columns="…" must name a label and two to four values.');
    const result = await executeCustomCardQuery(source.engine, requireSql(body));
    if (result.error !== undefined) throw new Error(result.error);
    if (result.rows.length === 0) throw new Error('The query returned no rows.');
    requireColumns(columns, result.columns);
    return {columns, rows: [...result.rows]};
  },
  text: ({rows, columns}: CompareSnapshot, request) => queryTables(request, rows, columns),
  view({columns: [label, ...series], rows}: CompareSnapshot, _page, {params, body}) {
    const max = Math.max(...rows.flatMap((row) => series.map(({name}) => number(row[name]))));
    return m('.pf-card.ap-card.report-compare',
      m('h2', params.title),
      params.note && m('p.ap-muted', params.note),
      m('.report-compare__legend', series.map(({name, label: text}, i) =>
        m('span', m(`i.report-series-${i}`), text ?? name))),
      m('table', m('tbody', rows.map((row) => m('tr',
        m('th', {scope: 'row'}, String(row[label!.name] ?? '')),
        m('td.report-compare__bars', series.map(({name}, i) => m('.report-compare__track',
          m(`.report-compare__bar.report-series-${i}`, {
            style: {width: `${max > 0 ? Math.max(0, number(row[name])) / max * 100 : 0}%`},
          })))),
        series.map(({name, label: text, format}) => m('td.report-compare__value', {title: text ?? name},
          formatCustomCellValue(row[name], format))))))),
      m('details.report-sql', m('summary', 'SQL'), m('pre', body)));
  },
};

function valueText(value: Row[string], {params}: Request): string {
  const text = params.digits !== undefined && typeof value === 'number'
    ? value.toLocaleString('en-US', {minimumFractionDigits: Number(params.digits), maximumFractionDigits: Number(params.digits)})
    : formatCustomCellValue(value, checkedFormat(params.format));
  return text + (params.unit ?? '');
}

const VALUE: ReportElement = {
  about: 'One number from the trace, inside a sentence',
  body: 'sql',
  inline: true,
  params: {
    format: `Default number. ${COLUMNS.slice(COLUMNS.indexOf('Formats'))}`,
    digits: 'Digits after the decimal point, instead of a format',
    unit: 'Text after the number',
  },
  async load(source, {params, body}): Promise<Row[string]> {
    checkedFormat(params.format);
    if (params.digits !== undefined && !/^\d$/.test(params.digits)) throw new Error('digits="…" must be 0 to 9.');
    const result = await source.engine.query(requireSql(body));
    const columns = result.columns();
    if (columns.length !== 1 || result.numRows() !== 1) {
      throw new Error(`The query must return one row with one column, not ${result.numRows()} rows with ${columns.length}.`);
    }
    const value = result.iter({}).get(columns[0]!);
    if (value === null) throw new Error('The query returned NULL: this value was not recorded.');
    return typeof value === 'bigint' ? Number(value) : value;
  },
  text: valueText,
  view: (value: Row[string], _page, request) => m('span.report-value', {title: request.body}, valueText(value, request)),
};

interface LinkData extends Destination {
  readonly label: string;
}

const LINK: ReportElement = {
  about: 'Link that opens the recording in Agent Profiler, at a saved UI state',
  inline: true,
  params: {
    state: 'Path of a UI state file, relative to the page (default: just open the recording)',
    label: 'Text of the link (default: Open in Agent Profiler)',
  },
  async load(source, {params}): Promise<LinkData> {
    const label = params.label?.trim() || 'Open in Agent Profiler';
    return {label, ...await source.resolveLink?.(params.state?.trim() || undefined)};
  },
  // An address can't tell the UI what to show, so agents get the event's ID.
  text: ({label, event}: LinkData) => event !== undefined ? `${label} (event ${event})` : label,
  view: ({label, state}: LinkData, page) =>
    m('button.report-link', {type: 'button', title: 'Open in Agent Profiler', onclick: () => page.showInUi({state})}, `${label} ↗`),
};

/** All elements, by the name after `ap-`. */
export const ELEMENTS: Readonly<Record<string, ReportElement>> = {
  'value': VALUE,
  'table': cardElement('table', 'Rows of a query, with sorting and filters'),
  'bars': cardElement('bars', 'One bar per row of a query'),
  'metrics': cardElement('metrics', 'Large numbers from a query with one row, or label and value columns'),
  'compare': COMPARE,
  'link': LINK,

  'summary': profileElement('Speed, duration and the session of an agent profile',
    ['headline', 'runs', 'session_activity'], (views) => views.overviewCard()),
  'activity': profileElement('Time in model responses, tools and both',
    ['activity', 'system_summary'], (views) => views.activityCard()),
  'cost': profileElement('USD spend breakdown across input, cache write, cache read, output and helpers',
    ['runs'], (views) => views.costCard(),
    (data) => numericOrUndefined(data.runs?.rows?.[0]?.cost_usd) !== undefined),
  'turns': TURNS,
  'models': profileElement('Latency and tokens by model', ['models'], (views) => views.modelsCard()),
  'tools': profileElement('Calls, time and errors by tool',
    ['tools', 'system_tool_summary'], (views) => views.toolSummaryCard()),
  'tool-calls': profileElement('Slowest and unfinished tool calls',
    ['slow', 'system_tools'], (views) => views.toolCallsCard()),
  'scripts': profileElement('Scripts and the calls they make',
    ['scripts', 'script_calls'], (views) => views.scriptsCard(), (data) => hasRows(data, 'scripts')),
  'parallelism': profileElement('How many tools ran at once',
    ['activity', 'concurrency'], (views) => views.parallelCard()),
  'context': profileElement('Context size over time, prompt cache reuse and what filled it',
    ['context_latest', 'context_snapshots', 'context_changes', 'context_history', 'context_compactions', 'context_cache'],
    (views) => views.contextCard()),
  'sessions': profileElement('Sessions and subagents',
    ['sessions', 'capture_activity', 'system_sessions'], (views) => views.sessionsCard()),
  'health': profileElement('Gaps and errors in the recording', ['summary', 'health'], (views) => views.healthCard()),
  'system': profileElement('CPU, memory and I/O of the host and the agent',
    ['system_summary', 'system_process_groups', 'system_tool_summary'],
    (views) => [views.systemCard(), views.processGroupsCard(), views.toolSystemSummaryCard()], hasSystem),
  'processes': profileElement('Processes the agent started',
    ['system_processes'], (views) => views.processesCard(), hasSystem),
  'threads': profileElement('Threads with the most CPU time', ['system_threads'], (views) => views.threadsCard(),
    (data) => hasRows(data, 'system_threads')),

  'inference': inferenceElement('GPU work of linked inference steps by stage', false),
  'inference-steps': inferenceElement('Linked inference steps with their stages and kernels', true),

  'profile': spanElement('profile', 'What a PyTorch profile recorded, with its function timeline',
    (views) => views.summaryCard(), {
      prepare: async (engine, data) => data.functions.length > 0
        ? overlapTables(data, await loadRecordingWaterfall(engine, data.span)) : [],
    }),
  'accelerators': spanElement('accelerators', 'Each accelerator with its utilization, graphs and kernels',
    (views) => views.accelerators(), {recorded: (data) => data.deviceWork > 0}),
  'kernels': spanElement('kernels', 'GPU kernels by total time',
    (views) => views.kernels(), {drilldown: 'kernel', recorded: (data) => data.kernels.length > 0}),
  'functions': spanElement('functions', 'Annotated functions by time',
    (views) => views.functions(), {drilldown: 'function', recorded: (data) => data.functions.length > 0}),
  'operators': spanElement('operators', 'PyTorch operators by time',
    (views) => views.operators(), {drilldown: 'operator', recorded: (data) => data.operators.length > 0}),
  'tensors': spanElement('tensors', 'Operator inputs by shape and type',
    (views) => views.tensors(), {recorded: (data) => data.tensorInputs.length > 0}),
  'memory': spanElement('memory', 'Tensor memory peaks and changes',
    (views) => views.memory(), {recorded: (data) => data.memory.length > 0}),
  'steps': spanElement('steps', 'Training or inference step times',
    (views) => views.steps(), {recorded: (data) => data.timing.markers.length > 0}),
  'ranks': spanElement('ranks', 'Ranks of a distributed run side by side',
    (views) => views.ranks(), {recorded: (data) => (data.ranksSummary?.length ?? 0) > 0}),
  'workload': spanElement('workload', 'Throughput and latency of a benchmark',
    (views) => views.workload(), {recorded: (data) => data.workloadMetrics !== undefined}),
};

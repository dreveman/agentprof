// SPDX-License-Identifier: Apache-2.0
// What an element shows, as text for agents. Columns keep their SQL names and
// rows their event IDs, so that a reader can query further. Data that only
// draws a chart is left out.
import {inferenceWork} from '../plugins/dev.agentprof.Agentprof/inference_analysis';
import type {OverviewSection} from '../plugins/dev.agentprof.Agentprof/overview_loader';
import {inferenceWindowQuery, overviewQueryFor, turnEventsQuery} from '../plugins/dev.agentprof.Agentprof/overview_queries';
import {number, type Row} from '../plugins/dev.agentprof.Agentprof/profile_format';
import type {ProfileData} from '../plugins/dev.agentprof.Agentprof/profile_views';
import type {KernelSummary, ProfilerSpanData, RecordingWaterfallData} from '../plugins/org.pytorch.PyTorchProfiler/overview_data';

type Cell = Row[string] | number | undefined;
type Cells = Readonly<Record<string, Cell>>;

export interface TextTable {
  /** The queries that return these rows, or the rows they were calculated from. */
  readonly queries?: readonly string[];
  /** The SQL table the rows come from, or what they are. */
  readonly title?: string;
  readonly rows: readonly Cells[];
  /** How many rows there are, if `rows` has only some of them. */
  readonly total?: number;
  /** The query stopped at its limit, so there can be more. */
  readonly atLeast?: boolean;
  /** Which rows were picked. The default is the first ones. */
  readonly picked?: string;
}

export const TEXT_ROWS = 20;
const TEXT_LENGTH = 160;
// Kernel names can fill pages. The sample ID leads to the full name.
const LENGTHS: Readonly<Record<string, number>> = {kernel: 80, categories: 400};
// From this many rows on, a column with only one value is written once.
const REPEATED_ROWS = 3;

// Text of prompts, replies, arguments and outputs. Left out unless asked for.
export const CONTENT = new Set([
  'prompt_text', 'response_text', 'intent', 'arguments', 'output', 'cmdline',
  'question_ids', 'classifier_questions', 'classifier_answers',
]);

/** Few digits are enough to read and to check. Whole numbers can be IDs, so they stay. */
function numberText(value: number): string {
  if (!Number.isFinite(value) || Number.isInteger(value)) return String(value);
  const size = Math.abs(value);
  return String(size < 1000 ? Number(value.toPrecision(size < 1 ? 3 : 4)) : Math.round(value));
}

/** Text that stays on its line and can't become markup where Markdown is displayed. */
export function inlineText(text: string): string {
  // Backslashes before the character would undo its escape.
  return text.replace(/\s+/g, ' ').replace(/(\\*)(\||<(?=[a-z/!]))/gi, '$1$1\\$2');
}

function cellText(name: string, value: Cell): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return numberText(value);
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  let text = String(value);
  const length = LENGTHS[name] ?? TEXT_LENGTH;
  if (text.length > length) text = `${text.slice(0, length)}…`;
  // Quoted, so that recorded text cannot pass for a part of the report.
  return inlineText(CONTENT.has(name) ? JSON.stringify(text) : text);
}

/** One row as a line, several as a Markdown table. */
export function tableText({title, rows, total = rows.length, atLeast = false, picked = 'first'}: TextTable, reference = ''): string {
  const shown = rows.slice(0, TEXT_ROWS);
  const size = total > shown.length ? `${picked} ${shown.length} of ${atLeast ? 'at least ' : ''}${total} rows` : `${total} ${total === 1 ? 'row' : 'rows'}`;
  const names = [...new Set(shown.flatMap((row) => Object.keys(row)))];
  const empty = names.filter((name) => shown.every((row) => row[name] === null || row[name] === undefined));
  const used = names.filter((name) => !empty.includes(name));
  const pair = (name: string) => `${name}: ${cellText(name, shown[0]![name])}`;
  const repeated = shown.length < REPEATED_ROWS ? []
    : used.slice(1).filter((name) => shown.every((row) => row[name] === shown[0]![name]));
  const columns = used.filter((name) => !repeated.includes(name));
  // Recorded text can be missing because it was left out, which the report says once.
  const missing = empty.filter((name) => !CONTENT.has(name));
  const lines = [[
    `${title ?? 'Rows'}${reference} (${size})`,
    repeated.length > 0 && `in all rows ${repeated.map(pair).join(' · ')}`,
    missing.length > 0 && `no values for ${missing.join(', ')}`,
  ].filter(Boolean).join('; ')];
  if (shown.length === 1) {
    lines.push(columns.map(pair).join(' · '));
  } else if (shown.length > 1) {
    lines.push(`| ${columns.join(' | ')} |`, `|${'---|'.repeat(columns.length)}`);
    for (const row of shown) lines.push(`| ${columns.map((name) => cellText(name, row[name])).join(' | ')} |`);
  }
  return lines.join('\n');
}

/** The rows with the largest values, in their original order. */
function largest<T>(rows: readonly T[], size: (row: T) => number): T[] {
  const chosen = new Set([...rows].sort((a, b) => size(b) - size(a)).slice(0, TEXT_ROWS));
  return rows.filter((row) => chosen.has(row));
}

/** Rows spread over the whole list, with the first and the last. */
function spread<T>(rows: readonly T[]): readonly T[] {
  if (rows.length <= TEXT_ROWS) return rows;
  return Array.from({length: TEXT_ROWS}, (_, i) => rows[Math.round(i * (rows.length - 1) / (TEXT_ROWS - 1))]!);
}

const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').trim();

const choose = (row: Row, names: readonly string[]): Cells => Object.fromEntries(names.map((name) => [name, row[name]]));

const OPTIONAL_COST_COLUMNS = new Set([
  'cost_usd', 'cost_input_usd', 'cost_output_usd', 'cost_cache_read_usd',
  'cost_cache_write_usd', 'auxiliary_cost_usd', 'cost_samples',
]);

function chooseRows(rows: readonly Row[], names: readonly string[]): Cells[] {
  const hasCost = rows.some((row) => row.cost_usd !== null && row.cost_usd !== undefined);
  const selected = hasCost ? names : names.filter((name) => !OPTIONAL_COST_COLUMNS.has(name));
  return rows.map((row) => choose(row, selected));
}

// ---- Agent profiles ----

/** The columns to print. Sections that only draw a chart are not here. */
export const SECTION_COLUMNS: Partial<Record<OverviewSection, readonly string[]>> = {
  runs: ['capture_id', 'session', 'harness', 'provider', 'model', 'effort', 'session_labels', 'duration_ms', 'model_busy_ms',
    'tokens_per_s', 'turns', 'responses', 'tools', 'incomplete', 'subagents', 'prompt_tokens', 'prompt_samples',
    'cache_read_tokens', 'output_tokens', 'cost_usd', 'cost_input_usd', 'cost_output_usd',
    'cost_cache_read_usd', 'cost_cache_write_usd', 'auxiliary_cost_usd', 'cost_samples', 'peak_context',
    'context_window_tokens', 'context_share', 'peak_model_responses'],
  summary: ['sessions', 'turns', 'incomplete', 'unavailable_children', 'clock_errors'],
  activity: ['models_only_ms', 'tools_only_ms', 'overlap_ms', 'scripts_only_ms', 'tool_active_ms', 'parallel_ms', 'peak_tools'],
  models: ['provider', 'model', 'responses', 'first_content_ms', 'latency_samples', 'duration_ms', 'prompt_tokens', 'prompt_samples',
    'cache_read_tokens', 'output_tokens', 'output_samples', 'cost_usd', 'cost_input_usd', 'cost_output_usd',
    'cost_cache_read_usd', 'cost_cache_write_usd', 'cost_samples'],
  tools: ['tool', 'calls', 'work_ms', 'longest_ms', 'errors', 'outcomes', 'incomplete'],
  turn_summary: ['turns', 'root_turns', 'completed_turns', 'total_turn_ms', 'avg_turn_ms', 'longest_turn_ms',
    'models_only_ms', 'tools_only_ms', 'overlap_ms', 'unattributed_ms', 'model_calls', 'tools',
    'output_tokens', 'cost_usd', 'cost_samples', 'avg_responses_per_turn', 'avg_tools_per_turn'],
  system_tool_summary: ['tool', 'calls', 'concurrent_calls', 'cpu_ms', 'harness_cpu_ms', 'child_cpu_ms',
    'runnable_ms', 'uninterruptible_ms', 'spawned_children'],
  slow: ['id', 'tool', 'duration_ms', 'incomplete', 'is_error', 'intent', 'arguments', 'output'],
  system_tools: ['tool_id', 'tool', 'duration_ms', 'concurrent_tools', 'harness_running_ms', 'child_running_ms', 'runnable_ms',
    'uninterruptible_ms', 'spawned_children', 'child_processes'],
  scripts: ['id', 'script', 'language', 'line_count', 'calls', 'duration_ms', 'is_error', 'incomplete', 'intent', 'arguments'],
  script_calls: ['script_id', 'id', 'tool', 'depth', 'duration_ms', 'is_error', 'incomplete', 'intent', 'arguments'],
  context_latest: ['event_id', 'capture_id', 'stage', 'basis', 'coverage', 'estimated_tokens', 'reported_tokens', 'window_tokens',
    'compact_threshold_tokens', 'omitted_changes', 'categories'],
  context_snapshots: ['event_id', 'capture_id', 'stage', 'estimated_tokens', 'reported_tokens'],
  context_changes: ['snapshot_id', 'category', 'change', 'delta_tokens', 'tokens', 'source_kind', 'event_id', 'tool', 'label'],
  context_compactions: ['event_id', 'capture_id', 'dur', 'before_tokens', 'after_tokens', 'cost_usd'],
  context_cache: ['event_id', 'capture_id', 'model', 'query_source', 'prompt_tokens', 'cache_read_tokens',
    'reusable_tokens', 'lost_tokens', 'new_tokens', 'idle_gap_ms', 'cache_loss_cause',
    'cost_usd', 'cost_input_usd', 'cost_output_usd', 'cost_cache_read_usd', 'cost_cache_write_usd'],
  sessions: ['capture_id', 'parent_capture_id', 'role', 'harness', 'model', 'session', 'duration_ms', 'model_busy_ms', 'tokens_per_s',
    'turns', 'responses', 'tools', 'incomplete', 'prompt_tokens', 'prompt_samples', 'cache_read_tokens', 'output_tokens',
    'cost_usd', 'cost_input_usd', 'cost_output_usd', 'cost_cache_read_usd', 'cost_cache_write_usd', 'auxiliary_cost_usd',
    'cost_samples', 'peak_context', 'context_window_tokens', 'prompt_text'],
  system_sessions: ['capture_id', 'harness_cpu_ms', 'child_cpu_ms', 'runnable_delay_ms', 'uninterruptible_ms', 'peak_tree_rss_bytes',
    'child_processes'],
  health: ['metric', 'value'],
  system_summary: ['harness_cpu_ms', 'child_cpu_ms', 'total_cpu_ms', 'runnable_delay_ms', 'uninterruptible_ms', 'wait_ms',
    'io_wait_ms', 'child_processes', 'peak_tree_rss_bytes', 'host_cpu_busy_pct', 'host_cpu_iowait_pct', 'host_forks',
    'major_page_faults', 'min_mem_available_pct'],
  system_process_groups: ['process_name', 'relation', 'instances', 'thread_count', 'running_ms', 'runnable_ms',
    'uninterruptible_ms', 'peak_rss_bytes', 'perf_samples'],
  system_processes: ['upid', 'pid', 'process_name', 'relation', 'depth', 'thread_count', 'running_ms', 'runnable_ms',
    'uninterruptible_ms', 'peak_rss_bytes'],
  system_threads: ['process_name', 'thread_name', 'is_main_thread', 'running_ms', 'runnable_ms', 'uninterruptible_ms', 'io_wait_ms',
    'max_runnable_ms', 'top_blocked_function'],
  system_turns: ['prompt_id', 'harness_cpu_ms', 'child_cpu_ms', 'runnable_ms', 'uninterruptible_ms', 'peak_tree_rss_bytes',
    'spawned_children'],
};

/** The table or view behind a section, which a reader can query. */
function sectionTable(section: OverviewSection, profileId: number): string {
  return /FROM (dev_agentprof_\w+)/.exec(overviewQueryFor(section, profileId))?.[1] ?? section;
}

export function sectionTables(keys: readonly OverviewSection[], data: ProfileData, profileId: number, suffix = ''): TextTable[] {
  return keys.flatMap((key) => {
    const limit = /LIMIT (\d+)/.exec(overviewQueryFor(key, profileId))?.[1];
    const names = SECTION_COLUMNS[key];
    const rows = data[key]?.rows;
    if (names === undefined || rows === undefined) return [];
    // This view has a row of empty values without system data.
    if (key === 'system_summary' && !number(rows[0]?.has_system_data)) return [];
    const sampled = key === 'context_snapshots' ? spread(rows) : rows;
    return [{
      queries: [oneLine(overviewQueryFor(key, profileId))],
      title: sectionTable(key, profileId) + suffix,
      rows: chooseRows(sampled, names),
      total: rows.length,
      atLeast: limit !== undefined && rows.length >= Number(limit),
      picked: sampled === rows ? undefined : 'evenly spaced',
    }];
  });
}

const TURN_COLUMNS = ['prompt_id', 'turn_number', 'capture_id', 'incomplete', 'model_calls', 'tools', 'models_only_ns', 'tools_only_ns',
  'overlap_ns', 'unattributed_ns', 'cost_usd', 'cost_samples', 'prompt_text'];
const EVENT_COLUMNS = ['id', 'kind', 'name', 'measured_ns', 'first_content_ms', 'output_tokens', 'incomplete', 'is_error', 'child_session',
  'child_prompt_id', 'cost_usd'];
const EVENT_TEXT = ['intent', 'arguments', 'response_text'];
const STEP_COLUMNS = ['message_id', 'forward_id', 'step_id', 'stage', 'batch_size', 'query_tokens', 'kv_tokens',
  'prior_kv_tokens', 'batch_query_tokens', 'batch_kv_tokens'];

const inTurns = (turns: readonly Row[]) => `prompt_id IN (${turns.map((turn) => turn.prompt_id).join(', ')})`;
/** Rows about the model responses of these turns. */
const ofTurns = (turns: readonly Row[]) => `message_id IN (SELECT id FROM dev_agentprof_turn_events WHERE ${inTurns(turns)})`;

export function turnTables(
  profileId: number,
  turns: readonly Row[],
  events: ReadonlyMap<number, {readonly rows?: readonly Row[]}>,
  system: ReadonlyMap<number, Row> | undefined,
  steps: readonly Row[],
): TextTable[] {
  const all = turns.flatMap((turn) => (events.get(number(turn.prompt_id))?.rows ?? []).map((event) => ({turn, event})));
  const total = turns.reduce((sum, turn) => sum + number(events.get(number(turn.prompt_id))?.rows?.[0]?.total_events), 0);
  const chosen = largest(all, ({event}) => number(event.measured_ns));
  const linked = all.filter(({event}) => event.inference_steps !== undefined);
  const systemRows = turns.map((turn) => system?.get(number(turn.prompt_id))).filter((row) => row !== undefined);
  const hasEventCost = chosen.some(({event}) => event.cost_usd !== null && event.cost_usd !== undefined);
  const eventColumns = hasEventCost
    ? [...EVENT_COLUMNS, ...EVENT_TEXT]
    : [...EVENT_COLUMNS.filter((name) => !OPTIONAL_COST_COLUMNS.has(name)), ...EVENT_TEXT];
  return [
    {
      title: 'dev_agentprof_turns_with_prompts',
      queries: [`INCLUDE PERFETTO MODULE dev.agentprof.sessions; INCLUDE PERFETTO MODULE dev.agentprof.turns; SELECT * FROM dev_agentprof_turns_with_prompts WHERE capture_id IN (SELECT capture_id FROM dev_agentprof_capture_hierarchy WHERE root_capture_id = ${profileId})${number(turns[0]?.total_turns) > turns.length ? '' : ` AND ${inTurns(turns)}`} ORDER BY start_ts`],
      rows: chooseRows(turns, TURN_COLUMNS),
      total: number(turns[0]?.total_turns),
    },
    {
      title: 'dev_agentprof_turn_waterfall',
      queries: [
        ...new Set(chosen.map(({turn}) => oneLine(turnEventsQuery(number(turn.prompt_id))))),
        // The queries above can leave out other turns, and the end of long ones.
        ...turns.length > 1 || total > all.length
          ? [`INCLUDE PERFETTO MODULE dev.agentprof.turns; SELECT * FROM dev_agentprof_turn_events WHERE ${inTurns(turns)} ORDER BY measured_ns DESC`] : [],
      ],
      rows: chosen.map(({turn, event}) => ({
        // From the start of the turn, as the timeline draws it.
        offset_ms: event.start_ts === null ? null : Number(BigInt(event.start_ts as bigint) - BigInt(turn.start_ts as bigint)) / 1e6,
        prompt_id: turn.prompt_id,
        ...choose(event, eventColumns),
      })),
      // Only the events that were loaded can be compared.
      total: all.length,
      atLeast: total > all.length,
      picked: 'longest',
    },
    ...systemRows.length > 0 ? [{
      title: 'dev_agentprof_turn_system_activity',
      queries: [`${oneLine(overviewQueryFor('system_turns', profileId))} WHERE ${inTurns(turns)}`],
      rows: systemRows.map((row) => choose(row, SECTION_COLUMNS.system_turns!)),
    }] : [],
    // The steps below say more.
    ...linked.length > 0 && steps.length === 0 ? [{
      title: 'dev_agentprof_message_inference',
      queries: [`INCLUDE PERFETTO MODULE dev.agentprof.inference_links; SELECT * FROM dev_agentprof_message_inference WHERE ${ofTurns(turns)}`],
      rows: linked.map(({event}) => ({
        message_id: event.id, recorded_steps: event.inference_steps, prefill_steps: event.inference_prefill,
        decode_steps: event.inference_decode, prompt_tokens: event.inference_prompt_tokens,
        completion_tokens: event.inference_completion_tokens,
        kv_cached_tokens: event.inference_kv_cached_tokens,
        kv_cache_source: event.inference_kv_cache_source,
      })),
    }] : [],
    ...steps.length > 0 ? [{
      title: 'dev_agentprof_message_steps',
      queries: [`INCLUDE PERFETTO MODULE dev.agentprof.inference; SELECT * FROM dev_agentprof_message_steps WHERE ${ofTurns(turns)} AND forward_id IS NOT NULL ORDER BY message_id, forward_id`],
      rows: steps.map((row) => choose(row, STEP_COLUMNS)),
    }] : [],
  ];
}

/** GPU work by stage, with the sums and shares of the drawn table. */
export function inferenceTables(profileId: number, spanId: number, rows: readonly Row[], steps: boolean): TextTable[] {
  const queries = [oneLine(inferenceWindowQuery(profileId, spanId))];
  const {messages, selected, phases, work, totals} = inferenceWork(rows);
  const names = [...phases.keys()];
  const key = (phase: string) => phase.toLowerCase().match(/\w+/g)!.join('_');
  const gpu = new Map<number, number>();
  for (const row of rows) {
    if (row.summed_gpu_ns !== null) gpu.set(number(row.step_id), (gpu.get(number(row.step_id)) ?? 0) + number(row.summed_gpu_ns));
  }
  return [
    {
      title: 'Linked inference steps',
      queries,
      rows: [{model_responses: messages.size, ...Object.fromEntries(names.map((name) => [`${key(name)}_steps`, phases.get(name)!.size]))}],
    },
    ...work.size > 0 ? [{
      title: 'Summed GPU work by stage, with its share of the column',
      queries,
      rows: [...work].map(([stage, group]) => ({
        stage,
        ...Object.fromEntries(names.flatMap((name) => {
          const ns = group.get(name);
          const total = totals.get(name);
          return [[`${key(name)}_gpu_ms`, ns === undefined ? null : ns / 1e6],
            [`${key(name)}_pct`, ns === undefined || !total ? null : 100 * ns / total]];
        })),
      })),
    }] : [],
    ...steps ? [{
      title: 'dev_agentprof_profile_step_totals',
      queries: [`INCLUDE PERFETTO MODULE dev.agentprof.inference_profile; SELECT * FROM dev_agentprof_profile_step_totals WHERE root_capture_id = ${profileId} AND span_id = ${spanId} ORDER BY ts`],
      rows: [...selected.values()].map((row) => ({
        ...choose(row, ['step_id', 'forward_id', 'stage', 'batch_size', 'linked_requests',
          'query_tokens', 'kv_tokens', 'prior_kv_tokens', 'batch_query_tokens', 'batch_kv_tokens', 'message_ids']),
        summed_gpu_ns: gpu.get(number(row.step_id)),
      })),
    }] : [],
  ];
}

// ---- PyTorch profiles ----

const ms = (value: bigint | undefined) => value === undefined ? undefined : Number(value) / 1e6;
const mean = (total: bigint, count: number) => count > 0 ? Number(total) / 1e6 / count : undefined;
const share = (part: bigint, total: bigint) => total > 0n ? 100 * Number(part) / Number(total) : undefined;
const list = (items: readonly unknown[] | null) => items && `[${items.map((item) => item ?? '?').join(', ')}]`;

// These return the columns below by their names. Other columns are calculated.
const PERCENTILES = 'p90_duration / 1e6 AS p90_ms, p99_duration / 1e6 AS p99_ms';
const SPAN_QUERIES = {
  span: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.spans; SELECT id AS span_id, dur / 1e6 AS duration_ms FROM org_pytorch_spans WHERE id = ${id}`,
  stats: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.spans; SELECT span_id, operator_calls, input_calls, python_calls, kernel_count AS kernels, kernel_time / 1e6 AS kernel_ms FROM org_pytorch_span_stats WHERE span_id = ${id}`,
  overlap: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.operators; SELECT ts / 1e6 AS functions_only_ms, dur / 1e6 AS kernels_only_ms, overlap / 1e6 AS overlap_ms FROM org_pytorch_recording_waterfall(${id}) WHERE row_kind = 'activity'`,
  devices: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.accelerators; SELECT id AS gpu, name, kernel_count AS kernels, kernel_time / 1e6 AS kernel_ms, busy_time / 1e6 AS busy_ms, stream_count AS streams, transfer_count AS transfers, transfer_bytes, transfer_time / 1e6 AS transfer_ms FROM org_pytorch_accelerator_devices WHERE span_id = ${id} ORDER BY device_index, id`,
  utilization: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.accelerators; SELECT ugpu AS gpu, utilization_pct, memory_utilization_pct, hbm_bytes, peak_memory_bytes AS counter_peak_bytes FROM org_pytorch_accelerator_utilization WHERE span_id = ${id} ORDER BY ugpu`,
  graphs: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.kernels; SELECT graph_id, ugpu AS gpu, launches AS replays, kernel_time / 1e6 AS total_ms FROM org_pytorch_cuda_graphs WHERE span_id = ${id}`,
  kernels: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.kernels; SELECT name AS kernel, ugpu AS gpu, count AS calls, total / 1e6 AS total_ms, ${PERCENTILES}, sample_id FROM org_pytorch_kernels WHERE span_id = ${id} ORDER BY total DESC, name`,
  functions: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.operators; SELECT name AS function, count AS calls, total / 1e6 AS total_ms, ${PERCENTILES}, sample_id FROM org_pytorch_functions WHERE span_id = ${id} ORDER BY total DESC, name`,
  operators: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.operators; SELECT name AS operator, count AS calls, self / 1e6 AS self_ms, inclusive / 1e6 AS total_ms, ${PERCENTILES}, sample_id FROM org_pytorch_operators WHERE span_id = ${id} ORDER BY self DESC, name`,
  tensors: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.tensor_shapes; SELECT operator, input, tensor, dtype, dims, strides, calls FROM org_pytorch_tensor_shapes WHERE span_id = ${id} ORDER BY calls DESC, operator, input, tensor`,
  memory: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.memory; SELECT device_type, device_id, events, peak_allocated AS peak_allocated_bytes, peak_reserved AS peak_reserved_bytes FROM org_pytorch_memory_summary WHERE span_id = ${id}`,
  allocations: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.memory; SELECT id, device_type, device_id, delta_bytes, allocated_bytes, reserved_bytes, operator FROM org_pytorch_memory_timeline WHERE span_id = ${id} ORDER BY ABS(delta_bytes) DESC, ts`,
  steps: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.steps; SELECT id, step_number AS step, name, ts FROM org_pytorch_step_markers WHERE span_id = ${id} ORDER BY ts, id`,
  ranks: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.ranks; SELECT rank, pid, device_index AS gpu, step_count AS steps, step_time / 1e6 AS step_ms, operator_calls, kernel_count AS kernels, kernel_time / 1e6 AS kernel_ms, compute_kernel_time / 1e6 AS compute_ms, collective_kernel_time / 1e6 AS collective_ms, busy_time / 1e6 AS busy_ms FROM org_pytorch_rank_summary WHERE span_id = ${id} ORDER BY rank, upid`,
  workload: (id: number) => `INCLUDE PERFETTO MODULE org.pytorch.workload; SELECT * FROM org_pytorch_workload_metrics WHERE span_id = ${id} LIMIT 1`,
} as const;
const spanQueries = (data: ProfilerSpanData, ...names: ReadonlyArray<keyof typeof SPAN_QUERIES>) =>
  names.map((name) => SPAN_QUERIES[name](data.span.id));

interface Percentiles {
  readonly p90Duration?: bigint;
  readonly p99Duration?: bigint;
}

const percentiles = (row: Percentiles) =>
  ({p90_ms: ms(row.p90Duration), p99_ms: ms(row.p99Duration)});

const kernelRows = (kernels: readonly KernelSummary[], total: bigint) => kernels.map((row) => ({
  kernel: row.name, gpu: row.ugpu, calls: row.count, total_ms: ms(row.total), share_pct: share(row.total, total),
  mean_ms: mean(row.total, row.count), ...percentiles(row), sample_id: row.sampleId,
}));

export type SpanSection = 'profile' | 'accelerators' | 'kernels' | 'functions' | 'operators' | 'tensors' | 'memory' | 'steps' |
  'ranks' | 'workload';

const SPAN_TABLES: Readonly<Record<SpanSection, (data: ProfilerSpanData) => TextTable[]>> = {
  profile: (data) => [{title: 'Profile', queries: spanQueries(data, 'span', 'stats'), rows: [{
    span_id: data.span.id, name: data.span.name, workload: data.span.workloadType, duration_ms: ms(data.span.duration),
    process: data.context.processName, pid: list(data.context.pids ?? (data.context.pid === null ? null : [data.context.pid])),
    ranks: data.context.ranks.length > 0 ? list(data.context.ranks) : undefined, world_size: data.context.worldSize,
    backend: data.context.backend, steps: data.timing.intervals.length, mean_step_ms: ms(data.timing.mean),
    operator_calls: data.operatorCalls, input_calls: data.inputCalls, python_calls: data.pythonCalls, kernels: data.kernelCount,
    kernel_ms: ms(data.kernelTime), device_busy_ms: ms(data.deviceBusyTime), device_utilization_pct: data.deviceUtilizationPct,
  }]}, ...data.workloadMetrics ? SPAN_TABLES.workload(data) : []],
  accelerators: (data) => [
    ...data.acceleratorDevices.length > 0 ? [{
      title: 'Accelerators',
      // The peak comes from a counter, or else from the allocator.
      queries: spanQueries(data, 'devices', 'utilization', ...data.memory.length > 0 ? ['memory' as const] : []),
      rows: data.acceleratorDevices.map((device) => ({
        gpu: device.id, name: device.name, kernels: device.kernelCount, kernel_ms: ms(device.kernelTime), busy_ms: ms(device.busyTime),
        busy_pct: device.busyTime && share(device.busyTime, data.span.duration), idle_ms: ms(device.emptyTime),
        utilization_pct: device.utilizationPct, memory_utilization_pct: device.memoryUtilizationPct, streams: device.streamCount,
        transfers: device.memoryTransferCount, transfer_bytes: device.memoryTransferBytes, transfer_ms: ms(device.memoryTransferTime),
        hbm_bytes: device.hbmBytes, peak_memory_bytes: device.peakMemoryBytes,
      })),
    }] : [],
    ...data.acceleratorDevices.some((device) => device.cudaGraphs?.length) ? [{
      title: 'CUDA graphs',
      queries: spanQueries(data, 'graphs'),
      rows: data.acceleratorDevices.flatMap((device) => (device.cudaGraphs ?? []).map((graph) => ({
        graph_id: graph.graphId, gpu: graph.ugpu, replays: graph.replayCount, nodes: graph.nodeCount, streams: graph.streamCount,
        total_ms: ms(graph.totalDuration), mean_ms: ms(graph.meanReplayDuration), p50_ms: ms(graph.p50ReplayDuration),
        p99_ms: ms(graph.p99ReplayDuration), max_ms: ms(graph.maxReplayDuration), sample_launch_id: graph.sampleLaunchId,
      }))),
    }] : [],
    ...data.kernels.length > 0 ? SPAN_TABLES.kernels(data) : [],
  ],
  kernels: (data) => [{title: 'Kernels', queries: spanQueries(data, 'kernels'), rows: kernelRows(data.kernels, data.kernelTime)}],
  functions: (data) => [{title: 'Functions', queries: spanQueries(data, 'functions'), rows: data.functions.map((row) => ({
    function: row.name, calls: row.count, total_ms: ms(row.total), mean_ms: mean(row.total, row.count),
    ...percentiles(row), operator_calls: row.operatorCalls,
    kernels: row.kernelCount, sample_id: row.sampleId,
  }))}],
  operators: (data) => [{title: 'Operators', queries: spanQueries(data, 'operators'), rows: data.operators.map((row) => ({
    operator: row.name, calls: row.count, self_ms: ms(row.self), total_ms: ms(row.inclusive),
    mean_ms: mean(row.inclusive, row.count), ...percentiles(row), sample_id: row.sampleId,
  }))}],
  tensors: (data) => [{title: 'Operator inputs', queries: spanQueries(data, 'tensors'), rows: data.tensorInputs.map((row) => ({
    operator: row.operator, input: row.input, dtype: row.dtype, dims: list(row.dims), strides: list(row.strides), calls: row.count,
  }))}],
  memory: (data) => [
    {title: 'Tensor memory by device', queries: spanQueries(data, 'memory'), rows: data.memory.map((row) => ({
      device_type: row.deviceType, device_id: row.deviceId, events: row.events, peak_allocated_bytes: row.peakAllocated,
      peak_reserved_bytes: row.peakReserved,
    }))},
    ...data.memoryPoints?.length ? [{
      title: 'Allocations and frees',
      queries: spanQueries(data, 'allocations'),
      rows: largest(data.memoryPoints, (row) => Math.abs(Number(row.deltaBytes))).map((row) => ({
        id: row.id, offset_ms: ms(row.ts - data.span.ts), device_type: row.deviceType, device_id: row.deviceId, delta_bytes: row.deltaBytes,
        allocated_bytes: row.allocatedBytes, reserved_bytes: row.reservedBytes, operator: row.operator,
      })),
      total: data.memoryPoints.length,
      picked: 'largest',
    }] : [],
  ],
  steps: ({timing, span}) => [
    {title: 'Step time', queries: [SPAN_QUERIES.steps(span.id)], rows: [{
      markers: timing.markers.length, steps: timing.intervals.length, mean_ms: ms(timing.mean), min_ms: ms(timing.min),
      p50_ms: ms(timing.p50), p90_ms: ms(timing.p90), p99_ms: ms(timing.p99), max_ms: ms(timing.max),
    }]},
    ...timing.intervals.length > 0 ? [{
      title: 'Steps',
      queries: [SPAN_QUERIES.steps(span.id)],
      rows: largest(timing.intervals, (row) => Number(row.duration)).map(({marker, duration}) =>
        ({id: marker.id, step: marker.stepNumber, name: marker.name, duration_ms: ms(duration)})),
      total: timing.intervals.length,
      picked: 'longest',
    }] : [],
  ],
  ranks: (data) => [{title: 'Ranks', queries: spanQueries(data, 'ranks'), rows: (data.ranksSummary ?? []).map((row) => ({
    rank: row.rank, pid: row.pid, gpu: row.deviceIndex, device: row.deviceName, steps: row.stepCount, step_ms: ms(row.stepTime),
    active_ms: ms(row.activeDuration), operator_calls: row.operatorCalls, kernels: row.kernelCount, kernel_ms: ms(row.kernelTime),
    compute_ms: ms(row.computeKernelTime), collective_ms: ms(row.collectiveKernelTime), busy_ms: ms(row.deviceBusyTime),
  }))}],
  workload: (data) => {
    const {workloadMetrics} = data;
    if (workloadMetrics === undefined) return [];
    const {ts: _ts, duration: _duration, spanIndex: _index, trackName: _track, sliceId: id, ...metrics} = workloadMetrics;
    return [{title: 'Workload metrics', queries: spanQueries(data, 'workload'), rows: [Object.fromEntries(Object.entries({id, ...metrics})
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => [name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]))]}];
  },
};

/** How the profile's time divides between functions and kernels. */
export function overlapTables(data: ProfilerSpanData, {functionsOnly, kernelsOnly, overlap}: RecordingWaterfallData): TextTable[] {
  const gap = data.span.duration - functionsOnly - kernelsOnly - overlap;
  return [{title: 'Time in functions and kernels', queries: spanQueries(data, 'overlap'), rows: [{
    functions_only_ms: ms(functionsOnly), kernels_only_ms: ms(kernelsOnly), overlap_ms: ms(overlap),
    unattributed_ms: ms(gap > 0n ? gap : 0n),
  }]}];
}

export function spanTables(section: SpanSection, data: ProfilerSpanData, suffix = ''): TextTable[] {
  return SPAN_TABLES[section](data).map((table) => ({...table, title: table.title + suffix}));
}

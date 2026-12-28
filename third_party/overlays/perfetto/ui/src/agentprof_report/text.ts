// SPDX-License-Identifier: Apache-2.0
// What an element shows, as text for agents. Columns keep their SQL names and
// rows their event IDs, so that a reader can query further. Data that only
// draws a chart is left out.
import {inferenceWork} from '../plugins/dev.agentprof.Agentprof/inference_analysis';
import type {OverviewSection} from '../plugins/dev.agentprof.Agentprof/overview_loader';
import {overviewQueryFor} from '../plugins/dev.agentprof.Agentprof/overview_queries';
import {number, type Row} from '../plugins/dev.agentprof.Agentprof/profile_format';
import type {ProfileData} from '../plugins/dev.agentprof.Agentprof/profile_views';
import type {KernelSummary, ProfilerSpanData, RecordingWaterfallData} from '../plugins/org.pytorch.PyTorchProfiler/overview_data';

type Cell = Row[string] | number | undefined;
type Cells = Readonly<Record<string, Cell>>;

export interface TextTable {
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

// Text of prompts, replies, arguments and outputs. Left out unless asked for.
export const CONTENT = new Set([
  'prompt_text', 'response_text', 'intent', 'arguments', 'output', 'cmdline',
  'question_ids', 'classifier_questions', 'classifier_answers',
]);

function numberText(value: number): string {
  if (!Number.isFinite(value) || Number.isInteger(value)) return String(value);
  return String(Math.abs(value) < 1 ? Number(value.toPrecision(3)) : Number(value.toFixed(Math.abs(value) < 1000 ? 3 : 1)));
}

function cellText(name: string, value: Cell): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return numberText(value);
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  let text = String(value);
  if (text.length > TEXT_LENGTH) text = `${text.slice(0, TEXT_LENGTH)}…`;
  // Quoted, so that recorded text cannot pass for a part of the report.
  text = CONTENT.has(name) ? JSON.stringify(text) : text.replace(/\s+/g, ' ');
  return text.replace(/\|/g, '\\|');
}

/** One row as a line, several as a Markdown table. */
export function tableText({title, rows, total = rows.length, atLeast = false, picked = 'first'}: TextTable): string {
  const shown = rows.slice(0, TEXT_ROWS);
  const lines: string[] = [];
  const size = total > shown.length ? `${picked} ${shown.length} of ${atLeast ? 'at least ' : ''}${total} rows` : `${total} ${total === 1 ? 'row' : 'rows'}`;
  if (title !== undefined || total > shown.length) lines.push(`${title ?? 'Rows'} (${size})`);
  const names = [...new Set(shown.flatMap((row) => Object.keys(row)))];
  const empty = names.filter((name) => shown.every((row) => row[name] === null || row[name] === undefined));
  const used = names.filter((name) => !empty.includes(name));
  if (shown.length === 1) {
    lines.push(used.map((name) => `${name}: ${cellText(name, shown[0]![name])}`).join(' · '));
  } else if (shown.length > 1) {
    lines.push(`| ${used.join(' | ')} |`, `|${' --- |'.repeat(used.length)}`);
    for (const row of shown) lines.push(`| ${used.map((name) => cellText(name, row[name])).join(' | ')} |`);
  }
  // Recorded text can be missing because it was left out, which the report says once.
  const missing = empty.filter((name) => !CONTENT.has(name));
  if (missing.length > 0) lines.push(`No values: ${missing.join(', ')}`);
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

const choose = (row: Row, names: readonly string[]): Cells => Object.fromEntries(names.map((name) => [name, row[name]]));

// ---- Agent profiles ----

/** The columns to print. Sections that only draw a chart are not here. */
export const SECTION_COLUMNS: Partial<Record<OverviewSection, readonly string[]>> = {
  runs: ['capture_id', 'session', 'harness', 'provider', 'model', 'effort', 'session_labels', 'duration_ms', 'model_busy_ms',
    'tokens_per_s', 'turns', 'responses', 'tools', 'incomplete', 'subagents', 'input_tokens', 'output_tokens', 'peak_context',
    'context_window_tokens', 'context_share', 'peak_model_responses'],
  summary: ['sessions', 'turns', 'incomplete', 'unavailable_children', 'clock_errors'],
  activity: ['models_only_ms', 'tools_only_ms', 'overlap_ms', 'scripts_only_ms', 'tool_active_ms', 'parallel_ms', 'peak_tools'],
  models: ['provider', 'model', 'responses', 'first_content_ms', 'latency_samples', 'duration_ms', 'input_tokens', 'input_samples',
    'output_tokens', 'output_samples', 'cache_read_tokens'],
  tools: ['tool', 'calls', 'work_ms', 'longest_ms', 'errors', 'outcomes', 'incomplete'],
  system_tool_summary: ['tool', 'calls', 'concurrent_calls', 'cpu_ms', 'uninterruptible_ms', 'spawned_children'],
  slow: ['id', 'tool', 'duration_ms', 'incomplete', 'is_error', 'intent', 'arguments', 'output'],
  system_tools: ['tool_id', 'tool', 'duration_ms', 'concurrent_tools', 'harness_running_ms', 'child_running_ms', 'runnable_ms',
    'uninterruptible_ms', 'spawned_children', 'child_processes'],
  scripts: ['id', 'script', 'language', 'line_count', 'calls', 'duration_ms', 'is_error', 'incomplete', 'intent', 'arguments'],
  script_calls: ['script_id', 'id', 'tool', 'depth', 'duration_ms', 'is_error', 'incomplete', 'intent', 'arguments'],
  context_latest: ['event_id', 'capture_id', 'stage', 'basis', 'coverage', 'estimated_tokens', 'reported_tokens', 'window_tokens',
    'compact_threshold_tokens', 'omitted_changes', 'categories'],
  context_snapshots: ['event_id', 'capture_id', 'stage', 'estimated_tokens', 'reported_tokens'],
  context_changes: ['snapshot_id', 'category', 'change', 'delta_tokens', 'tokens', 'source_kind', 'event_id', 'tool', 'label'],
  context_compactions: ['event_id', 'capture_id', 'dur', 'before_tokens', 'after_tokens'],
  sessions: ['capture_id', 'parent_capture_id', 'role', 'harness', 'model', 'session', 'duration_ms', 'model_busy_ms', 'tokens_per_s',
    'turns', 'responses', 'tools', 'incomplete', 'input_tokens', 'output_tokens', 'peak_context', 'context_window_tokens', 'prompt_text'],
  system_sessions: ['capture_id', 'harness_cpu_ms', 'child_cpu_ms', 'runnable_delay_ms', 'uninterruptible_ms', 'peak_tree_rss_bytes',
    'child_processes'],
  health: ['metric', 'value'],
  system_summary: ['harness_cpu_ms', 'child_cpu_ms', 'runnable_delay_ms', 'uninterruptible_ms', 'io_wait_ms', 'child_processes',
    'peak_tree_rss_bytes', 'host_cpu_busy_pct', 'host_cpu_iowait_pct', 'host_forks', 'major_page_faults', 'min_mem_available_pct'],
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
      title: sectionTable(key, profileId) + suffix,
      rows: sampled.map((row) => choose(row, names)),
      total: rows.length,
      atLeast: limit !== undefined && rows.length >= Number(limit),
      picked: sampled === rows ? undefined : 'evenly spaced',
    }];
  });
}

const TURN_COLUMNS = ['prompt_id', 'turn_number', 'capture_id', 'incomplete', 'model_calls', 'tools', 'models_only_ns', 'tools_only_ns',
  'overlap_ns', 'unattributed_ns', 'prompt_text'];
const EVENT_COLUMNS = ['id', 'kind', 'name', 'measured_ns', 'first_content_ms', 'output_tokens', 'incomplete', 'is_error', 'child_session',
  'child_prompt_id'];
const EVENT_TEXT = ['intent', 'arguments', 'response_text'];
const LINK_COLUMNS = ['inference_steps', 'inference_prefill', 'inference_decode'];
const STEP_COLUMNS = ['message_id', 'forward_id', 'step_id', 'stage', 'batch_size', 'query_tokens', 'kv_tokens'];

export function turnTables(
  turns: readonly Row[],
  events: ReadonlyMap<number, {readonly rows?: readonly Row[]}>,
  system: ReadonlyMap<number, Row> | undefined,
  steps: readonly Row[],
): TextTable[] {
  const all = turns.flatMap((turn) => (events.get(number(turn.prompt_id))?.rows ?? []).map((event) => ({turn, event})));
  const total = turns.reduce((sum, turn) => sum + number(events.get(number(turn.prompt_id))?.rows?.[0]?.total_events), 0);
  const chosen = largest(all, ({event}) => number(event.measured_ns));
  const linked = chosen.some(({event}) => event.inference_steps !== undefined);
  const systemRows = turns.map((turn) => system?.get(number(turn.prompt_id))).filter((row) => row !== undefined);
  return [
    {title: 'dev_agentprof_turns_with_prompts', rows: turns.map((turn) => choose(turn, TURN_COLUMNS)), total: number(turns[0]?.total_turns)},
    {
      title: 'dev_agentprof_turn_waterfall',
      rows: chosen.map(({turn, event}) => ({
        prompt_id: turn.prompt_id,
        // From the start of the turn, as the timeline draws it.
        offset_ms: event.start_ts === null ? null : Number(BigInt(event.start_ts as bigint) - BigInt(turn.start_ts as bigint)) / 1e6,
        ...choose(event, [...EVENT_COLUMNS, ...linked ? LINK_COLUMNS : [], ...EVENT_TEXT]),
      })),
      total,
      picked: 'longest',
    },
    ...systemRows.length > 0
      ? [{title: 'dev_agentprof_turn_system_activity', rows: systemRows.map((row) => choose(row, SECTION_COLUMNS.system_turns!))}] : [],
    ...steps.length > 0 ? [{title: 'dev_agentprof_message_steps', rows: steps.map((row) => choose(row, STEP_COLUMNS))}] : [],
  ];
}

/** GPU work by stage, with the sums and shares of the drawn table. */
export function inferenceTables(rows: readonly Row[], steps: boolean): TextTable[] {
  const {messages, selected, phases, work, totals} = inferenceWork(rows);
  const names = [...phases.keys()];
  const key = (phase: string) => phase.toLowerCase().match(/\w+/g)!.join('_');
  const gpu = new Map<number, number>();
  for (const row of rows) {
    if (row.summed_gpu_ns !== null) gpu.set(number(row.step_id), (gpu.get(number(row.step_id)) ?? 0) + number(row.summed_gpu_ns));
  }
  return [
    {
      title: 'Linked inference steps, from dev_agentprof_profile_steps',
      rows: [{model_responses: messages.size, ...Object.fromEntries(names.map((name) => [`${key(name)}_steps`, phases.get(name)!.size]))}],
    },
    ...work.size > 0 ? [{
      title: 'Summed GPU work by stage, with its share of the column',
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
      title: 'dev_agentprof_profile_steps, one row per step',
      rows: [...selected.values()].map((row) => ({
        ...choose(row, ['step_id', 'forward_id', 'stage', 'batch_size', 'query_tokens', 'kv_tokens', 'message_ids']),
        summed_gpu_ms: gpu.has(number(row.step_id)) ? gpu.get(number(row.step_id))! / 1e6 : null,
      })),
    }] : [],
  ];
}

// ---- PyTorch profiles ----

const ms = (value: bigint | undefined) => value === undefined ? undefined : Number(value) / 1e6;
const mean = (total: bigint, count: number) => count > 0 ? Number(total) / 1e6 / count : undefined;
const share = (part: bigint, total: bigint) => total > 0n ? 100 * Number(part) / Number(total) : undefined;
const list = (items: readonly unknown[] | null) => items && `[${items.map((item) => item ?? '?').join(', ')}]`;

interface Percentiles {
  readonly p50Duration?: bigint;
  readonly p90Duration?: bigint;
  readonly p99Duration?: bigint;
  readonly maxDuration?: bigint;
}

const percentiles = (row: Percentiles) =>
  ({p50_ms: ms(row.p50Duration), p90_ms: ms(row.p90Duration), p99_ms: ms(row.p99Duration), max_ms: ms(row.maxDuration)});

const kernelRows = (kernels: readonly KernelSummary[], total: bigint) => kernels.map((row) => ({
  kernel: row.name, gpu: row.ugpu, calls: row.count, total_ms: ms(row.total), share_pct: share(row.total, total),
  mean_ms: mean(row.total, row.count), ...percentiles(row), sample_id: row.sampleId,
}));

export type SpanSection = 'profile' | 'accelerators' | 'kernels' | 'functions' | 'operators' | 'tensors' | 'memory' | 'steps' |
  'ranks' | 'workload';

const SPAN_TABLES: Readonly<Record<SpanSection, (data: ProfilerSpanData) => TextTable[]>> = {
  profile: (data) => [{title: 'Profile', rows: [{
    span_id: data.span.id, name: data.span.name, workload: data.span.workloadType, duration_ms: ms(data.span.duration),
    process: data.context.processName, pid: list(data.context.pids ?? (data.context.pid === null ? null : [data.context.pid])),
    ranks: data.context.ranks.length > 0 ? list(data.context.ranks) : undefined, world_size: data.context.worldSize,
    backend: data.context.backend, steps: data.timing.intervals.length, mean_step_ms: ms(data.timing.mean),
    operator_calls: data.operatorCalls, input_calls: data.inputCalls, python_calls: data.pythonCalls, kernels: data.kernelCount,
    kernel_ms: ms(data.kernelTime), device_busy_ms: ms(data.deviceBusyTime), device_utilization_pct: data.deviceUtilizationPct,
  }]}, ...data.workloadMetrics ? SPAN_TABLES.workload(data) : []],
  accelerators: (data) => [
    ...data.acceleratorDevices.length > 0 ? [{title: 'Accelerators', rows: data.acceleratorDevices.map((device) => ({
      gpu: device.id, name: device.name, kernels: device.kernelCount, kernel_ms: ms(device.kernelTime), busy_ms: ms(device.busyTime),
      busy_pct: device.busyTime && share(device.busyTime, data.span.duration), idle_ms: ms(device.emptyTime),
      utilization_pct: device.utilizationPct, memory_utilization_pct: device.memoryUtilizationPct, streams: device.streamCount,
      transfers: device.memoryTransferCount, transfer_bytes: device.memoryTransferBytes, transfer_ms: ms(device.memoryTransferTime),
      hbm_bytes: device.hbmBytes, peak_memory_bytes: device.peakMemoryBytes,
    }))}] : [],
    ...data.acceleratorDevices.some((device) => device.cudaGraphs?.length) ? [{
      title: 'CUDA graphs', rows: data.acceleratorDevices.flatMap((device) => (device.cudaGraphs ?? []).map((graph) => ({
        graph_id: graph.graphId, gpu: graph.ugpu, replays: graph.replayCount, nodes: graph.nodeCount, streams: graph.streamCount,
        total_ms: ms(graph.totalDuration), mean_ms: ms(graph.meanReplayDuration), p50_ms: ms(graph.p50ReplayDuration),
        p99_ms: ms(graph.p99ReplayDuration), max_ms: ms(graph.maxReplayDuration), sample_launch_id: graph.sampleLaunchId,
      }))),
    }] : [],
    ...data.kernels.length > 0 ? SPAN_TABLES.kernels(data) : [],
  ],
  kernels: (data) => [{title: 'Kernels', rows: kernelRows(data.kernels, data.kernelTime)}],
  functions: (data) => [{title: 'Functions', rows: data.functions.map((row) => ({
    function: row.name, calls: row.count, total_ms: ms(row.total), mean_ms: mean(row.total, row.count),
    ...percentiles(row), operator_calls: row.operatorCalls,
    kernels: row.kernelCount, sample_id: row.sampleId,
  }))}],
  operators: (data) => [{title: 'Operators', rows: data.operators.map((row) => ({
    operator: row.name, calls: row.count, self_ms: ms(row.self), total_ms: ms(row.inclusive),
    mean_ms: mean(row.inclusive, row.count), ...percentiles(row), sample_id: row.sampleId,
  }))}],
  tensors: (data) => [{title: 'Operator inputs', rows: data.tensorInputs.map((row) => ({
    operator: row.operator, input: row.input, dtype: row.dtype, dims: list(row.dims), strides: list(row.strides), calls: row.count,
  }))}],
  memory: (data) => [
    {title: 'Tensor memory by device', rows: data.memory.map((row) => ({
      device_type: row.deviceType, device_id: row.deviceId, events: row.events, peak_allocated_bytes: row.peakAllocated,
      peak_reserved_bytes: row.peakReserved,
    }))},
    ...data.memoryPoints?.length ? [{
      title: 'Allocations and frees',
      rows: largest(data.memoryPoints, (row) => Math.abs(Number(row.deltaBytes))).map((row) => ({
        id: row.id, offset_ms: ms(row.ts - data.span.ts), device_type: row.deviceType, device_id: row.deviceId, delta_bytes: row.deltaBytes,
        allocated_bytes: row.allocatedBytes, reserved_bytes: row.reservedBytes, operator: row.operator,
      })),
      total: data.memoryPoints.length,
      picked: 'largest',
    }] : [],
  ],
  steps: ({timing}) => [
    {title: 'Step time', rows: [{
      markers: timing.markers.length, steps: timing.intervals.length, mean_ms: ms(timing.mean), min_ms: ms(timing.min),
      p50_ms: ms(timing.p50), p90_ms: ms(timing.p90), p99_ms: ms(timing.p99), max_ms: ms(timing.max),
    }]},
    ...timing.intervals.length > 0 ? [{
      title: 'Steps',
      rows: largest(timing.intervals, (row) => Number(row.duration)).map(({marker, duration}) =>
        ({id: marker.id, step: marker.stepNumber, name: marker.name, duration_ms: ms(duration)})),
      total: timing.intervals.length,
      picked: 'longest',
    }] : [],
  ],
  ranks: (data) => [{title: 'Ranks', rows: (data.ranksSummary ?? []).map((row) => ({
    rank: row.rank, pid: row.pid, gpu: row.deviceIndex, device: row.deviceName, steps: row.stepCount, step_ms: ms(row.stepTime),
    active_ms: ms(row.activeDuration), operator_calls: row.operatorCalls, kernels: row.kernelCount, kernel_ms: ms(row.kernelTime),
    compute_ms: ms(row.computeKernelTime), collective_ms: ms(row.collectiveKernelTime), busy_ms: ms(row.deviceBusyTime),
    span_id: row.spanId,
  }))}],
  workload: ({workloadMetrics}) => {
    if (workloadMetrics === undefined) return [];
    const {ts: _ts, duration: _duration, spanIndex: _index, trackName: _track, ...metrics} = workloadMetrics;
    return [{title: 'Workload metrics', rows: [Object.fromEntries(Object.entries(metrics)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => [name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]))]}];
  },
};

/** How the profile's time divides between functions and kernels. */
export function overlapTables({functionsOnly, kernelsOnly, overlap}: RecordingWaterfallData, span: bigint): TextTable[] {
  const gap = span - functionsOnly - kernelsOnly - overlap;
  return [{title: 'Time in functions and kernels', rows: [{
    functions_only_ms: ms(functionsOnly), kernels_only_ms: ms(kernelsOnly), overlap_ms: ms(overlap),
    unattributed_ms: ms(gap > 0n ? gap : 0n),
  }]}];
}

export function spanTables(section: SpanSection, data: ProfilerSpanData, suffix = ''): TextTable[] {
  return SPAN_TABLES[section](data).map((table) => ({...table, title: table.title + suffix}));
}

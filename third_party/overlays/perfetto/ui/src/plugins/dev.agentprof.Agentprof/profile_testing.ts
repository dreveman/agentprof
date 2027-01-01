// SPDX-License-Identifier: Apache-2.0
// Made-up rows for tests of the profile views: a Pi run with a subagent, and a
// Claude Code run to compare it with.
import type {QueryState} from './overview_loader';
import type {Row} from './profile_format';
import type {ProfileData} from './profile_views';

export const PROMPT = 'Fix the secret parser.';
const T0 = 1_000_000_000_000_000_000n;
const identities = (model: string) => JSON.stringify([{provider: 'example', model}]);

export const piSession: Row = {
  capture_id: 1n, root_capture_id: 1n, parent_capture_id: null, session: 'aaaaaaaa-1111-4111-8111-111111111111',
  capture: 'aaaaaaaa', recorded_id: 'aaaaaaaa11111111', prompt_id: 100n, prompt_text: PROMPT, is_subagent: 0n, role: 'Primary',
  harness: 'pi', provider: 'example', model: 'model-a', model_identities: identities('model-a'), effort: 'high',
  session_labels: '["nightly"]', input_tokens: 1200, prompt_tokens: 1200, prompt_samples: 2n,
  cache_read_tokens: 0, output_tokens: 300,
  cost_usd: 0.042, cost_input_usd: 0.008, cost_output_usd: 0.012, cost_cache_read_usd: 0.002,
  cost_cache_write_usd: 0.02, auxiliary_cost_usd: 0.005, cost_samples: 2n, cost_event_count: 3n,
  peak_context: 5000,
  context_window_tokens: 200000n, context_share: 0.025, tokens_per_s: 50, model_busy_ms: 6000,
  peak_model_responses: 1n, duration_ms: 10000, turns: 1n, responses: 2n, tools: 2n, incomplete: 1n, subagents: 1n,
};
export const subagentSession: Row = {
  ...piSession, capture_id: 2n, parent_capture_id: 1n, session: 'bbbbbbbb-2222-4222-8222-222222222222',
  prompt_id: null, prompt_text: null, is_subagent: 1n, role: 'Reviewer', model: 'model-b', model_identities: identities('model-b'),
  session_labels: null, cost_usd: 0.012, cost_input_usd: 0.003, cost_output_usd: 0.004, cost_cache_read_usd: 0.001,
  cost_cache_write_usd: 0.004, auxiliary_cost_usd: 0, cost_samples: 1n, cost_event_count: 1n,
  tokens_per_s: 25, duration_ms: 2000,
};
export const claudeSession: Row = {
  ...piSession, capture_id: 3n, root_capture_id: 3n, session: 'cccccccc-3333-4333-8333-333333333333', harness: 'claude-code',
  model: 'model-c', model_identities: identities('model-c'), cost_usd: 0.068, cost_input_usd: 0.015, cost_output_usd: 0.018,
  cost_cache_read_usd: 0.005, cost_cache_write_usd: 0.03, auxiliary_cost_usd: 0,
  tokens_per_s: 40, model_busy_ms: 9000, duration_ms: 12000,
  subagents: 0n, session_labels: null,
};

const tool = (id: bigint, name: string, extra: Row = {}): Row => ({
  id, tool: name, duration_ms: 120.5, incomplete: 0n, is_error: 0n, intent: null, arguments: '{"command":"cat secret.txt"}',
  args_truncated: 0n, output: 'secret output', output_truncated: 0n, kind: 'tool-execution', language: null, line_count: null, ...extra,
});
const observation = (event: bigint, offset: bigint, tokens: bigint, stage: string, linkedResponseId: bigint | null = null): Row => ({
  event_id: event, arg_set_id: event, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: T0 + offset, stage,
  basis: 'chars/4', coverage: 'complete', baseline: 0n, model: 'model-a', harness: 'pi', estimated_tokens: tokens,
  reported_tokens: null, window_tokens: 200000n, effective_window_tokens: 200000n, compact_threshold_tokens: 167000n,
  omitted_changes: 0n, categories: JSON.stringify({system: 1000, tools: 1500, messages: Number(tokens) - 2500}), sample_rank: 1n,
  linked_response_id: linkedResponseId,
});

const rows: Record<string, Row[]> = {
  summary: [{root_capture_id: 1n, sessions: 2n, subagents: 1n, single_model: 0n, turns: 1n, responses: 2n, scripts: 1n, tools: 2n,
    incomplete: 1n, unavailable_children: 1n, duration_ms: 10000, machines: 1n, clock_errors: 0n}],
  headline: [{output_tokens_per_s: 50, model_busy_ms: 6000, peak_model_responses: 1n, wall_window_ms: 10000}],
  runs: [piSession],
  sessions: [piSession, subagentSession],
  session_activity: [{capture_id: 1n, bin: 0n, busy_fraction: 0.5}, {capture_id: 1n, bin: 1n, busy_fraction: null}],
  capture_activity: [{capture_id: 1n, bin: 0n, busy_fraction: 0.5}, {capture_id: 2n, bin: 3n, busy_fraction: 1}],
  activity: [{root_capture_id: 1n, tools_only_ms: 300, models_only_ms: 5900, overlap_ms: 100, scripts_only_ms: 50,
    peak_tools: 2n, parallel_ms: 20, tool_active_ms: 400}],
  concurrency: [{root_capture_id: 1n, n: 0n, offset_ms: 0, tools: 1n}, {root_capture_id: 1n, n: 1n, offset_ms: 10, tools: 2n}],
  models: [{root_capture_id: 1n, provider: 'example', model: 'model-a', responses: 2n, first_content_ms: 150.5, latency_samples: 2n,
    duration_ms: 3000, input_tokens: 1200n, prompt_tokens: 1200n, output_tokens: 300n, cache_read_tokens: 0n,
    cache_write_tokens: 3000n, cost_usd: 0.037, cost_input_usd: 0.008, cost_output_usd: 0.012,
    cost_cache_read_usd: 0.002, cost_cache_write_usd: 0.015, cost_samples: 2n,
    input_samples: 2n, prompt_samples: 2n, output_samples: 2n}],
  tools: [
    {root_capture_id: 1n, tool: 'bash', calls: 1n, work_ms: 300, longest_ms: 300, errors: 1n, outcomes: 1n, incomplete: 0n},
    {root_capture_id: 1n, tool: 'read', calls: 1n, work_ms: 100, longest_ms: 100, errors: 0n, outcomes: 1n, incomplete: 1n},
  ],
  slow: [tool(201n, 'bash', {is_error: 1n}), tool(202n, 'read', {incomplete: 1n, duration_ms: 90, intent: 'Read the secret'})],
  scripts: [{id: 300n, capture_id: 1n, ts: T0, script: 'codemode', duration_ms: 70, is_error: 0n, incomplete: 0n, intent: null,
    arguments: '{"code":"secret()"}', args_truncated: 0n, kind: 'script', language: 'JavaScript', line_count: 3n, calls: 1n}],
  script_calls: [{...tool(301n, 'read'), script_id: 300n, ts: T0, depth: 1n}],
  health: [{metric: 'Dropped events', value: 0n}, {metric: 'Lane overflows', value: 2n}],
  context_latest: [observation(402n, 9_000_000_000n, 5000n, 'request-input', 502n)],
  context_snapshots: [observation(401n, 0n, 2600n, 'capture-start', null), observation(402n, 9_000_000_000n, 5000n, 'request-input', 502n)],
  context_changes: [{snapshot_id: 402n, arg_set_id: 402n, prefix: 'c[0]', capture_id: 1n, session: piSession.session!, ts: T0 + 9_000_000_000n,
    stage: 'request-input', basis: 'chars/4', baseline: 0n, estimated_tokens: 5000n, reported_tokens: null, previous_estimated_tokens: 2600n,
    item_id: 'result:1', category: 'results', change: 'added', tokens: 2400n, delta_tokens: 2400n, chars: 9600n, source_id: '1',
    source_kind: 'tool', event_id: 201n, tool: 'bash', label: 'Tool result'}],
  context_history: [{ts: T0, tokens: 0, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, window_tokens: 200000n},
    {ts: T0 + 9_000_000_000n, tokens: 5000, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, window_tokens: 200000n}],
  context_compactions: [],
  context_cache: [
    {event_id: 501n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: T0 + 1_000_000_000n,
      end_ts: T0 + 4_000_000_000n, provider: 'example', model: 'model-a', query_source: null, request_id: 'req-1',
      prompt_tokens: 3000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 0n, cache_write_tokens: 3000n,
      prev_prompt_tokens: null, reusable_tokens: null, raw_cache_gap: null, lost_tokens: null, new_tokens: 3000n,
      idle_gap_ms: null, prior_cache_seen: 0n, cache_loss_cause: null,
      cost_usd: 0.025, cost_input_usd: 0.005, cost_output_usd: 0.005, cost_cache_read_usd: 0, cost_cache_write_usd: 0.015},
    {event_id: 502n, capture_id: 1n, root_capture_id: 1n, session: piSession.session!, ts: T0 + 9_000_000_000n,
      end_ts: T0 + 10_000_000_000n, provider: 'example', model: 'model-a', query_source: null, request_id: 'req-2',
      prompt_tokens: 5000n, prompt_tokens_basis: 'recorded', cache_read_tokens: 2995n, cache_write_tokens: 2005n,
      prev_prompt_tokens: 3000n, reusable_tokens: 3000n, raw_cache_gap: 5n, lost_tokens: 0n, new_tokens: 2005n,
      idle_gap_ms: 5000, prior_cache_seen: 1n, cache_loss_cause: null,
      cost_usd: 0.012, cost_input_usd: 0.003, cost_output_usd: 0.007, cost_cache_read_usd: 0.002, cost_cache_write_usd: 0},
  ],
  turn_summary: [{root_capture_id: 1n, turns: 1n, root_turns: 1n, completed_turns: 1n, total_turn_ms: 10000,
    avg_turn_ms: 10000, longest_turn_ms: 10000, models_only_ms: 6000, tools_only_ms: 300, overlap_ms: 0,
    unattributed_ms: 3700, model_calls: 2n, tools: 1n, output_tokens: 300n, cost_usd: 0.037, cost_samples: 2n,
    avg_responses_per_turn: 2, avg_tools_per_turn: 1}],
  turn_unassigned: [{root_capture_id: 1n, events: 3n, responses: 1n, tools: 2n}],
  responses: [{id: 501n, session: piSession.session!, provider: 'example', model: 'model-a', first_content_ms: 150, duration_ms: 3000,
    input_tokens: 1200n, prompt_tokens: 1200n, cache_read_tokens: 0n, output_tokens: 300n, cost_usd: 0.025}],
  system_summary: [{root_capture_id: 1n, has_system_data: 1n, has_sched: 1n, has_thread_state: 1n, has_process_stats: 1n, has_sys_stats: 1n,
    has_perf_samples: 0n, unaligned_system_machine: 0n, harness_cpu_ms: 500, child_cpu_ms: 300, total_cpu_ms: 800,
    runnable_delay_ms: 80, uninterruptible_ms: 40, wait_ms: 120, io_wait_ms: 30, child_processes: 2n,
    peak_tree_rss_bytes: 450000000, host_cpu_busy_pct: 10.4, host_cpu_iowait_pct: 0.6, host_forks: 8,
    major_page_faults: 6, min_mem_available_pct: 65.9}],
  system_process_groups: [
    {root_capture_id: 1n, process_group_key: 'harness:pi', process_name: 'pi', relation: 'harness', instances: 1n,
      thread_count: 2n, running_ms: 500, runnable_ms: 60, uninterruptible_ms: 40, io_wait_ms: 30, peak_rss_bytes: 180000000, perf_samples: 0n},
    {root_capture_id: 1n, process_group_key: 'child:bash', process_name: 'bash', relation: 'child', instances: 1n,
      thread_count: 1n, running_ms: 300, runnable_ms: 20, uninterruptible_ms: 0, io_wait_ms: 0, peak_rss_bytes: 4000000, perf_samples: 0n},
  ],
  system_processes: [{capture_id: 1n, root_capture_id: 1n, upid: 1n, pid: 10n, process_name: 'pi', depth: 0n, relation: 'harness',
    thread_count: 2n, running_ms: 500, runnable_ms: 60, uninterruptible_ms: 40, peak_rss_bytes: 180000000, perf_samples: 0n},
  {capture_id: 1n, root_capture_id: 1n, upid: 2n, pid: 11n, process_name: 'bash', depth: 1n, relation: 'child', thread_count: 1n,
    running_ms: 300, runnable_ms: 20, uninterruptible_ms: 0, peak_rss_bytes: 4000000, perf_samples: 0n}],
  system_threads: [{process_name: 'pi', thread_name: 'main', is_main_thread: 1n, running_ms: 450, runnable_ms: 50, uninterruptible_ms: 40,
    io_wait_ms: 30, max_runnable_ms: 1.5, top_blocked_function: null}],
  system_tools: [{tool_id: 201n, tool: 'bash', duration_ms: 120.5, concurrent_tools: 0n, harness_running_ms: 14, child_running_ms: 100,
    runnable_ms: 6, uninterruptible_ms: 12, spawned_children: 2n, child_processes: 'bash,node'}],
  system_tool_summary: [{tool: 'bash', calls: 1n, concurrent_calls: 1n, cpu_ms: 114, harness_cpu_ms: 14, child_cpu_ms: 100,
    runnable_ms: 6, uninterruptible_ms: 12, spawned_children: 2n}],
  system_turns: [{prompt_id: 100n, harness_cpu_ms: 500, child_cpu_ms: 300, runnable_ms: 80, uninterruptible_ms: 40,
    peak_tree_rss_bytes: 450000000, spawned_children: 2n}],
  system_sessions: [{capture_id: 1n, has_system_data: 1n, has_thread_state: 1n, harness_cpu_ms: 500, child_cpu_ms: 300, runnable_delay_ms: 80,
    uninterruptible_ms: 40, peak_tree_rss_bytes: 450000000, child_processes: 2n}],
};

export const profileRows: Readonly<Record<string, readonly Row[]>> = rows;

export function profileData(changes: Record<string, Row[]> = {}): ProfileData {
  return Object.fromEntries(Object.entries({...rows, ...changes})
    .map(([key, value]) => [key, {rows: value} satisfies QueryState<Row>]));
}

export const turnRow: Row = {
  prompt_id: 100n, capture_id: 1n, root_capture_id: 1n, is_subagent: 0n, duration_ms: 10000,
  session: piSession.session!, start_ts: T0, capture_start_ts: T0 - 5_000_000n, incomplete: 0n,
  display_end_ts: T0 + 10_000_000_000n, turn_number: 1n, model_calls: 2n, tools: 1n, unmatched_requests: 0n, unknown_models: 0n,
  unknown_tools: 0n, model_identities: identities('model-a'), models_only_ns: 6_000_000_000n, tools_only_ns: 300_000_000n,
  overlap_ns: 0n, unattributed_ns: 3_700_000_000n, cost_usd: 0.037, cost_samples: 2n, prompt_text: PROMPT, total_turns: 1n,
};

export const turnEvents: Row[] = [
  {id: 501n, kind: 'assistant-message', name: null, start_ts: T0, observed_end_ts: T0 + 3_000_000_000n, measured_ns: 3_000_000_000n,
    first_content_ms: 150, output_tokens: 200n, cost_usd: 0.025, cost_input_usd: 0.005, cost_output_usd: 0.005,
    cost_cache_read_usd: 0, cost_cache_write_usd: 0.015, response_text: 'The secret reply.', response_truncated: 1n, depth: 0n, incomplete: 0n,
    is_error: 0n, child_session: null, child_prompt_id: null, has_inference: 1n, total_events: 2n},
  {id: 201n, kind: 'tool-execution', name: 'bash', start_ts: T0 + 3_000_000_000n, observed_end_ts: T0 + 3_300_000_000n,
    measured_ns: 300_000_000n, arguments: '{"command":"cat secret.txt"}', intent: null, args_truncated: 0n, depth: 0n, incomplete: 0n,
    is_error: 1n, child_session: null, child_prompt_id: null, cost_usd: null, has_inference: 1n, total_events: 2n},
];

/** Rows of `dev_agentprof_message_inference`, for the response above. */
export const inferenceMatch: Row = {
  message_id: 501n, recorded_steps: 1n, prefill_steps: 0n, decode_steps: 1n, prompt_tokens: 1200n, completion_tokens: 200n,
  exported_cached_tokens: null, kv_cached_tokens: 900n, kv_cache_source: 'response_usage', span_ids: '8',
};
export const messageSteps: Row[] = [{message_id: 501n, match_status: 'request_id', forward_id: 7n, step_id: 600n, stage: 'DECODE',
  batch_size: 1n, query_tokens: 1n, kv_tokens: 1201n, prior_kv_tokens: null, batch_reqs: 1n, batch_query_tokens: 1n,
  batch_kv_tokens: 1201n, prompt_tokens: 1200n, completion_tokens: 200n, exported_cached_tokens: null,
  kv_cached_tokens: 900n, kv_cache_source: 'response_usage', total: 1n}];
export const windowSteps: Row[] = [
  {step_id: 600n, forward_id: 7n, stage: 'DECODE', batch_size: 1n, ts: T0, message_ids: '501', linked_requests: 1n,
    query_tokens: 1n, kv_tokens: 1201n, prior_kv_tokens: null, batch_reqs: 1n, batch_query_tokens: 1n, batch_kv_tokens: 1201n,
    component: 'attention', first_ts: T0, summed_gpu_ns: 7_000_000n},
  {step_id: 600n, forward_id: 7n, stage: 'DECODE', batch_size: 1n, ts: T0, message_ids: '501', linked_requests: 1n,
    query_tokens: 1n, kv_tokens: 1201n, prior_kv_tokens: null, batch_reqs: 1n, batch_query_tokens: 1n, batch_kv_tokens: 1201n,
    component: 'dense_ffn', first_ts: T0 + 10_000_000n, summed_gpu_ns: 21_000_000n},
];
export const stageRows: Row[] = ['attention', 'dense_ffn'].map((stage, i) => ({
  step_id: 600n, stage, op: 'gemm_op', layer_id: 0n, gpu_ns: 7_000_000n * BigInt(i * 2 + 1), kernels: 1n, kernel_id: BigInt(700 + i),
  launch_id: BigInt(800 + i), kernel_name: `kernel_${stage}`, ts: T0 + BigInt(i) * 10_000_000n,
}));

// SPDX-License-Identifier: Apache-2.0
// Thin UI query wrappers around the `dev.agentprof.*` PerfettoSQL modules.
//
// Queries here pick columns, filter by ID, sort, and page. Joins, aggregates,
// and derived values belong in stdlib/dev/agentprof, where workflows and other
// tools can use them too. tools/ui-sql.test.ts enforces this.

export const TURN_PAGE_SIZE = 200;
export const TURN_EVENT_LIMIT = 500;
export const CONTEXT_SAMPLE_LIMIT = 2000;
export const CONTEXT_CHANGE_LIMIT = 500;
export const CONTEXT_COMPACTION_LIMIT = 500;

function validId(id: number): void {
  if (!Number.isSafeInteger(id) || id < 0) {
    throw new Error('Invalid turn query identifier');
  }
}

function validCaptureId(id: number): void {
  if (!Number.isSafeInteger(id)) {
    throw new Error('Invalid profile capture identifier');
  }
}

function profileCapturesSubquery(profileId: number): string {
  validCaptureId(profileId);
  return `SELECT capture_id FROM dev_agentprof_capture_hierarchy WHERE root_capture_id = ${profileId}`;
}

export function turnsPageSelect(offset = 0, profileId?: number): string {
  validId(offset);
  const where = profileId === undefined ? ''
    : `WHERE capture_id IN (${profileCapturesSubquery(profileId)})`;
  return `SELECT *, COUNT(*) OVER () AS total_turns
    FROM dev_agentprof_turns_with_prompts
    ${where}
    ORDER BY start_ts, prompt_id LIMIT ${TURN_PAGE_SIZE} OFFSET ${offset}`;
}

export function turnsPageQuery(offset = 0, profileId?: number): string {
  const modules = profileId === undefined
    ? 'INCLUDE PERFETTO MODULE dev.agentprof.turns;'
    : 'INCLUDE PERFETTO MODULE dev.agentprof.sessions;\nINCLUDE PERFETTO MODULE dev.agentprof.turns;';
  return `${modules}\n${turnsPageSelect(offset, profileId)}`;
}

export function turnEventsQuery(promptId: number): string {
  validId(promptId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.turns;
    SELECT * FROM dev_agentprof_turn_waterfall(${promptId}, ${TURN_EVENT_LIMIT})`;
}

// The has_inference flag of an event is only a cheap prefilter. Do not
// advertise a drill-down unless this particular message has a row here.
export function turnInferenceQuery(promptId: number): string {
  validId(promptId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference_links;
    SELECT * FROM dev_agentprof_message_inference
    WHERE message_id IN (
      SELECT id FROM dev_agentprof_turn_events WHERE prompt_id = ${promptId}
    )`;
}

export const LINKED_SPANS_QUERY = `
  INCLUDE PERFETTO MODULE dev.agentprof.inference_links;
  SELECT * FROM dev_agentprof_linked_spans ORDER BY root_capture_id, span_id`;

export const INFERENCE_PAGE_SIZE = 10;

export function inferenceStepsQuery(messageId: number, offset: number): string {
  validId(messageId);
  validId(offset);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference;
    SELECT *, COUNT(forward_id) OVER () AS total
    FROM dev_agentprof_message_steps
    WHERE message_id = ${messageId}
    ORDER BY forward_id LIMIT ${INFERENCE_PAGE_SIZE} OFFSET ${offset}`;
}

export function inferenceWindowQuery(profileId: number, spanId: number): string {
  validCaptureId(profileId);
  validId(spanId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
    SELECT step_id, forward_id, stage, batch_size, ts, message_ids, linked_requests,
      query_tokens, kv_tokens, prior_kv_tokens, batch_reqs, batch_query_tokens,
      batch_kv_tokens, component, first_ts, summed_gpu_ns
    FROM dev_agentprof_profile_steps
    WHERE root_capture_id = ${profileId} AND span_id = ${spanId}
    ORDER BY ts, step_id, first_ts`;
}

export function inferenceStagesQuery(stepId: number): string {
  validId(stepId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
    SELECT * FROM dev_agentprof_step_evidence WHERE step_id = ${stepId}`;
}

function kernelOperation(stepId: number, stage: string, op: string): string {
  validId(stepId);
  const text = (value: string) => `'${value.replaceAll("'", "''")}'`;
  return `step_id = ${stepId} AND stage = ${text(stage)} AND op = ${text(op)}`;
}

/** What each worker of a kernel did in one operation of a step. */
export function kernelWorkersQuery(stepId: number, stage: string, op: string): string {
  return `INCLUDE PERFETTO MODULE dev.agentprof.kernel_workers;
    SELECT worker, work_ns, uneven_wait_ns, handoff_wait_ns, longest_slice_id
    FROM dev_agentprof_kernel_operation_workers WHERE ${kernelOperation(stepId, stage, op)}
    ORDER BY worker_index, worker`;
}

/** How evenly that operation was divided, and why the workers waited after it. */
export function kernelWaitsQuery(stepId: number, stage: string, op: string): string {
  return `INCLUDE PERFETTO MODULE dev.agentprof.kernel_workers;
    SELECT * FROM dev_agentprof_kernel_operation_waits WHERE ${kernelOperation(stepId, stage, op)}`;
}

export const DETECT_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.captures;
  SELECT count FROM dev_agentprof_detected`;

export const WORKSPACE_TRACKS_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.sessions;
  SELECT * FROM dev_agentprof_workspace_tracks`;

export const WORKSPACE_COUNTERS_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.captures;
  SELECT * FROM dev_agentprof_sampled_counter_tracks ORDER BY id`;

export const TRACE_SLICE_DATASET_SQL = (trackId: number, utid: number | null) =>
  `SELECT id, ts, dur, name FROM dev_agentprof_slices WHERE ${
    utid === null ? `track_id = ${trackId}` : `utid = ${utid}`
  }`;

export const TRACE_RESPONSE_DATASET_SQL = (trackId: number) =>
  `SELECT id, ts, dur, name, depth FROM dev_agentprof_response_phases
    WHERE track_id = ${trackId} ORDER BY ts, depth`;

interface Section {
  /** Modules to include, besides dev.agentprof.sessions for one profile. */
  modules: ReadonlyArray<string>;
  /** Rows for the whole trace, or for one profile. */
  select: (profileId?: number) => string;
}

function inProfile(profileId?: number): string {
  return profileId === undefined ? ''
    : `WHERE capture_id IN (${profileCapturesSubquery(profileId)})`;
}

function ofRoot(profileId?: number): string {
  return profileId === undefined ? '' : `WHERE root_capture_id = ${profileId}`;
}

/** Selects from the trace-wide view, or from its per-profile counterpart. */
function totals(traceView: string, profileView: string, orderBy = '') {
  return (profileId?: number) => profileId === undefined
    ? `SELECT * FROM ${traceView}`
    : `SELECT * FROM ${profileView} ${ofRoot(profileId)} ${orderBy}`.trimEnd();
}

const SECTIONS = {
  turns: {
    modules: ['turns'],
    select: id => turnsPageSelect(0, id),
  },
  turn_summary: {
    modules: ['turns'],
    select: id => `SELECT * FROM dev_agentprof_profile_turn_summary ${ofRoot(id)}`.trimEnd(),
  },
  turn_unassigned: {
    modules: ['turns'],
    select: totals('dev_agentprof_turn_unassigned_totals', 'dev_agentprof_profile_unassigned_totals'),
  },
  context_compactions: {
    modules: ['context'],
    select: id => `SELECT event_id, capture_id, ts, dur, before_tokens, after_tokens, cost_usd FROM (
      SELECT * FROM dev_agentprof_compactions
      WHERE dur >= 0 AND NOT incomplete
        ${id === undefined ? '' : `AND capture_id IN (${profileCapturesSubquery(id)})`}
      ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_COMPACTION_LIMIT}
    ) ORDER BY ts, event_id`,
  },
  context_latest: {
    modules: ['context'],
    select: id => `SELECT * FROM dev_agentprof_context_latest ${ofRoot(id)}`,
  },
  context_snapshots: {
    modules: ['context'],
    select: id => `SELECT * FROM (
      SELECT * FROM dev_agentprof_context_observations ${ofRoot(id)}
      ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
    ) ORDER BY ts, event_id`,
  },
  context_changes: {
    modules: ['context'],
    select: id => `SELECT * FROM dev_agentprof_context_change_details ${inProfile(id)}
      ORDER BY ABS(delta_tokens) DESC, ts LIMIT ${CONTEXT_CHANGE_LIMIT}`,
  },
  context_history: {
    modules: ['context'],
    select: id => `SELECT * FROM (
      SELECT * FROM dev_agentprof_context_history ${ofRoot(id)}
      ORDER BY ts DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
    ) ORDER BY ts`,
  },
  context_cache: {
    modules: ['context'],
    select: id => `SELECT * FROM (
      SELECT * FROM dev_agentprof_context_cache ${ofRoot(id)}
      ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
    ) ORDER BY ts, event_id`,
  },
  runs: {
    modules: ['sessions'],
    select: id => `SELECT * FROM dev_agentprof_root_sessions
      ${id === undefined ? '' : `WHERE capture_id = ${id}`}`,
  },
  session_activity: {
    modules: ['activity'],
    select: id => `SELECT * FROM dev_agentprof_session_activity_bins
      ${id === undefined ? '' : `WHERE capture_id = ${id}`}`,
  },
  capture_activity: {
    modules: ['activity'],
    select: id => `SELECT * FROM dev_agentprof_capture_activity_bins ${inProfile(id)}`,
  },
  summary: {
    modules: ['activity'],
    select: totals('dev_agentprof_recording_summary', 'dev_agentprof_profile_summary'),
  },
  headline: {
    modules: ['activity'],
    select: id => id === undefined ? 'SELECT * FROM dev_agentprof_recording_headline'
      : `SELECT tokens_per_s AS output_tokens_per_s, model_busy_ms,
        peak_model_responses, duration_ms AS wall_window_ms
        FROM dev_agentprof_root_sessions WHERE capture_id = ${id}`,
  },
  activity: {
    modules: ['activity'],
    select: totals('dev_agentprof_activity_summary', 'dev_agentprof_profile_activity_summary'),
  },
  concurrency: {
    modules: ['activity'],
    select: totals('dev_agentprof_tool_concurrency_bins',
      'dev_agentprof_profile_tool_concurrency_bins', 'ORDER BY n'),
  },
  models: {
    modules: ['models'],
    select: totals('dev_agentprof_models', 'dev_agentprof_profile_models', 'ORDER BY responses DESC'),
  },
  responses: {
    modules: ['models'],
    select: id => `SELECT id, session, provider, model, first_content_ms, duration_ms,
      prompt_tokens, cache_read_tokens, input_tokens, output_tokens, cost_usd
      FROM dev_agentprof_responses ${inProfile(id)} ORDER BY ts LIMIT 200`,
  },
  tools: {
    modules: ['tools'],
    select: totals('dev_agentprof_tools_overview', 'dev_agentprof_profile_tools', 'ORDER BY work_ms DESC, tool'),
  },
  slow: {
    modules: ['tools'],
    select: id => `SELECT id, tool, duration_ms, incomplete, is_error, intent, arguments,
      args_truncated, output, output_truncated, kind, language, line_count
      FROM dev_agentprof_tool_executions ${inProfile(id)}
      ORDER BY incomplete DESC, dur DESC LIMIT 500`,
  },
  scripts: {
    modules: ['tools'],
    select: id => `SELECT * FROM dev_agentprof_scripts ${inProfile(id)} LIMIT 200`,
  },
  script_calls: {
    modules: ['tools'],
    select: id => `SELECT * FROM dev_agentprof_script_calls
      WHERE script_id IN (SELECT id FROM dev_agentprof_scripts ${inProfile(id)} LIMIT 200)
      ORDER BY script_id, ts, id`,
  },
  sessions: {
    modules: ['sessions'],
    select: id => `SELECT * FROM dev_agentprof_session_details ${ofRoot(id)}`,
  },
  health: {
    modules: ['captures'],
    select: totals('dev_agentprof_recording_health', 'dev_agentprof_profile_health'),
  },
  system_summary: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_system_profile_summary ${ofRoot(id)}`,
  },
  system_process_groups: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_system_process_groups ${ofRoot(id)}
      ORDER BY COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC, peak_rss_bytes DESC, process_name ASC LIMIT 200`,
  },
  system_processes: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_system_process_summary ${ofRoot(id)}
      ORDER BY COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC, peak_rss_bytes DESC, depth ASC, pid ASC LIMIT 200`,
  },
  system_threads: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_system_thread_summary ${ofRoot(id)}
      ORDER BY running_ms + runnable_ms + uninterruptible_ms DESC, utid ASC LIMIT 200`,
  },
  system_tools: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_tool_system_activity ${ofRoot(id)}
      ORDER BY duration_ms DESC, tool_id ASC LIMIT 200`,
  },
  system_tool_summary: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_tool_system_summary ${ofRoot(id)}`,
  },
  system_sessions: {
    modules: ['system'],
    select: id => `SELECT * FROM dev_agentprof_session_system_summary ${ofRoot(id)}`,
  },
  system_turns: {
    modules: ['turn_system'],
    select: id => `SELECT * FROM dev_agentprof_turn_system_activity(${id ?? 'NULL'}, ${TURN_PAGE_SIZE})`,
  },
} satisfies Record<string, Section>;

type SectionKey = keyof typeof SECTIONS;

function sectionRecord(value: (section: Section) => string): Record<SectionKey, string> {
  return Object.fromEntries(Object.entries(SECTIONS).map(([key, section]) =>
    [key, value(section)])) as Record<SectionKey, string>;
}

function sectionQuery({modules, select}: Section, profileId?: number): string {
  const includes = new Set(profileId === undefined ? modules : ['sessions', ...modules]);
  return [...includes].map(name => `INCLUDE PERFETTO MODULE dev.agentprof.${name};\n`).join('') +
    select(profileId);
}

/** Trace-wide selects without their includes, for use inside other queries. */
export const OVERVIEW_SELECTS = sectionRecord(({select}) => select());

export const OVERVIEW_QUERIES = sectionRecord(section => sectionQuery(section));

export const PROFILES_QUERY = OVERVIEW_QUERIES.runs;

export function overviewQueryFor(section: SectionKey, profileId?: number): string {
  if (profileId !== undefined) validCaptureId(profileId);
  return sectionQuery(SECTIONS[section], profileId);
}

export const COMMAND_QUERIES = {
  'Operation summary': `INCLUDE PERFETTO MODULE dev.agentprof.captures;
SELECT session, kind, events, incomplete,
  ROUND(completed_work_ms, 3) AS completed_work_ms,
  ROUND(longest_completed_ms, 3) AS longest_completed_ms
FROM dev_agentprof_operation_summary ORDER BY session, kind`,
  'Slow tools': `INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT id, ts, session, tool, ROUND(duration_ms, 3) AS duration_ms,
  incomplete, is_error, call_id AS tool_call_id
FROM dev_agentprof_tool_executions ORDER BY dur DESC`,
  'Responses': `INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT id, ts, session, provider, model, first_content_ms,
  duration_ms AS message_duration_ms,
  prompt_tokens, prompt_tokens_basis, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, cost_usd, stop_reason
FROM dev_agentprof_responses ORDER BY ts`,
  'Child launches': `INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT id, ts, session, name, launch_duration_ms, incomplete,
  child_session, child_role, parent_session, correlation
FROM dev_agentprof_child_launches`,
  'Capture health': `INCLUDE PERFETTO MODULE dev.agentprof.captures;
SELECT track_id, metric AS name, value AS maximum_recorded_value
FROM dev_agentprof_capture_health`,
} as const;

// SPDX-License-Identifier: Apache-2.0
// Thin UI query wrappers around the `dev.agentprof.*` PerfettoSQL modules.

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

function profileActivityCte(profileId: number, recursive = false): string {
  const inProfile = profileCapturesSubquery(profileId);
  return `${recursive ? 'WITH RECURSIVE' : 'WITH'}
  scoped_captures AS (${inProfile}),
  intervals AS (
    SELECT ts, ts + dur AS end_ts, 1 AS tools, 0 AS models, 0 AS scripts
    FROM dev_agentprof_slices
    WHERE kind = 'tool-execution' AND NOT incomplete AND dur > 0
      AND capture_id IN (SELECT capture_id FROM scoped_captures)
    UNION ALL
    SELECT message_start_ts, message_start_ts + message_ns, 0, 1, 0
    FROM dev_agentprof_messages
    WHERE message_ns > 0 AND NOT incomplete
      AND capture_id IN (SELECT capture_id FROM scoped_captures)
    UNION ALL
    SELECT ts, ts + dur, 0, 0, 1
    FROM dev_agentprof_slices
    WHERE kind IN ('script', 'model-call') AND NOT incomplete AND dur > 0
      AND capture_id IN (SELECT capture_id FROM scoped_captures)
  ),
  boundaries AS (
    SELECT ts, tools, models, scripts FROM intervals
    UNION ALL
    SELECT end_ts, -tools, -models, -scripts FROM intervals
  ),
  deltas AS (
    SELECT ts, SUM(tools) AS tools, SUM(models) AS models, SUM(scripts) AS scripts
    FROM boundaries GROUP BY ts
  ),
  profile_activity AS (
    SELECT ts,
      LEAD(ts) OVER (ORDER BY ts) - ts AS dur,
      SUM(tools) OVER (ORDER BY ts) AS tools,
      SUM(models) OVER (ORDER BY ts) AS models,
      SUM(scripts) OVER (ORDER BY ts) AS scripts
    FROM deltas
  )`;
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
    SELECT *, EXISTS(SELECT 1 FROM metadata WHERE name = 'trace_attribute.sglang_requests') AS has_inference
    FROM dev_agentprof_turn_waterfall(${promptId}, ${TURN_EVENT_LIMIT})`;
}

// A trace-level metadata flag is only a cheap prefilter. Do not advertise a
// drill-down unless this particular message has an unambiguous server match.
export function turnInferenceQuery(promptId: number): string {
  validId(promptId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference;
    INCLUDE PERFETTO MODULE org.pytorch.spans;
    SELECT c.message_id, count(DISTINCT s.forward_id) AS recorded_steps,
      count(DISTINCT CASE WHEN s.stage = 'EXTEND' THEN s.forward_id END) AS prefill_steps,
      count(DISTINCT CASE WHEN s.stage = 'DECODE' THEN s.forward_id END) AS decode_steps,
      r.prompt_tokens, r.completion_tokens, group_concat(DISTINCT cpu.span_id) AS span_ids
    FROM dev_agentprof_turn_events e
    JOIN dev_agentprof_inference_calls c ON c.message_id = e.id
    LEFT JOIN dev_agentprof_inference_requests r USING (file_id, rid)
    LEFT JOIN dev_agentprof_inference_steps s USING (file_id, rid)
    LEFT JOIN _org_pytorch_cpu_slices cpu ON cpu.id = s.step_id
    WHERE e.prompt_id = ${promptId} AND c.rid IS NOT NULL
    GROUP BY c.message_id, r.prompt_tokens, r.completion_tokens`;
}

// A PyTorch span belongs to an agent profile only through an identified
// request and a unique step slice. Co-resident traces and time overlap alone
// are not evidence. Roll child captures up to their selected root profile.
export const LINKED_SPANS_QUERY = `
  INCLUDE PERFETTO MODULE dev.agentprof.sessions;
  INCLUDE PERFETTO MODULE dev.agentprof.inference;
  INCLUDE PERFETTO MODULE org.pytorch.spans;
  WITH matches AS (
    SELECT h.root_capture_id, cpu.span_id, c.message_id, c.model, s.step_id
    FROM dev_agentprof_inference_calls c
    JOIN dev_agentprof_capture_hierarchy h USING (capture_id)
    JOIN dev_agentprof_inference_steps s USING (file_id, rid)
    JOIN _org_pytorch_cpu_slices cpu ON cpu.id = s.step_id
  ), linked AS (
    SELECT root_capture_id, span_id, group_concat(DISTINCT model) AS models
    FROM matches GROUP BY root_capture_id, span_id
  ), totals AS (
    SELECT root_capture_id, count(DISTINCT message_id) AS matched_responses,
      count(DISTINCT step_id) AS recorded_steps
    FROM matches GROUP BY root_capture_id
  )
  SELECT l.root_capture_id, l.span_id, l.models, totals.matched_responses,
    totals.recorded_steps, stats.device_work AS accelerator
  FROM linked l JOIN totals USING (root_capture_id)
  JOIN org_pytorch_span_stats stats USING (span_id)
  ORDER BY l.root_capture_id, l.span_id`;

export const INFERENCE_PAGE_SIZE = 10;

export function inferenceStepsQuery(messageId: number, offset: number): string {
  validId(messageId);
  validId(offset);
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference;
    SELECT c.match_status, r.prompt_tokens, r.completion_tokens,
      s.forward_id, s.stage, s.batch_size, s.query_tokens, s.kv_tokens, s.step_id,
      count(s.forward_id) OVER () AS total
    FROM dev_agentprof_inference_calls c
    LEFT JOIN dev_agentprof_inference_requests r USING (file_id, rid)
    LEFT JOIN dev_agentprof_inference_steps s USING (file_id, rid)
    WHERE c.message_id = ${messageId}
    ORDER BY s.forward_id LIMIT ${INFERENCE_PAGE_SIZE} OFFSET ${offset}`;
}

// Collapse memberships before joining stage totals: a step shared by multiple
// requests must not contribute its kernel durations more than once.
export function inferenceWindowQuery(profileId: number, spanId: number): string {
  validCaptureId(profileId);
  validId(spanId);
  return `INCLUDE PERFETTO MODULE dev.agentprof.sessions;
    INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
    INCLUDE PERFETTO MODULE org.pytorch.spans;
    WITH linked AS (
      SELECT s.step_id, s.forward_id, s.stage, s.batch_size, cpu.ts,
        group_concat(DISTINCT c.message_id) AS message_ids,
        CASE WHEN count(DISTINCT s.rid) = 1 THEN max(s.query_tokens) END AS query_tokens,
        CASE WHEN count(DISTINCT s.rid) = 1 THEN max(s.kv_tokens) END AS kv_tokens
      FROM dev_agentprof_inference_calls c
      JOIN dev_agentprof_capture_hierarchy h USING (capture_id)
      JOIN dev_agentprof_inference_steps s USING (file_id, rid)
      JOIN _org_pytorch_cpu_slices cpu ON cpu.id = s.step_id
      WHERE h.root_capture_id = ${profileId} AND cpu.span_id = ${spanId}
      GROUP BY s.step_id, s.forward_id, s.stage, s.batch_size, cpu.ts
    )
    SELECT l.*, b.stage AS component, b.summed_gpu_ns
    FROM linked l LEFT JOIN dev_agentprof_step_stages b USING (step_id)
    ORDER BY l.ts, l.step_id, b.summed_gpu_ns DESC`;
}

export function inferenceStagesQuery(stepId: number): string {
  validId(stepId);
  // Both sources have their own grain. Never join CPU intervals to individual
  // kernels, or multiply the graph definition by the number of replays.
  return `INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
    SELECT NULL AS graph_key, coalesce(stage, 'Unattributed') AS stage, op, layer_id,
      sum(cpu_self_ns) AS cpu_ns, NULL AS gpu_ns, 0 AS kernels, NULL AS kernel_id, NULL AS launch_id,
      NULL AS kernel_name, NULL AS ts, name = 'sglang.graph_replay' AS replay,
      CASE WHEN name = 'sglang.graph_replay' THEN 'unresolved_graph_node'
        WHEN stage IS NULL THEN 'missing_stage_label' END AS gap,
      NULL AS segment, NULL AS idx, NULL AS gpu_idx
    FROM dev_agentprof_stage_scopes WHERE step_id = ${stepId}
    GROUP BY stage, op, layer_id, replay, gap
    UNION ALL
    SELECT NULL, coalesce(k.stage, 'Unattributed'), k.op, k.layer_id, NULL,
      CASE WHEN k.dur >= 0 THEN k.dur END, 1, k.kernel_id, k.launch_id, i.kernel_name, k.ts,
      coalesce(a.name = 'sglang.graph_replay', 0),
      CASE WHEN k.stage IS NULL THEN k.attribution_gap END, NULL, NULL, NULL
    FROM dev_agentprof_stage_kernels k
    JOIN dev_agentprof_inference_kernels i USING (step_id, kernel_id)
    LEFT JOIN dev_agentprof_stage_scopes a ON a.id = k.scope_id
    WHERE k.step_id = ${stepId}
    UNION ALL
    SELECT NULL, 'Unattributed', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, 0,
      NULL, NULL, NULL, NULL
    WHERE NOT EXISTS (SELECT 1 FROM dev_agentprof_stage_work
      WHERE step_id = ${stepId} AND stage IS NULL AND (kernels > 0 OR cpu_self_ns IS NOT NULL))
    UNION ALL
    SELECT n.graph_key, coalesce(n.stage, 'Unattributed'), n.op, n.layer_id,
      NULL, NULL, 1, NULL, NULL, NULL, NULL, 0, NULL, n.segment, n.idx, n.gpu_idx
    FROM dev_agentprof_graph_nodes n
    WHERE n.node_type = 'kernel' AND EXISTS (
      SELECT 1 FROM dev_agentprof_stage_replays r
      JOIN dev_agentprof_stage_steps s USING (step_id)
      WHERE r.step_id = ${stepId} AND r.file_id = n.file_id
        AND r.graph_key = n.graph_key AND (s.graph_key IS NULL OR s.graph_key = r.graph_key)
    )`;
}

export const DETECT_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.captures;
  SELECT count FROM dev_agentprof_detected`;

export const WORKSPACE_TRACKS_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.sessions;
  SELECT t.*,
    EXISTS (SELECT 1 FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.kind = 'prompt') AS has_prompts,
    NOT EXISTS (SELECT 1 FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.kind != 'capture' AND s.name != 'run-configuration') AS capture_only,
    (EXISTS (SELECT 1 FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.kind = 'turn')
      AND NOT EXISTS (SELECT 1 FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.kind NOT IN ('turn', 'compaction-step'))) AS steps_only,
    (EXISTS (SELECT 1 FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.kind = 'turn')
      AND NOT EXISTS (
        SELECT 1 FROM dev_agentprof_slices s
        WHERE s.track_id = t.track_id
          AND NOT EXISTS (
            SELECT 1 FROM dev_agentprof_slices r
            WHERE r.capture_id = s.capture_id AND r.kind = 'assistant-message'
              AND r.ts = s.ts AND r.dur = s.dur
          )
      )) AS mirrors_responses,
    EXISTS (
      SELECT 1 FROM dev_agentprof_slices d
      WHERE d.track_id = t.track_id AND d.kind = 'tool-dispatch'
        AND (d.dur - COALESCE((
          SELECT MAX(ex.dur) FROM dev_agentprof_slices ex
          WHERE ex.capture_id = d.capture_id AND ex.kind = 'tool-execution'
            AND EXTRACT_ARG(ex.arg_set_id, 'debug.call_id') = EXTRACT_ARG(d.arg_set_id, 'debug.call_id')
        ), 0)) > 50000000
    ) AS dispatch_has_overhead,
    EXISTS (
      SELECT 1 FROM dev_agentprof_slices inp
      JOIN flow f ON f.slice_in = inp.id
      WHERE inp.track_id = t.track_id AND inp.name = 'prompt-input'
    ) AS inputs_has_delegation,
    (SELECT COUNT(*) FROM dev_agentprof_slices s WHERE s.track_id = t.track_id AND s.name = 'run-configuration') AS config_slice_count
  FROM dev_agentprof_tracks t`;

export const WORKSPACE_COUNTERS_QUERY = `INCLUDE PERFETTO MODULE dev.agentprof.captures;
  SELECT t.id, t.display_name AS name,
    CASE WHEN t.name IN ('llm.tokens.input', 'llm.tokens.output') THEN 'Token usage'
      ELSE t.group_name END AS group_name, t.capture_id
  FROM dev_agentprof_counter_tracks t
  WHERE EXISTS (SELECT 1 FROM counter c WHERE c.track_id = t.id)
  ORDER BY t.id`;

export const TRACE_SLICE_DATASET_SQL = (trackId: number, utid: number | null) =>
  `SELECT id, ts, dur, name FROM dev_agentprof_slices WHERE ${
    utid === null ? `track_id = ${trackId}` : `utid = ${utid}`
  }`;

export const TRACE_RESPONSE_DATASET_SQL = (trackId: number) =>
  `SELECT id, ts, dur, name, depth FROM (
     SELECT id, ts, dur, name, 0 AS depth FROM dev_agentprof_slices WHERE track_id = ${trackId}
     UNION ALL
     SELECT 1000000000 + s.id AS id, s.ts, CAST(m.first_ns AS INTEGER) AS dur, 'TTFT' AS name, 1 AS depth
     FROM dev_agentprof_slices s
     JOIN dev_agentprof_messages m ON m.id = s.id
     WHERE s.track_id = ${trackId} AND m.first_ns IS NOT NULL AND m.first_ns > 0 AND s.dur > m.first_ns
     UNION ALL
     SELECT 2000000000 + s.id AS id, s.ts + CAST(m.first_ns AS INTEGER) AS ts,
       s.dur - CAST(m.first_ns AS INTEGER) AS dur, 'Streaming' AS name, 1 AS depth
     FROM dev_agentprof_slices s
     JOIN dev_agentprof_messages m ON m.id = s.id
     WHERE s.track_id = ${trackId} AND m.first_ns IS NOT NULL AND m.first_ns > 0 AND s.dur > m.first_ns
   ) ORDER BY ts, depth`;

// Pure SELECT projections over `dev.agentprof.*` views/tables (reusable inside
// subqueries in trace verification scripts once the modules are included).
function turnSystemSelect(profileId?: number): string {
  const where = profileId === undefined ? ''
    : `WHERE h.root_capture_id = ${profileId}`;
  return `WITH
  scoped_turns AS (
    SELECT t.prompt_id, t.capture_id, h.root_capture_id, t.start_ts, t.display_end_ts AS end_ts
    FROM dev_agentprof_turns t
    JOIN dev_agentprof_capture_hierarchy h ON h.capture_id = t.capture_id
    ${where}
    ORDER BY t.start_ts, t.prompt_id LIMIT ${TURN_PAGE_SIZE}
  ),
  turn_states AS (
    SELECT
      st.prompt_id,
      SUM(CASE WHEN pt.depth = 0 AND ts.state = 'Running'
        THEN MIN(ts.ts + ts.dur, st.end_ts) - MAX(ts.ts, st.start_ts) ELSE 0 END) / 1e6 AS harness_cpu_ms,
      SUM(CASE WHEN pt.depth >= 1 AND ts.state = 'Running'
        THEN MIN(ts.ts + ts.dur, st.end_ts) - MAX(ts.ts, st.start_ts) ELSE 0 END) / 1e6 AS child_cpu_ms,
      SUM(CASE WHEN ts.state IN ('R', 'R+')
        THEN MIN(ts.ts + ts.dur, st.end_ts) - MAX(ts.ts, st.start_ts) ELSE 0 END) / 1e6 AS runnable_ms,
      SUM(CASE WHEN ts.state = 'D'
        THEN MIN(ts.ts + ts.dur, st.end_ts) - MAX(ts.ts, st.start_ts) ELSE 0 END) / 1e6 AS uninterruptible_ms
    FROM scoped_turns st
    JOIN dev_agentprof_capture_process_tree pt ON pt.capture_id = st.capture_id
    JOIN thread th ON th.upid = pt.upid
    JOIN thread_state ts ON ts.utid = th.utid
    WHERE ts.dur > 0 AND ts.ts < st.end_ts AND ts.ts + ts.dur > st.start_ts
    GROUP BY st.prompt_id
  ),
  turn_rss AS (
    SELECT prompt_id, SUM(proc_peak_rss) AS peak_tree_rss_bytes
    FROM (
      SELECT st.prompt_id, pt.upid,
        MAX(CASE WHEN cnt.value > 0 THEN cnt.value END) AS proc_peak_rss
      FROM scoped_turns st
      JOIN dev_agentprof_capture_process_tree pt ON pt.capture_id = st.capture_id
      JOIN process_counter_track pct ON pct.upid = pt.upid AND pct.type = 'process_memory' AND pct.name = 'mem.rss'
      JOIN counter cnt ON cnt.track_id = pct.id
      WHERE cnt.ts >= st.start_ts AND cnt.ts <= st.end_ts
      GROUP BY st.prompt_id, pt.upid
    )
    GROUP BY prompt_id
  ),
  turn_children AS (
    SELECT st.prompt_id, COUNT(DISTINCT pt.upid) AS spawned_children
    FROM scoped_turns st
    JOIN dev_agentprof_capture_process_tree pt ON pt.capture_id = st.capture_id
    WHERE pt.depth >= 1 AND pt.start_ts IS NOT NULL AND pt.start_ts >= st.start_ts AND pt.start_ts <= st.end_ts
    GROUP BY st.prompt_id
  )
SELECT
  st.prompt_id, st.capture_id, st.root_capture_id,
  ts.harness_cpu_ms, ts.child_cpu_ms, ts.runnable_ms, ts.uninterruptible_ms,
  tr.peak_tree_rss_bytes, COALESCE(tc.spawned_children, 0) AS spawned_children
FROM scoped_turns st
LEFT JOIN turn_states ts ON ts.prompt_id = st.prompt_id
LEFT JOIN turn_rss tr ON tr.prompt_id = st.prompt_id
LEFT JOIN turn_children tc ON tc.prompt_id = st.prompt_id`;
}

export const OVERVIEW_SELECTS = {
  turns: turnsPageSelect(),
  turn_unassigned: `SELECT * FROM dev_agentprof_turn_unassigned_totals`,
  context_compactions: `SELECT event_id, capture_id, ts, dur, before_tokens, after_tokens FROM (
    SELECT * FROM dev_agentprof_compactions WHERE dur >= 0 AND NOT incomplete
    ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_COMPACTION_LIMIT}
  ) ORDER BY ts, event_id`,
  context_latest: `SELECT * FROM dev_agentprof_context_latest`,
  context_snapshots: `SELECT * FROM (
    SELECT * FROM dev_agentprof_context_observations
    ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
  ) ORDER BY ts, event_id`,
  context_changes: `SELECT * FROM dev_agentprof_context_change_details
    ORDER BY ABS(delta_tokens) DESC, ts LIMIT ${CONTEXT_CHANGE_LIMIT}`,
  context_history: `SELECT * FROM (
    SELECT * FROM dev_agentprof_context_history
    ORDER BY ts DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
  ) ORDER BY ts`,
  runs: `SELECT * FROM dev_agentprof_root_sessions`,
  session_activity: `SELECT * FROM dev_agentprof_session_activity_bins`,
  capture_activity: `SELECT * FROM dev_agentprof_capture_activity_bins`,
  summary: `SELECT * FROM dev_agentprof_recording_summary`,
  headline: `SELECT * FROM dev_agentprof_recording_headline`,
  activity: `SELECT * FROM dev_agentprof_activity_summary`,
  concurrency: `SELECT * FROM dev_agentprof_tool_concurrency_bins`,
  models: `SELECT * FROM dev_agentprof_models`,
  responses: `SELECT id, session, provider, model, first_ns / 1e6 AS first_content_ms,
    message_ns / 1e6 AS duration_ms, input_tokens, output_tokens
    FROM dev_agentprof_messages ORDER BY ts LIMIT 200`,
  tools: `SELECT * FROM dev_agentprof_tools_overview`,
  slow: `SELECT id, name AS tool, CASE WHEN dur >= 0 THEN dur / 1e6 END AS duration_ms,
    incomplete, is_error, intent, arguments, args_truncated, output, output_truncated, kind, language, line_count
    FROM dev_agentprof_tool_call_details WHERE kind = 'tool-execution'
    ORDER BY incomplete DESC, dur DESC LIMIT 500`,
  scripts: `SELECT * FROM dev_agentprof_scripts LIMIT 200`,
  script_calls: `SELECT * FROM dev_agentprof_script_calls
    WHERE script_id IN (SELECT id FROM dev_agentprof_scripts LIMIT 200)
    ORDER BY script_id, ts, id`,
  sessions: `SELECT * FROM dev_agentprof_session_details`,
  health: `SELECT metric, MAX(value) AS value FROM dev_agentprof_capture_health GROUP BY metric_key, metric`,
  system_summary: `SELECT * FROM dev_agentprof_system_profile_summary`,
  system_processes: `SELECT * FROM dev_agentprof_system_process_summary
    ORDER BY COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC, peak_rss_bytes DESC, depth ASC, pid ASC LIMIT 200`,
  system_threads: `SELECT * FROM dev_agentprof_system_thread_summary
    ORDER BY running_ms + runnable_ms + uninterruptible_ms DESC, utid ASC LIMIT 200`,
  system_tools: `SELECT * FROM dev_agentprof_tool_system_activity
    ORDER BY duration_ms DESC, tool_id ASC LIMIT 200`,
  system_tool_summary: `SELECT * FROM dev_agentprof_tool_system_summary`,
  system_sessions: `SELECT * FROM dev_agentprof_session_system_summary`,
  system_turns: turnSystemSelect(),
} as const;

const OVERVIEW_MODULES: Record<keyof typeof OVERVIEW_SELECTS, string> = {
  turns: 'dev.agentprof.turns',
  turn_unassigned: 'dev.agentprof.turns',
  context_compactions: 'dev.agentprof.context',
  context_latest: 'dev.agentprof.context',
  context_snapshots: 'dev.agentprof.context',
  context_changes: 'dev.agentprof.context',
  context_history: 'dev.agentprof.context',
  runs: 'dev.agentprof.sessions',
  session_activity: 'dev.agentprof.activity',
  capture_activity: 'dev.agentprof.activity',
  summary: 'dev.agentprof.activity',
  headline: 'dev.agentprof.activity',
  activity: 'dev.agentprof.activity',
  concurrency: 'dev.agentprof.activity',
  models: 'dev.agentprof.models',
  responses: 'dev.agentprof.models',
  tools: 'dev.agentprof.tools',
  slow: 'dev.agentprof.tools',
  scripts: 'dev.agentprof.tools',
  script_calls: 'dev.agentprof.tools',
  sessions: 'dev.agentprof.sessions',
  health: 'dev.agentprof.captures',
  system_summary: 'dev.agentprof.system',
  system_processes: 'dev.agentprof.system',
  system_threads: 'dev.agentprof.system',
  system_tools: 'dev.agentprof.system',
  system_tool_summary: 'dev.agentprof.system',
  system_sessions: 'dev.agentprof.system',
  system_turns: 'dev.agentprof.system',
};

export const OVERVIEW_QUERIES = Object.fromEntries(
  Object.entries(OVERVIEW_SELECTS).map(([key, select]) => [
    key,
    key === 'system_turns'
      ? `INCLUDE PERFETTO MODULE dev.agentprof.turns;\nINCLUDE PERFETTO MODULE dev.agentprof.system;\n${select}`
      : `INCLUDE PERFETTO MODULE ${OVERVIEW_MODULES[key as keyof typeof OVERVIEW_SELECTS]};\n${select}`,
  ]),
) as Record<keyof typeof OVERVIEW_SELECTS, string>;

export const PROFILES_QUERY = OVERVIEW_QUERIES.runs;

export function overviewQueryFor(
  section: keyof typeof OVERVIEW_SELECTS,
  profileId?: number,
): string {
  if (profileId === undefined) return OVERVIEW_QUERIES[section];
  validCaptureId(profileId);
  const inProfile = profileCapturesSubquery(profileId);
  const includeSessions = 'INCLUDE PERFETTO MODULE dev.agentprof.sessions;';
  const mod = OVERVIEW_MODULES[section];
  const header = mod === 'dev.agentprof.sessions'
    ? includeSessions
    : `${includeSessions}\nINCLUDE PERFETTO MODULE ${mod};`;
  switch (section) {
    case 'turns':
      return turnsPageQuery(0, profileId);
    case 'turn_unassigned':
      return `${header}\nSELECT COUNT(*) AS events,
        SUM(kind = 'assistant-message') AS responses,
        SUM(kind = 'tool-execution') AS tools
        FROM dev_agentprof_turn_events
        WHERE prompt_id IS NULL AND capture_id IN (${inProfile})`;
    case 'context_compactions':
      return `${header}\nSELECT event_id, capture_id, ts, dur, before_tokens, after_tokens FROM (
        SELECT * FROM dev_agentprof_compactions
        WHERE dur >= 0 AND NOT incomplete AND capture_id IN (${inProfile})
        ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_COMPACTION_LIMIT}
      ) ORDER BY ts, event_id`;
    case 'context_latest':
      return `${header}\nSELECT * FROM dev_agentprof_context_latest WHERE root_capture_id = ${profileId}`;
    case 'context_snapshots':
      return `${header}\nSELECT * FROM (
        SELECT * FROM dev_agentprof_context_observations
        WHERE root_capture_id = ${profileId}
        ORDER BY ts DESC, event_id DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
      ) ORDER BY ts, event_id`;
    case 'context_changes':
      return `${header}\nSELECT * FROM dev_agentprof_context_change_details
        WHERE capture_id IN (${inProfile})
        ORDER BY ABS(delta_tokens) DESC, ts LIMIT ${CONTEXT_CHANGE_LIMIT}`;
    case 'context_history':
      return `${header}\nSELECT * FROM (
        SELECT * FROM dev_agentprof_context_history
        WHERE root_capture_id = ${profileId}
        ORDER BY ts DESC LIMIT ${CONTEXT_SAMPLE_LIMIT}
      ) ORDER BY ts`;
    case 'runs':
      return `${includeSessions}\nSELECT * FROM dev_agentprof_root_sessions WHERE capture_id = ${profileId}`;
    case 'session_activity':
      return `${header}\nSELECT * FROM dev_agentprof_session_activity_bins WHERE capture_id = ${profileId}`;
    case 'capture_activity':
      return `${header}\nSELECT * FROM dev_agentprof_capture_activity_bins WHERE capture_id IN (${inProfile})`;
    case 'summary':
      return `${header}\nWITH scoped_captures AS (${inProfile}),
        scoped_slices AS (SELECT * FROM dev_agentprof_slices WHERE capture_id IN (SELECT capture_id FROM scoped_captures))
        SELECT
          1 AS sessions,
          (SELECT SUM(capture_id != root_capture_id) FROM dev_agentprof_capture_hierarchy WHERE root_capture_id = ${profileId}) AS subagents,
          (SELECT COUNT(*) = 1 AND MIN(model IS NOT NULL AND model != '') FROM (
            SELECT DISTINCT
              COALESCE(EXTRACT_ARG(arg_set_id, 'debug.provider'), EXTRACT_ARG(arg_set_id, 'debug.agentprof_llm_provider')) AS provider,
              COALESCE(EXTRACT_ARG(arg_set_id, 'debug.model'), EXTRACT_ARG(arg_set_id, 'debug.agentprof_llm_model')) AS model
            FROM scoped_slices
            WHERE kind = 'assistant-message'
              OR (category IN ('pi.metadata', 'claude.metadata', 'codex.metadata', 'muse.metadata', 'agentprof.metadata')
                AND (name IN ('tracing', 'tracing-start', 'run-configuration') OR name GLOB 'profile ([0-9]*)'))
          )) AS single_model,
          SUM(kind = 'prompt') AS turns,
          SUM(kind = 'assistant-message') AS responses,
          SUM(kind = 'script') AS scripts,
          SUM(kind = 'tool-execution') AS tools,
          SUM(incomplete) AS incomplete,
          SUM(CASE WHEN kind = 'capture' THEN COALESCE(EXTRACT_ARG(arg_set_id, 'debug.unavailable_child_sessions'), 0) ELSE 0 END) AS unavailable_children,
          (MAX(ts + MAX(dur, 0)) - MIN(ts)) / 1e6 AS duration_ms,
          (SELECT COUNT(DISTINCT COALESCE(t.machine_id, 0))
            FROM track AS t JOIN dev_agentprof_track_process AS p ON p.track_id = t.id
            WHERE p.capture_id IN (SELECT capture_id FROM scoped_captures)) AS machines,
          (SELECT COALESCE(SUM(value), 0) FROM stats WHERE name IN (
            'clock_sync_failure_no_path', 'clock_sync_failure_undeferrable_packet_loss',
            'clock_sync_unrelatable_clock_domains', 'trace_sorter_negative_timestamp_dropped',
            'invalid_clock_snapshots')) AS clock_errors
        FROM scoped_slices`;
    case 'headline':
      return `${includeSessions}\nSELECT tokens_per_s AS output_tokens_per_s, model_busy_ms,
        peak_model_responses, duration_ms AS wall_window_ms
        FROM dev_agentprof_root_sessions WHERE capture_id = ${profileId}`;
    case 'activity':
      return `${header}\n${profileActivityCte(profileId)}
        SELECT
          SUM(CASE WHEN tools > 0 AND models = 0 THEN dur ELSE 0 END) / 1e6 AS tools_only_ms,
          SUM(CASE WHEN models > 0 AND tools = 0 THEN dur ELSE 0 END) / 1e6 AS models_only_ms,
          SUM(CASE WHEN models > 0 AND tools > 0 THEN dur ELSE 0 END) / 1e6 AS overlap_ms,
          SUM(CASE WHEN scripts > 0 AND tools = 0 AND models = 0 THEN dur ELSE 0 END) / 1e6 AS scripts_only_ms,
          MAX(tools) AS peak_tools,
          SUM(CASE WHEN tools > 1 THEN dur ELSE 0 END) / 1e6 AS parallel_ms,
          SUM(CASE WHEN tools > 0 THEN dur ELSE 0 END) / 1e6 AS tool_active_ms
        FROM profile_activity WHERE dur > 0`;
    case 'concurrency':
      return `${header}\n${profileActivityCte(profileId, true)},
        bins(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM bins WHERE n < 39),
        bounds AS (SELECT MIN(ts) AS start_ts, MAX(ts + dur) AS end_ts FROM profile_activity WHERE dur > 0),
        windows AS (
          SELECT n, start_ts + (end_ts - start_ts) * n / 40 AS ts,
            start_ts + (end_ts - start_ts) * (n + 1) / 40 AS end_ts, start_ts
          FROM bins CROSS JOIN bounds
        )
        SELECT w.n, (w.ts - w.start_ts) / 1e6 AS offset_ms, COALESCE(MAX(a.tools), 0) AS tools
        FROM windows AS w
        LEFT JOIN profile_activity AS a ON a.ts < w.end_ts AND a.ts + a.dur > w.ts
        WHERE w.ts IS NOT NULL
        GROUP BY w.n ORDER BY w.n`;
    case 'models':
      return `${header}\nSELECT provider, model, COUNT(*) AS responses,
        AVG(first_ns) / 1e6 AS first_content_ms, COUNT(first_ns) AS latency_samples,
        AVG(message_ns) / 1e6 AS duration_ms,
        SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        COUNT(input_tokens) AS input_samples, COUNT(output_tokens) AS output_samples
        FROM dev_agentprof_messages
        WHERE capture_id IN (${inProfile})
        GROUP BY provider, model ORDER BY responses DESC`;
    case 'responses':
      return `${header}\nSELECT id, session, provider, model, first_ns / 1e6 AS first_content_ms,
        message_ns / 1e6 AS duration_ms, input_tokens, output_tokens
        FROM dev_agentprof_messages
        WHERE capture_id IN (${inProfile})
        ORDER BY ts LIMIT 200`;
    case 'tools':
      return `${header}\nSELECT name AS tool, COUNT(*) AS calls,
        SUM(CASE WHEN NOT incomplete THEN dur END) / 1e6 AS work_ms,
        MAX(CASE WHEN NOT incomplete THEN dur END) / 1e6 AS longest_ms,
        SUM(is_error = 1) AS errors, COUNT(is_error) AS outcomes, SUM(incomplete) AS incomplete
        FROM dev_agentprof_tool_calls
        WHERE kind = 'tool-execution' AND capture_id IN (${inProfile})
        GROUP BY name ORDER BY work_ms DESC`;
    case 'slow':
      return `${header}\nSELECT id, name AS tool, CASE WHEN dur >= 0 THEN dur / 1e6 END AS duration_ms,
        incomplete, is_error, intent, arguments, args_truncated, output, output_truncated, kind, language, line_count
        FROM dev_agentprof_tool_call_details
        WHERE kind = 'tool-execution' AND capture_id IN (${inProfile})
        ORDER BY incomplete DESC, dur DESC LIMIT 500`;
    case 'scripts':
      return `${header}\nSELECT * FROM dev_agentprof_scripts WHERE capture_id IN (${inProfile}) LIMIT 200`;
    case 'script_calls':
      return `${header}\nSELECT * FROM dev_agentprof_script_calls
        WHERE script_id IN (SELECT id FROM dev_agentprof_scripts WHERE capture_id IN (${inProfile}) LIMIT 200)
        ORDER BY script_id, ts, id`;
    case 'sessions':
      return `${includeSessions}\nSELECT * FROM dev_agentprof_session_details WHERE root_capture_id = ${profileId}`;
    case 'health':
      return `${header}\nSELECT metric, MAX(value) AS value FROM dev_agentprof_capture_health
        WHERE capture_id IN (${inProfile})
        GROUP BY metric_key, metric`;
    case 'system_summary':
      return `${header}\nSELECT * FROM dev_agentprof_system_profile_summary WHERE root_capture_id = ${profileId}`;
    case 'system_processes':
      return `${header}\nSELECT * FROM dev_agentprof_system_process_summary
        WHERE root_capture_id = ${profileId}
        ORDER BY COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC, peak_rss_bytes DESC, depth ASC, pid ASC LIMIT 200`;
    case 'system_threads':
      return `${header}\nSELECT * FROM dev_agentprof_system_thread_summary
        WHERE root_capture_id = ${profileId}
        ORDER BY running_ms + runnable_ms + uninterruptible_ms DESC, utid ASC LIMIT 200`;
    case 'system_tools':
      return `${header}\nSELECT * FROM dev_agentprof_tool_system_activity
        WHERE root_capture_id = ${profileId}
        ORDER BY duration_ms DESC, tool_id ASC LIMIT 200`;
    case 'system_tool_summary':
      return `${header}\nSELECT * FROM dev_agentprof_tool_system_summary WHERE root_capture_id = ${profileId}`;
    case 'system_sessions':
      return `${header}\nSELECT * FROM dev_agentprof_session_system_summary WHERE root_capture_id = ${profileId}`;
    case 'system_turns':
      return `INCLUDE PERFETTO MODULE dev.agentprof.turns;\n${header}\n${turnSystemSelect(profileId)}`;
  }
}

export const COMMAND_QUERIES = {
  'Operation summary': `INCLUDE PERFETTO MODULE dev.agentprof.captures;
SELECT session, kind, COUNT(*) AS events, SUM(incomplete) AS incomplete,
  ROUND(SUM(CASE WHEN NOT incomplete THEN dur END) / 1e6, 3) AS completed_work_ms,
  ROUND(MAX(CASE WHEN NOT incomplete THEN dur END) / 1e6, 3) AS longest_completed_ms
FROM dev_agentprof_slices
WHERE kind IN ('turn', 'provider-request', 'tool-execution')
GROUP BY capture_id, session, kind ORDER BY session, kind`,
  'Slow tools': `INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT id, ts, session, name AS tool, ROUND(dur / 1e6, 3) AS duration_ms,
  incomplete, is_error, call_id AS tool_call_id
FROM dev_agentprof_tool_calls
WHERE kind = 'tool-execution' ORDER BY dur DESC`,
  'Responses': `INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT id, ts, session, provider, model,
  first_ns / 1e6 AS first_content_ms,
  message_ns / 1e6 AS message_duration_ms,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, stop_reason
FROM dev_agentprof_messages ORDER BY ts`,
  'Child launches': `INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT id, ts, session, name, launch_duration_ms, incomplete,
  child_session, child_role, parent_session, correlation
FROM dev_agentprof_child_launches`,
  'Capture health': `INCLUDE PERFETTO MODULE dev.agentprof.captures;
SELECT track_id, metric AS name, value AS maximum_recorded_value
FROM dev_agentprof_capture_health`,
} as const;

-- SPDX-License-Identifier: Apache-2.0

-- AgentProf tool executions, agent-written scripts (codemode), nested calls,
-- and lazy payload projections.

INCLUDE PERFETTO MODULE dev.agentprof.captures;

INCLUDE PERFETTO MODULE dev.agentprof.sessions;

-- Older recordings kept tool metadata on preflight rather than execution spans.
CREATE PERFETTO TABLE _dev_agentprof_tool_preflights AS
SELECT
  capture_id,
  COALESCE(
    EXTRACT_ARG(arg_set_id, 'debug.call_id'),
    EXTRACT_ARG(arg_set_id, 'debug.agentprof_tool_call_id')
  ) AS call_id,
  MAX(id) AS id
FROM dev_agentprof_slices
WHERE
  name = 'tool-preflight'
GROUP BY
  capture_id,
  call_id;

-- Core tool, script, and scripted model-call spans (no raw argument payloads).
CREATE PERFETTO TABLE dev_agentprof_tool_calls AS
SELECT
  s.*,
  p.arg_set_id AS preflight_arg_set_id,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.call_id'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_tool_call_id')
  ) AS call_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.parent_call_id') AS parent_call_id,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.is_error'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_tool_is_error')
  ) AS is_error,
  COALESCE(EXTRACT_ARG(s.arg_set_id, 'debug.timing'), 'recorded-span') AS timing,
  COALESCE(
    NULLIF(EXTRACT_ARG(s.arg_set_id, 'debug.language'), ''),
    CASE
      WHEN s.kind = 'script'
      AND s.name = 'codemode'
      AND s.category = 'pi.tools' THEN 'JavaScript'
    END
  ) AS language,
  EXTRACT_ARG(s.arg_set_id, 'debug.line_count') AS line_count,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.args_truncated'),
    EXTRACT_ARG(p.arg_set_id, 'debug.truncated'),
    0
  ) AS args_truncated,
  EXTRACT_ARG(s.arg_set_id, 'debug.provider') AS provider,
  EXTRACT_ARG(s.arg_set_id, 'debug.model') AS model,
  EXTRACT_ARG(s.arg_set_id, 'debug.model_kind') AS model_kind,
  EXTRACT_ARG(s.arg_set_id, 'debug.question_count') AS question_count,
  EXTRACT_ARG(s.arg_set_id, 'debug.image_count') AS image_count,
  EXTRACT_ARG(s.arg_set_id, 'debug.start_not_recorded') AS start_not_recorded,
  EXTRACT_ARG(s.arg_set_id, 'debug.stop_reason') AS stop_reason,
  EXTRACT_ARG(s.arg_set_id, 'debug.input_tokens') AS input_tokens,
  EXTRACT_ARG(s.arg_set_id, 'debug.output_tokens') AS output_tokens,
  EXTRACT_ARG(s.arg_set_id, 'debug.total_tokens') AS total_tokens,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_usd') AS cost_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.reported_duration_ms') AS reported_duration_ms,
  EXTRACT_ARG(s.arg_set_id, 'debug.response_id') AS response_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.request_id') AS request_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.trace_id') AS trace_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.question_ids') AS question_ids,
  EXTRACT_ARG(s.arg_set_id, 'debug.classifier_questions') AS classifier_questions,
  EXTRACT_ARG(s.arg_set_id, 'debug.classifier_answers') AS classifier_answers
FROM dev_agentprof_slices AS s
LEFT JOIN _dev_agentprof_tool_preflights AS pf
  ON pf.capture_id = s.capture_id
  AND pf.call_id
  = COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.call_id'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_tool_call_id')
  )
LEFT JOIN dev_agentprof_slices AS p ON p.id = pf.id
WHERE
  s.kind IN ('tool-execution', 'script', 'model-call');

CREATE PERFETTO INDEX _dev_agentprof_tool_calls_id ON dev_agentprof_tool_calls(
  id
);

CREATE PERFETTO INDEX _dev_agentprof_tool_calls_parent ON dev_agentprof_tool_calls(
  parent_call_id
);

-- Transitive nested calls executed inside agent-written scripts (depth <= 32).
CREATE PERFETTO TABLE dev_agentprof_script_children AS
WITH RECURSIVE
  children(script_id, id, depth) AS (
    SELECT p.id, c.id, 1
    FROM dev_agentprof_tool_calls AS p
    -- CROSS JOIN keeps the order in which both indexes are used.
    CROSS JOIN dev_agentprof_tool_calls AS c
      ON c.parent_call_id = p.call_id
      AND c.capture_id = p.capture_id
    WHERE
      p.kind = 'script'
      AND c.id != p.id
    UNION ALL
    SELECT c.script_id, next.id, c.depth + 1
    FROM children AS c
    CROSS JOIN dev_agentprof_tool_calls AS p ON p.id = c.id
    CROSS JOIN dev_agentprof_tool_calls AS next
      ON next.parent_call_id = p.call_id
      AND next.capture_id = p.capture_id
    WHERE
      next.id != p.id
      AND c.depth < 32
  )
SELECT * FROM children;

-- Lazy detail projection adding intent and JSON-grouped arguments only for
-- queried rows (used by bounded UI tables without materializing payloads in CLI
-- workflows).
CREATE PERFETTO VIEW dev_agentprof_tool_call_details AS
SELECT
  t.*,
  COALESCE(
    NULLIF(TRIM(EXTRACT_ARG(t.arg_set_id, 'debug.intent')), ''),
    NULLIF(TRIM(EXTRACT_ARG(t.preflight_arg_set_id, 'debug.intent')), '')
  ) AS intent,
  -- The start of the tool result, when AGENTPROF_TOOL_OUTPUT_CHARS is set.
  EXTRACT_ARG(t.arg_set_id, 'debug.output') AS output,
  COALESCE(EXTRACT_ARG(t.arg_set_id, 'debug.output_truncated'), 0) AS output_truncated,
  COALESCE(
    (
      SELECT
        JSON_GROUP_OBJECT(
          CASE
            WHEN a.key = 'debug.args' THEN 'value'
            WHEN a.key GLOB 'debug.args[[]*' THEN SUBSTR(a.key, 11)
            ELSE SUBSTR(a.key, 12)
          END,
          a.display_value
        )
      FROM args AS a
      WHERE
        a.arg_set_id = t.arg_set_id
        AND (a.key = 'debug.args'
        OR a.key GLOB 'debug.args.*'
        OR a.key GLOB 'debug.args[[]*')
      GROUP BY
        a.arg_set_id
    ),
    (
      SELECT
        JSON_GROUP_OBJECT(
          CASE
            WHEN a.key = 'debug.args' THEN 'value'
            WHEN a.key GLOB 'debug.args[[]*' THEN SUBSTR(a.key, 11)
            ELSE SUBSTR(a.key, 12)
          END,
          a.display_value
        )
      FROM args AS a
      WHERE
        a.arg_set_id = t.preflight_arg_set_id
        AND (a.key = 'debug.args'
        OR a.key GLOB 'debug.args.*'
        OR a.key GLOB 'debug.args[[]*')
      GROUP BY
        a.arg_set_id
    )
  ) AS arguments
FROM dev_agentprof_tool_calls AS t;

-- Trace-wide tool execution summary for the Overview UI.
CREATE PERFETTO VIEW dev_agentprof_tools_overview AS
SELECT
  name AS tool,
  COUNT(*) AS calls,
  SUM(CASE WHEN NOT incomplete THEN dur END) / 1e6 AS work_ms,
  MAX(CASE WHEN NOT incomplete THEN dur END) / 1e6 AS longest_ms,
  SUM(is_error = 1) AS errors,
  COUNT(is_error) AS outcomes,
  SUM(incomplete) AS incomplete
FROM dev_agentprof_tool_calls
WHERE
  kind = 'tool-execution'
GROUP BY
  name
ORDER BY
  work_ms DESC;

-- Tool execution summary per profile.
CREATE PERFETTO VIEW dev_agentprof_profile_tools AS
SELECT
  p.root_capture_id,
  t.name AS tool,
  COUNT(*) AS calls,
  SUM(CASE WHEN NOT t.incomplete THEN t.dur END) / 1e6 AS work_ms,
  MAX(CASE WHEN NOT t.incomplete THEN t.dur END) / 1e6 AS longest_ms,
  SUM(t.is_error = 1) AS errors,
  COUNT(t.is_error) AS outcomes,
  SUM(t.incomplete) AS incomplete
FROM _dev_agentprof_profile_captures AS p
CROSS JOIN dev_agentprof_tool_calls AS t USING (capture_id)
WHERE
  t.kind = 'tool-execution'
GROUP BY
  p.root_capture_id,
  t.name;

-- Per-capture, kind, operation, and timing summary for analysis workflows.
CREATE PERFETTO VIEW dev_agentprof_tool_summary AS
SELECT
  capture_id,
  kind,
  name AS operation,
  timing,
  COUNT(*) AS calls,
  SUM(incomplete) AS incomplete,
  SUM(NOT incomplete AND dur >= 0) AS duration_samples,
  SUM(CASE WHEN NOT incomplete AND dur >= 0 THEN dur END) / 1e6 AS summed_work_ms,
  MAX(CASE WHEN NOT incomplete AND dur >= 0 THEN dur END) / 1e6 AS longest_ms,
  COUNT(is_error) AS outcome_samples,
  SUM(is_error = 1) AS errors
FROM dev_agentprof_tool_calls
GROUP BY
  capture_id,
  kind,
  name,
  timing
ORDER BY
  longest_ms DESC;

-- Agent-written scripts with nested-call counts (up to 100 scripts in UI).
CREATE PERFETTO VIEW dev_agentprof_scripts AS
SELECT
  p.id,
  p.capture_id,
  p.ts,
  p.name AS script,
  CASE WHEN p.dur >= 0 THEN p.dur / 1e6 END AS duration_ms,
  p.is_error,
  p.incomplete,
  p.intent,
  p.arguments,
  p.args_truncated,
  p.kind,
  p.language,
  p.line_count,
  COUNT(c.id) AS calls
FROM dev_agentprof_tool_call_details AS p
LEFT JOIN dev_agentprof_script_children AS c ON c.script_id = p.id
WHERE
  p.kind = 'script'
GROUP BY
  p.id
ORDER BY
  p.ts;

-- Scripted non-LLM model calls (classifiers and image models) invoked from
-- codemode. Durations are NULL when the start was never observed; the slice
-- then records only that the call completed, its outcome, and its usage.
-- Question definitions and answers are present only when content capture
-- was on; model identity, counts, usage, and cost are metadata and remain.
CREATE PERFETTO VIEW dev_agentprof_model_calls AS
SELECT
  id,
  capture_id,
  ts,
  CASE WHEN start_not_recorded THEN NULL WHEN dur >= 0 THEN dur / 1e6 END AS duration_ms,
  reported_duration_ms,
  name,
  provider,
  model,
  model_kind,
  parent_call_id,
  question_count,
  image_count,
  question_ids,
  classifier_questions,
  classifier_answers,
  stop_reason,
  response_id,
  request_id,
  trace_id,
  input_tokens,
  output_tokens,
  total_tokens,
  cost_usd,
  is_error,
  incomplete,
  start_not_recorded
FROM dev_agentprof_tool_calls
WHERE
  kind = 'model-call'
ORDER BY
  ts;

-- Per-model classifier/image-call summary for analysis workflows.
CREATE PERFETTO VIEW dev_agentprof_classifier_summary AS
SELECT
  capture_id,
  provider,
  model,
  model_kind,
  COUNT(*) AS calls,
  SUM(is_error = 1) AS errors,
  SUM(incomplete) AS incomplete,
  SUM(start_not_recorded) AS start_not_recorded,
  SUM(input_tokens) AS input_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(total_tokens) AS total_tokens,
  SUM(cost_usd) AS cost_usd,
  SUM(
    CASE
      WHEN NOT start_not_recorded
      AND NOT incomplete
      AND dur >= 0 THEN dur
    END
  )
  / 1e6 AS observed_work_ms
FROM dev_agentprof_tool_calls
WHERE
  kind = 'model-call'
GROUP BY
  capture_id,
  provider,
  model,
  model_kind
ORDER BY
  calls DESC;

-- Nested calls executed within agent-written scripts.
CREATE PERFETTO VIEW dev_agentprof_script_calls AS
SELECT
  c.script_id,
  t.id,
  t.ts,
  t.name AS tool,
  c.depth,
  t.kind,
  CASE WHEN t.start_not_recorded THEN NULL WHEN t.dur >= 0 THEN t.dur / 1e6 END AS duration_ms,
  t.is_error,
  t.incomplete,
  t.intent,
  t.arguments,
  t.args_truncated,
  t.language,
  t.line_count,
  t.provider,
  t.model,
  t.model_kind,
  t.question_count,
  t.image_count,
  t.question_ids,
  t.classifier_questions,
  t.classifier_answers,
  t.stop_reason,
  t.input_tokens,
  t.output_tokens,
  t.total_tokens,
  t.cost_usd,
  t.reported_duration_ms,
  t.start_not_recorded
FROM dev_agentprof_script_children AS c
JOIN dev_agentprof_tool_call_details AS t ON t.id = c.id
ORDER BY
  c.script_id,
  t.ts,
  t.id;

-- Tool executions with their payloads. Duration is NULL for a call that never
-- finished, so that it is not mistaken for a fast one.
CREATE PERFETTO VIEW dev_agentprof_tool_executions AS
SELECT
  id,
  capture_id,
  session,
  ts,
  dur,
  name AS tool,
  CASE WHEN dur >= 0 THEN dur / 1e6 END AS duration_ms,
  incomplete,
  is_error,
  intent,
  arguments,
  args_truncated,
  output,
  output_truncated,
  call_id,
  kind,
  language,
  line_count
FROM dev_agentprof_tool_call_details
WHERE
  kind = 'tool-execution';

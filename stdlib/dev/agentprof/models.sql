-- SPDX-License-Identifier: Apache-2.0

-- AgentProf assistant model responses, provider-request spans, and latency /
-- token-throughput aggregations.

INCLUDE PERFETTO MODULE dev.agentprof.captures;

-- One normalized harness per capture; mixed harnesses stay unknown (NULL).
CREATE PERFETTO TABLE _dev_agentprof_capture_harness AS
SELECT
  capture_id,
  CASE
    WHEN COUNT(DISTINCT LOWER(TRIM(harness))) = 1 THEN MIN(LOWER(TRIM(harness)))
  END AS harness
FROM dev_agentprof_configuration
WHERE
  harness IS NOT NULL
  AND harness != 'Not recorded'
  AND TRIM(harness) != ''
GROUP BY
  capture_id;

-- Normalized assistant model response spans and token usage.
CREATE PERFETTO TABLE dev_agentprof_messages AS
WITH
  usage AS (
    SELECT
      s.id,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.input_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_usage_input')
      ) AS input_tokens,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.output_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_usage_output')
      ) AS output_tokens,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.cache_read_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_usage_cacheRead')
      ) AS cache_read_tokens,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.cache_write_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_usage_cacheWrite')
      ) AS cache_write_tokens,
      EXTRACT_ARG(s.arg_set_id, 'debug.prompt_tokens') AS recorded_prompt_tokens,
      h.harness
    FROM dev_agentprof_slices AS s
    LEFT JOIN _dev_agentprof_capture_harness AS h USING (capture_id)
    WHERE
      s.kind = 'assistant-message'
  )
SELECT
  s.*,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.provider'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_llm_provider')
  ) AS provider,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.model'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_llm_model')
  ) AS model,
  COALESCE(EXTRACT_ARG(s.arg_set_id, 'debug.timing'), 'recorded-span') AS timing,
  CASE
    WHEN s.dur > 0 THEN s.dur
    ELSE COALESCE(
      EXTRACT_ARG(s.arg_set_id, 'debug.duration_ns'),
      EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_stream_duration_ns')
    )
  END AS message_ns,
  CASE
    WHEN s.dur > 0 THEN s.ts
    ELSE s.ts
    - COALESCE(
      EXTRACT_ARG(s.arg_set_id, 'debug.duration_ns'),
      EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_stream_duration_ns')
    )
  END AS message_start_ts,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.first_content_ns'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_stream_first_content_ns')
  ) AS first_ns,
  u.input_tokens,
  u.output_tokens,
  u.cache_read_tokens,
  u.cache_write_tokens,
  EXTRACT_ARG(s.arg_set_id, 'debug.cache_write_1h_tokens') AS cache_write_1h_tokens,
  EXTRACT_ARG(s.arg_set_id, 'debug.reasoning_tokens') AS reasoning_tokens,
  CASE
    WHEN u.recorded_prompt_tokens IS NOT NULL THEN u.recorded_prompt_tokens
    WHEN u.input_tokens IS NULL THEN NULL
    WHEN u.harness IN ('pi', 'claude', 'claude-code', 'antigravity', 'agy') THEN u.input_tokens
    + COALESCE(u.cache_read_tokens, 0)
    + COALESCE(u.cache_write_tokens, 0)
    WHEN u.harness IN ('codex', 'codex-cli', 'muse', 'muse-code') THEN u.input_tokens
    WHEN u.cache_read_tokens IS NOT NULL
    AND u.cache_read_tokens > u.input_tokens THEN u.input_tokens
    + u.cache_read_tokens
    + COALESCE(u.cache_write_tokens, 0)
  END AS prompt_tokens,
  CASE
    WHEN u.recorded_prompt_tokens IS NOT NULL THEN 'recorded'
    WHEN u.input_tokens IS NULL THEN NULL
    WHEN u.harness IN ('pi', 'claude', 'claude-code', 'antigravity', 'agy') THEN 'harness_exclusive'
    WHEN u.harness IN ('codex', 'codex-cli', 'muse', 'muse-code') THEN 'harness_inclusive'
    WHEN u.cache_read_tokens IS NOT NULL
    AND u.cache_read_tokens > u.input_tokens THEN 'inferred_exclusive'
  END AS prompt_tokens_basis,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_usd') AS cost_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_input_usd') AS cost_input_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_output_usd') AS cost_output_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_cache_read_usd') AS cost_cache_read_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_cache_write_usd') AS cost_cache_write_usd,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.stop_reason'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_llm_stopReason')
  ) AS stop_reason,
  EXTRACT_ARG(s.arg_set_id, 'debug.query_source') AS query_source,
  EXTRACT_ARG(s.arg_set_id, 'debug.response_id') AS response_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.request_id') AS request_id,
  EXTRACT_ARG(s.arg_set_id, 'debug.trace_id') AS trace_id
FROM dev_agentprof_slices AS s
JOIN usage AS u USING (id);

-- Unified per-event LLM spend across assistant messages, nested model calls,
-- and compactions that recorded cost_usd.
CREATE PERFETTO TABLE dev_agentprof_cost_events AS
SELECT
  s.id,
  s.capture_id,
  s.ts,
  s.kind,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.provider'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_llm_provider')
  ) AS provider,
  COALESCE(
    EXTRACT_ARG(s.arg_set_id, 'debug.model'),
    EXTRACT_ARG(s.arg_set_id, 'debug.agentprof_llm_model')
  ) AS model,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_usd') AS cost_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_input_usd') AS cost_input_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_output_usd') AS cost_output_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_cache_read_usd') AS cost_cache_read_usd,
  EXTRACT_ARG(s.arg_set_id, 'debug.cost_cache_write_usd') AS cost_cache_write_usd
FROM dev_agentprof_slices AS s
WHERE
  s.kind IN ('assistant-message', 'model-call', 'compaction')
  AND EXTRACT_ARG(s.arg_set_id, 'debug.cost_usd') IS NOT NULL;

-- Response latency in milliseconds with reported usage, one row per response.
CREATE PERFETTO VIEW dev_agentprof_responses AS
SELECT
  id,
  capture_id,
  ts,
  session,
  provider,
  model,
  first_ns / 1e6 AS first_content_ms,
  message_ns / 1e6 AS duration_ms,
  input_tokens,
  output_tokens,
  cache_read_tokens,
  cache_write_tokens,
  cache_write_1h_tokens,
  reasoning_tokens,
  prompt_tokens,
  prompt_tokens_basis,
  cost_usd,
  cost_input_usd,
  cost_output_usd,
  cost_cache_read_usd,
  cost_cache_write_usd,
  stop_reason,
  query_source,
  message_start_ts AS start_ts,
  timing,
  incomplete
FROM dev_agentprof_messages;

-- Slices of a Responses track, plus time-to-first-token and streaming phases
-- nested below each response that recorded its first content. A phase has no
-- slice of its own, so its ID is the response ID plus 1000000000 (TTFT) or
-- 2000000000 (streaming).
CREATE PERFETTO VIEW dev_agentprof_response_phases AS
SELECT id, track_id, ts, dur, name, 0 AS depth FROM dev_agentprof_slices
UNION ALL
SELECT 1000000000 + id, track_id, ts, CAST(first_ns AS INTEGER), 'TTFT', 1
FROM dev_agentprof_messages
WHERE
  first_ns > 0
  AND dur > first_ns
UNION ALL
SELECT
  2000000000 + id,
  track_id,
  ts + CAST(first_ns AS INTEGER),
  dur - CAST(first_ns AS INTEGER),
  'Streaming',
  1
FROM dev_agentprof_messages
WHERE
  first_ns > 0
  AND dur > first_ns;

-- Recorded provider-request / request-to-headers spans.
CREATE PERFETTO VIEW dev_agentprof_provider_requests AS
SELECT
  id,
  capture_id,
  session,
  ts,
  dur,
  name,
  CASE WHEN NOT incomplete AND dur >= 0 THEN dur / 1e6 END AS request_span_ms,
  EXTRACT_ARG(arg_set_id, 'debug.phase') AS phase,
  incomplete,
  EXTRACT_ARG(arg_set_id, 'debug.timing') AS timing,
  EXTRACT_ARG(arg_set_id, 'debug.request_id') AS request_id,
  EXTRACT_ARG(arg_set_id, 'debug.server_request_id') AS server_request_id,
  EXTRACT_ARG(arg_set_id, 'debug.response_id') AS response_id,
  EXTRACT_ARG(arg_set_id, 'debug.trace_id') AS trace_id
FROM dev_agentprof_slices
WHERE
  kind = 'provider-request';

-- Trace-wide response summary grouped by provider and model for the Overview UI.
CREATE PERFETTO VIEW dev_agentprof_models AS
SELECT
  provider,
  model,
  COUNT(*) AS responses,
  AVG(first_ns) / 1e6 AS first_content_ms,
  COUNT(first_ns) AS latency_samples,
  AVG(message_ns) / 1e6 AS duration_ms,
  SUM(input_tokens) AS input_tokens,
  SUM(prompt_tokens) AS prompt_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens,
  SUM(cache_write_tokens) AS cache_write_tokens,
  SUM(cost_usd) AS cost_usd,
  SUM(cost_input_usd) AS cost_input_usd,
  SUM(cost_output_usd) AS cost_output_usd,
  SUM(cost_cache_read_usd) AS cost_cache_read_usd,
  SUM(cost_cache_write_usd) AS cost_cache_write_usd,
  COUNT(input_tokens) AS input_samples,
  COUNT(prompt_tokens) AS prompt_samples,
  COUNT(output_tokens) AS output_samples,
  COUNT(cost_usd) AS cost_samples
FROM dev_agentprof_messages
GROUP BY
  provider,
  model
ORDER BY
  responses DESC;

-- Per-capture, provider, model, and timing-semantics cohort scorecard with
-- mean/median/p95 duration, first-content mean, usage, and output throughput.
CREATE PERFETTO VIEW dev_agentprof_model_cohorts AS
WITH
  measured AS (
    SELECT
      *,
      ROW_NUMBER() OVER (
        PARTITION BY
          capture_id,
          provider,
          model,
          timing
        ORDER BY message_ns, id
      ) AS rank,
      COUNT(*) OVER (PARTITION BY capture_id, provider, model, timing) AS samples
    FROM dev_agentprof_messages
    WHERE
      NOT incomplete
      AND message_ns >= 0
  ),
  durations AS (
    SELECT
      capture_id,
      provider,
      model,
      timing,
      AVG(
        CASE
          WHEN rank IN ((samples + 1) / 2, (samples + 2) / 2) THEN message_ns
        END
      )
      / 1e6 AS median_ms,
      MAX(CASE WHEN rank = (95 * samples + 99) / 100 THEN message_ns END) / 1e6 AS p95_ms
    FROM measured
    GROUP BY
      capture_id,
      provider,
      model,
      timing
  )
SELECT
  r.capture_id,
  r.provider,
  r.model,
  r.timing,
  COUNT(*) AS responses,
  SUM(r.incomplete) AS incomplete,
  COUNT(CASE WHEN NOT r.incomplete AND r.message_ns >= 0 THEN 1 END) AS duration_samples,
  AVG(CASE WHEN NOT r.incomplete AND r.message_ns >= 0 THEN r.message_ns END)
  / 1e6 AS mean_ms,
  MAX(d.median_ms) AS median_ms,
  MAX(d.p95_ms) AS p95_ms,
  AVG(CASE WHEN NOT r.incomplete AND r.first_ns >= 0 THEN r.first_ns END) / 1e6 AS first_content_mean_ms,
  COUNT(CASE WHEN NOT r.incomplete AND r.first_ns >= 0 THEN 1 END) AS first_content_samples,
  SUM(r.input_tokens) AS reported_input_tokens,
  COUNT(r.input_tokens) AS input_samples,
  SUM(r.prompt_tokens) AS reported_prompt_tokens,
  COUNT(r.prompt_tokens) AS prompt_samples,
  SUM(r.output_tokens) AS reported_output_tokens,
  COUNT(r.output_tokens) AS output_samples,
  SUM(r.cache_read_tokens) AS reported_cache_read_tokens,
  COUNT(r.cache_read_tokens) AS cache_read_samples,
  SUM(r.cost_usd) AS reported_cost_usd,
  SUM(r.cost_input_usd) AS reported_cost_input_usd,
  SUM(r.cost_output_usd) AS reported_cost_output_usd,
  SUM(r.cost_cache_read_usd) AS reported_cost_cache_read_usd,
  SUM(r.cost_cache_write_usd) AS reported_cost_cache_write_usd,
  COUNT(r.cost_usd) AS cost_samples,
  SUM(
    CASE
      WHEN NOT r.incomplete
      AND r.message_ns > 0
      AND r.output_tokens IS NOT NULL THEN r.output_tokens
    END
  )
  * 1e9
  / SUM(
    CASE
      WHEN NOT r.incomplete
      AND r.message_ns > 0
      AND r.output_tokens IS NOT NULL THEN r.message_ns
    END
  ) AS output_tokens_per_s,
  COUNT(
    CASE
      WHEN NOT r.incomplete
      AND r.message_ns > 0
      AND r.output_tokens IS NOT NULL THEN 1
    END
  ) AS throughput_samples
FROM dev_agentprof_messages AS r
LEFT JOIN durations AS d
  ON d.capture_id = r.capture_id
  AND d.provider IS r.provider
  AND d.model IS r.model
  AND d.timing = r.timing
GROUP BY
  r.capture_id,
  r.provider,
  r.model,
  r.timing
ORDER BY
  responses DESC;

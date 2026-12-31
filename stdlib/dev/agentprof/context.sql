-- SPDX-License-Identifier: Apache-2.0

-- AgentProf context composition snapshots, item-level token deltas, sampled
-- context counter history, and compaction spans.

INCLUDE PERFETTO MODULE dev.agentprof.captures;

INCLUDE PERFETTO MODULE dev.agentprof.models;

INCLUDE PERFETTO MODULE dev.agentprof.sessions;

INCLUDE PERFETTO MODULE dev.agentprof.tools;

-- Recorded context composition snapshots (schema version 1).
CREATE PERFETTO TABLE dev_agentprof_context_snapshots AS
SELECT
  id AS event_id,
  arg_set_id,
  capture_id,
  session,
  kind AS event_kind,
  EXTRACT_ARG(arg_set_id, 'debug.request_id') AS request_id,
  ts + COALESCE(EXTRACT_ARG(arg_set_id, 'debug.context.sample_offset_ns'), 0) AS ts,
  EXTRACT_ARG(arg_set_id, 'debug.context.stage') AS stage,
  EXTRACT_ARG(arg_set_id, 'debug.context.basis') AS basis,
  EXTRACT_ARG(arg_set_id, 'debug.context.coverage') AS coverage,
  EXTRACT_ARG(arg_set_id, 'debug.context.baseline') AS baseline,
  EXTRACT_ARG(arg_set_id, 'debug.context.model') AS model,
  EXTRACT_ARG(arg_set_id, 'debug.context.estimated_tokens') AS estimated_tokens,
  EXTRACT_ARG(arg_set_id, 'debug.context.reported_tokens') AS reported_tokens,
  EXTRACT_ARG(arg_set_id, 'debug.context.window_tokens') AS window_tokens,
  EXTRACT_ARG(arg_set_id, 'debug.context.effective_window_tokens') AS effective_window_tokens,
  EXTRACT_ARG(arg_set_id, 'debug.context.compact_threshold_tokens') AS compact_threshold_tokens,
  EXTRACT_ARG(arg_set_id, 'debug.context.omitted_changes') AS omitted_changes,
  (
    SELECT
      JSON_GROUP_OBJECT(
        SUBSTR(a.key, LENGTH('debug.context.categories.') + 1),
        a.int_value
      )
    FROM args AS a
    WHERE
      a.arg_set_id = s.arg_set_id
      AND a.key GLOB 'debug.context.categories.*'
  ) AS categories
FROM dev_agentprof_slices AS s
WHERE
  EXTRACT_ARG(arg_set_id, 'debug.context.version') = 1;

-- Item-level context additions, replacements, and removals (no raw item labels).
CREATE PERFETTO TABLE dev_agentprof_context_changes AS
WITH
  measured AS (
    SELECT
      s.*,
      CASE
        WHEN NOT s.baseline
        AND s.basis
        = LAG(s.basis) OVER (
          PARTITION BY
            s.capture_id
          ORDER BY s.ts, s.event_id
        ) THEN LAG(s.estimated_tokens) OVER (
          PARTITION BY
            s.capture_id
          ORDER BY s.ts, s.event_id
        )
      END AS previous_estimated_tokens
    FROM dev_agentprof_context_snapshots AS s
  ),
  prefixes AS (
    SELECT a.arg_set_id, SUBSTR(a.key, 1, LENGTH(a.key) - 3) AS prefix
    FROM args AS a
    WHERE
      a.key GLOB 'debug.context.changes[[]*].id'
  ),
  changes AS (
    SELECT
      s.event_id AS snapshot_id,
      p.arg_set_id,
      p.prefix,
      s.capture_id,
      s.session,
      s.ts,
      COALESCE(EXTRACT_ARG(p.arg_set_id, 'debug.context.item_stage'), s.stage) AS stage,
      s.basis,
      s.baseline,
      s.estimated_tokens,
      s.reported_tokens,
      s.previous_estimated_tokens,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.id') AS item_id,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.category') AS category,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.change') AS change,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.tokens') AS tokens,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.delta_tokens') AS delta_tokens,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.chars') AS chars,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.source_id') AS source_id,
      EXTRACT_ARG(p.arg_set_id, p.prefix || '.source_kind') AS source_kind
    FROM prefixes AS p
    JOIN measured AS s USING (arg_set_id)
  )
SELECT
  c.*,
  COALESCE(
    (
      SELECT t.id
      FROM dev_agentprof_tool_calls AS t
      WHERE
        t.capture_id = c.capture_id
        AND t.call_id = c.source_id
        AND c.source_id != ''
      ORDER BY
        t.ts DESC
      LIMIT 1
    ),
    c.snapshot_id
  ) AS event_id,
  (
    SELECT t.name
    FROM dev_agentprof_tool_calls AS t
    WHERE
      t.capture_id = c.capture_id
      AND t.call_id = c.source_id
      AND c.source_id != ''
    ORDER BY
      t.ts DESC
    LIMIT 1
  ) AS tool
FROM changes AS c;

-- Lazy detail projection adding item labels for bounded UI Context tables.
CREATE PERFETTO VIEW dev_agentprof_context_change_details AS
SELECT c.*, EXTRACT_ARG(c.arg_set_id, c.prefix || '.label') AS label
FROM dev_agentprof_context_changes AS c;

-- Latest recorded context snapshot per capture joined with session metadata.
CREATE PERFETTO VIEW dev_agentprof_context_latest AS
SELECT s.*, h.root_capture_id, r.harness
FROM (
  SELECT
    *,
    ROW_NUMBER() OVER (PARTITION BY capture_id ORDER BY ts DESC, event_id DESC) AS sample_rank
  FROM dev_agentprof_context_snapshots
) AS s
JOIN dev_agentprof_capture_hierarchy AS h USING (capture_id)
JOIN dev_agentprof_capture_runs AS r USING (capture_id)
WHERE
  s.sample_rank = 1
ORDER BY
  s.ts,
  s.event_id;

-- Per-capture context pressure summary combining counter peak, baseline (first)
-- snapshot, and latest snapshot.
CREATE PERFETTO VIEW dev_agentprof_context_summary AS
WITH
  ranked_desc AS (
    SELECT
      *,
      ROW_NUMBER() OVER (
        PARTITION BY
          capture_id
        ORDER BY ts DESC, event_id DESC
      ) AS rank
    FROM dev_agentprof_context_snapshots
  ),
  ranked_asc AS (
    SELECT
      *,
      ROW_NUMBER() OVER (PARTITION BY capture_id ORDER BY ts ASC, event_id ASC) AS rank
    FROM dev_agentprof_context_snapshots
  )
SELECT
  r.capture_id,
  r.peak_context,
  r.context_window_tokens,
  r.context_share,
  b.event_id AS baseline_snapshot_id,
  b.ts AS baseline_ts,
  b.estimated_tokens AS baseline_tokens,
  b.categories AS baseline_categories,
  c.event_id AS latest_snapshot_id,
  c.ts AS latest_snapshot_ts,
  c.stage,
  c.basis,
  c.coverage,
  c.model AS snapshot_model,
  c.estimated_tokens,
  c.reported_tokens,
  c.window_tokens,
  c.effective_window_tokens,
  c.compact_threshold_tokens,
  c.omitted_changes,
  c.categories,
  (
    SELECT COUNT(*)
    FROM dev_agentprof_context_snapshots AS s
    WHERE
      s.capture_id = r.capture_id
  ) AS snapshots,
  (
    SELECT COUNT(*)
    FROM dev_agentprof_context_changes AS s
    WHERE
      s.capture_id = r.capture_id
  ) AS retained_changes
FROM dev_agentprof_capture_runs AS r
LEFT JOIN ranked_desc AS c ON c.capture_id = r.capture_id AND c.rank = 1
LEFT JOIN ranked_asc AS b ON b.capture_id = r.capture_id AND b.rank = 1
ORDER BY
  r.start_ts,
  r.capture_id;

-- Recorded skill / prompt-module injections with estimated token footprint.
CREATE PERFETTO VIEW dev_agentprof_skills AS
SELECT
  id AS event_id,
  capture_id,
  session,
  ts,
  COALESCE(
    EXTRACT_ARG(arg_set_id, 'debug.skill'),
    CASE WHEN name GLOB 'skill: *' THEN SUBSTR(name, 8) ELSE name END
  ) AS skill,
  EXTRACT_ARG(arg_set_id, 'debug.source') AS source,
  EXTRACT_ARG(arg_set_id, 'debug.revision') AS revision,
  EXTRACT_ARG(arg_set_id, 'debug.estimated_tokens') AS estimated_tokens
FROM dev_agentprof_slices
WHERE
  kind = 'skill'
ORDER BY
  ts,
  id;

-- Sampled context token counter series within each capture's active window.
CREATE PERFETTO VIEW dev_agentprof_context_history AS
SELECT
  c.ts,
  c.value AS tokens,
  t.capture_id,
  h.root_capture_id,
  r.session,
  r.context_window_tokens AS window_tokens
FROM dev_agentprof_counter_tracks AS t
CROSS JOIN counter AS c ON c.track_id = t.id
JOIN dev_agentprof_capture_hierarchy AS h USING (capture_id)
JOIN dev_agentprof_capture_runs AS r USING (capture_id)
WHERE
  t.name = 'llm.context.estimated_tokens'
  AND c.ts < r.end_ts;

-- Recorded context compaction operations with before/after token counts
-- (falling back to adjacent context snapshots when explicit args are absent)
-- and reclaimed token delta.
CREATE PERFETTO VIEW dev_agentprof_compactions AS
WITH
  base AS (
    SELECT
      s.id AS event_id,
      s.capture_id,
      s.name,
      s.ts,
      s.dur,
      s.incomplete,
      EXTRACT_ARG(s.arg_set_id, 'debug.trigger') AS trigger,
      CASE
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.skipped') IN (1, 'true', '1') THEN 1
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.skipped') IN (0, 'false', '0') THEN 0
      END AS skipped,
      CASE
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.success') IN (1, 'true', '1') THEN 1
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.success') IN (0, 'false', '0') THEN 0
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.status') = 'success' THEN 1
        WHEN EXTRACT_ARG(s.arg_set_id, 'debug.status') IN ('aborted', 'failed') THEN 0
      END AS success,
      CASE WHEN NOT s.incomplete AND s.dur >= 0 THEN s.dur / 1e6 END AS duration_ms,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.pre_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.tokens_before'),
        (
          SELECT snap.estimated_tokens
          FROM dev_agentprof_context_snapshots AS snap
          WHERE
            snap.capture_id = s.capture_id
            AND snap.ts <= s.ts
          ORDER BY
            snap.ts DESC,
            snap.event_id DESC
          LIMIT 1
        )
      ) AS before_tokens,
      COALESCE(
        EXTRACT_ARG(s.arg_set_id, 'debug.post_tokens'),
        EXTRACT_ARG(s.arg_set_id, 'debug.tokens_after'),
        (
          SELECT snap.estimated_tokens
          FROM dev_agentprof_context_snapshots AS snap
          WHERE
            snap.capture_id = s.capture_id
            AND snap.ts >= s.ts + MAX(s.dur, 0)
          ORDER BY
            snap.ts ASC,
            snap.event_id ASC
          LIMIT 1
        )
      ) AS after_tokens,
      EXTRACT_ARG(s.arg_set_id, 'debug.summary_chars') AS summary_chars,
      EXTRACT_ARG(s.arg_set_id, 'debug.cost_usd') AS cost_usd
    FROM dev_agentprof_slices AS s
    WHERE
      s.kind = 'compaction'
  )
SELECT
  event_id,
  capture_id,
  name,
  ts,
  dur,
  incomplete,
  trigger,
  skipped,
  success,
  duration_ms,
  before_tokens,
  after_tokens,
  CASE
    WHEN before_tokens IS NOT NULL
    AND after_tokens IS NOT NULL THEN before_tokens - after_tokens
  END AS reclaimed_tokens,
  summary_chars,
  cost_usd
FROM base;

-- Per-response prompt cache reuse, lost reusable tokens, and likely loss cause.
-- Partitioned by (capture_id, model, query_source) over responses with both
-- normalized prompt_tokens and cache_read_tokens.
CREATE PERFETTO TABLE dev_agentprof_context_cache AS
WITH
  has_sglang AS (
    SELECT
      EXISTS (
        SELECT 1
        FROM metadata AS md
        WHERE
          md.name = 'trace_attribute.sglang_requests'
      ) AS present
  ),
  effective_compactions AS (
    SELECT s.capture_id, s.ts + s.dur AS end_ts
    FROM dev_agentprof_slices AS s
    WHERE
      s.kind = 'compaction'
      AND NOT s.incomplete
      AND s.dur >= 0
      AND COALESCE(s.name, '') != 'precompute'
      AND COALESCE(EXTRACT_ARG(s.arg_set_id, 'debug.trigger'), '')
      != 'precompute'
      AND NOT COALESCE(
        CASE
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.skipped') IN (1, 'true', '1') THEN 1
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.skipped') IN (0, 'false', '0') THEN 0
        END,
        0
      )
      AND COALESCE(
        CASE
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.success') IN (1, 'true', '1') THEN 1
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.success') IN (0, 'false', '0') THEN 0
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.status') = 'success' THEN 1
          WHEN EXTRACT_ARG(s.arg_set_id, 'debug.status') IN (
            'aborted',
            'failed'
          ) THEN 0
        END,
        1
      )
      != 0
  ),
  ordered AS (
    SELECT
      m.id AS event_id,
      m.capture_id,
      h.root_capture_id,
      m.session,
      COALESCE(m.message_start_ts, m.ts) AS start_ts,
      m.ts + MAX(m.dur, 0) AS end_ts,
      m.provider,
      m.model,
      m.query_source,
      m.request_id,
      m.prompt_tokens,
      m.prompt_tokens_basis,
      m.cache_read_tokens,
      m.cache_write_tokens,
      m.cost_usd,
      m.cost_input_usd,
      m.cost_output_usd,
      m.cost_cache_read_usd,
      m.cost_cache_write_usd
    FROM dev_agentprof_messages AS m
    JOIN dev_agentprof_capture_hierarchy AS h USING (capture_id)
    WHERE
      m.prompt_tokens IS NOT NULL
      AND m.cache_read_tokens IS NOT NULL
  ),
  windowed AS (
    SELECT
      o.*,
      ROW_NUMBER() OVER (
        PARTITION BY
          o.capture_id
        ORDER BY o.start_ts, o.event_id
      ) AS capture_seq,
      ROW_NUMBER() OVER (
        PARTITION BY
          o.capture_id,
          COALESCE(o.model, ''),
          COALESCE(o.query_source, '')
        ORDER BY o.start_ts, o.event_id
      ) AS part_seq,
      MIN(o.model) OVER (
        PARTITION BY
          o.capture_id,
          COALESCE(o.query_source, '')
        ORDER BY o.start_ts, o.event_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS prev_min_model,
      MAX(o.model) OVER (
        PARTITION BY
          o.capture_id,
          COALESCE(o.query_source, '')
        ORDER BY o.start_ts, o.event_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS prev_max_model,
      LAG(o.prompt_tokens) OVER (
        PARTITION BY
          o.capture_id,
          COALESCE(o.model, ''),
          COALESCE(o.query_source, '')
        ORDER BY o.start_ts, o.event_id
      ) AS prev_prompt_tokens,
      LAG(o.end_ts) OVER (
        PARTITION BY
          o.capture_id,
          COALESCE(o.model, ''),
          COALESCE(o.query_source, '')
        ORDER BY o.start_ts, o.event_id
      ) AS prev_end_ts,
      COALESCE(
        MAX(
          COALESCE(o.cache_read_tokens, 0) + COALESCE(o.cache_write_tokens, 0)
        ) OVER (
          PARTITION BY
            o.capture_id,
            COALESCE(o.model, ''),
            COALESCE(o.query_source, '')
          ORDER BY o.start_ts, o.event_id
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
        ),
        0
      )
      > 0 AS prior_cache_seen
    FROM ordered AS o
  ),
  computed AS (
    SELECT
      w.*,
      w.prior_cache_seen
      OR w.cache_read_tokens > 0 AS cache_active,
      w.part_seq = 1
      AND w.model IS NOT NULL
      AND ((w.prev_min_model IS NOT NULL AND w.prev_min_model != w.model)
      OR (w.prev_max_model IS NOT NULL AND w.prev_max_model != w.model)) AS is_model_change,
      CASE
        WHEN w.prev_prompt_tokens IS NOT NULL THEN MIN(
          w.prev_prompt_tokens,
          w.prompt_tokens
        )
      END AS reusable_tokens,
      CASE
        WHEN w.prev_end_ts IS NOT NULL THEN MAX(0, w.start_ts - w.prev_end_ts)
        / 1e6
      END AS idle_gap_ms,
      EXISTS (
        SELECT 1
        FROM effective_compactions AS c
        WHERE
          c.capture_id = w.capture_id
          AND w.prev_end_ts IS NOT NULL
          AND c.end_ts >= w.prev_end_ts
          AND c.end_ts <= w.start_ts
      ) AS had_compaction
    FROM windowed AS w
  ),
  gaps AS (
    SELECT
      c.*,
      CASE
        WHEN c.reusable_tokens IS NOT NULL
        AND c.cache_active THEN MAX(0, c.reusable_tokens - c.cache_read_tokens)
      END AS raw_cache_gap
    FROM computed AS c
  )
SELECT
  g.event_id,
  g.capture_id,
  g.root_capture_id,
  g.session,
  g.start_ts AS ts,
  g.end_ts,
  g.provider,
  g.model,
  g.query_source,
  g.request_id,
  g.prompt_tokens,
  g.prompt_tokens_basis,
  g.cache_read_tokens,
  g.cache_write_tokens,
  g.cost_usd,
  g.cost_input_usd,
  g.cost_output_usd,
  g.cost_cache_read_usd,
  g.cost_cache_write_usd,
  g.prev_prompt_tokens,
  g.reusable_tokens,
  g.raw_cache_gap,
  CASE
    WHEN g.raw_cache_gap IS NULL THEN NULL
    WHEN g.raw_cache_gap > 256 THEN g.raw_cache_gap
    ELSE 0
  END AS lost_tokens,
  MAX(
    0,
    g.prompt_tokens - g.cache_read_tokens
    - COALESCE(
      CASE
        WHEN g.raw_cache_gap IS NULL THEN NULL
        WHEN g.raw_cache_gap > 256 THEN g.raw_cache_gap
        ELSE 0
      END,
      0
    )
  ) AS new_tokens,
  g.idle_gap_ms,
  g.prior_cache_seen,
  CASE
    WHEN g.capture_seq = 1 THEN NULL
    WHEN g.is_model_change THEN 'model_change'
    WHEN g.reusable_tokens IS NULL THEN NULL
    WHEN NOT g.cache_active THEN 'no_cache_seen'
    WHEN g.raw_cache_gap > 256
    AND g.had_compaction THEN 'compaction'
    WHEN g.raw_cache_gap > 256
    AND g.idle_gap_ms >= 300000
    AND NOT hs.present THEN 'idle_gap'
    WHEN g.raw_cache_gap > 256 THEN 'unexplained'
  END AS cache_loss_cause
FROM gaps AS g
CROSS JOIN has_sglang AS hs
ORDER BY
  g.start_ts,
  g.event_id;

-- Context snapshots enriched with root capture, harness, and deterministic
-- link to the matching response in dev_agentprof_context_cache (same event,
-- request_id, or flow from a provider-request event; never matched by time).
CREATE PERFETTO VIEW dev_agentprof_context_observations AS
WITH
  by_request AS (
    SELECT capture_id, request_id, MIN(event_id) AS response_id
    FROM dev_agentprof_context_cache
    WHERE
      request_id IS NOT NULL
      AND request_id != ''
    GROUP BY
      capture_id,
      request_id
  ),
  by_flow AS (
    SELECT f.slice_out AS event_id, c.capture_id, MIN(c.event_id) AS response_id
    FROM dev_agentprof_context_cache AS c
    CROSS JOIN flow AS f ON f.slice_in = c.event_id
    GROUP BY
      f.slice_out,
      c.capture_id
  )
SELECT
  s.*,
  h.root_capture_id,
  r.harness,
  COALESCE(same_resp.event_id, req_resp.response_id, flow_resp.response_id) AS linked_response_id
FROM dev_agentprof_context_snapshots AS s
JOIN dev_agentprof_capture_hierarchy AS h USING (capture_id)
JOIN dev_agentprof_capture_runs AS r USING (capture_id)
LEFT JOIN dev_agentprof_context_cache AS same_resp
  ON s.event_kind = 'assistant-message'
  AND same_resp.event_id = s.event_id
LEFT JOIN by_request AS req_resp
  ON req_resp.capture_id = s.capture_id
  AND req_resp.request_id = s.request_id
LEFT JOIN by_flow AS flow_resp
  ON s.event_kind = 'provider-request'
  AND flow_resp.event_id = s.event_id
  AND flow_resp.capture_id = s.capture_id;

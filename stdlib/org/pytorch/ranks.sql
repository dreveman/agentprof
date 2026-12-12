-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Multi-rank distributed execution statistics, step spans, and 48-bin device
-- activity windows per profiler span.

-- Distinct ranks recorded per profiler span: the debug.Rank values on CPU
-- slices, and the "rank #N" labels that Kineto gives the process of each rank.
CREATE PERFETTO TABLE org_pytorch_debug_ranks(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Recorded rank index.
  rank LONG
)
AS
WITH
  rank_args AS MATERIALIZED (
    SELECT DISTINCT arg_set_id, int_value AS rank
    FROM args
    WHERE
      key = 'debug.Rank'
      AND int_value >= 0
  )
SELECT span_id, rank
FROM (
  SELECT s.span_id, r.rank
  FROM rank_args AS r
  JOIN _org_pytorch_cpu_slices AS s ON s.arg_set_id = r.arg_set_id
  UNION
  SELECT span_id, CAST(substr(process_label, 7) AS INT) AS rank
  FROM org_pytorch_span_processes
  WHERE
    process_label GLOB 'rank #[0-9]*'
)
ORDER BY
  span_id,
  rank;

-- Per-process CPU operator counts, step counts/durations, and active bounds.
CREATE PERFETTO TABLE org_pytorch_rank_cpu_stats(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Process unique ID.
  upid LONG,
  -- Count of cpu_op slices on this rank.
  operator_calls LONG,
  -- Count of ProfilerStep#N slices on this rank.
  step_count LONG,
  -- Summed duration of ProfilerStep#N slices on this rank.
  step_time DURATION,
  -- Earliest CPU activity timestamp on this rank.
  cpu_start TIMESTAMP,
  -- Latest CPU activity end timestamp on this rank.
  cpu_end TIMESTAMP
)
AS
SELECT
  span_id,
  upid,
  sum(CASE WHEN category = 'cpu_op' THEN 1 ELSE 0 END) AS operator_calls,
  sum(
    CASE
      WHEN category = 'user_annotation'
      AND name GLOB 'ProfilerStep#[0-9]*'
      AND substr(name, 14) NOT GLOB '*[^0-9]*' THEN 1
      ELSE 0
    END
  ) AS step_count,
  coalesce(
    sum(
      CASE
        WHEN category = 'user_annotation'
        AND name GLOB 'ProfilerStep#[0-9]*'
        AND substr(name, 14) NOT GLOB '*[^0-9]*' THEN dur
        ELSE 0
      END
    ),
    0
  ) AS step_time,
  min(
    CASE
      WHEN category = 'cpu_op'
      OR (category = 'user_annotation' AND name GLOB 'ProfilerStep#[0-9]*') THEN ts
    END
  ) AS cpu_start,
  max(
    CASE
      WHEN category = 'cpu_op'
      OR (category = 'user_annotation' AND name GLOB 'ProfilerStep#[0-9]*') THEN ts
      + dur
    END
  ) AS cpu_end
FROM _org_pytorch_cpu_slices
GROUP BY
  span_id,
  upid
ORDER BY
  span_id,
  upid;

-- Per-rank step and phase (forward/backward/optimizer) annotations.
CREATE PERFETTO TABLE org_pytorch_rank_step_spans(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Slice ID.
  id LONG,
  -- Process unique ID.
  upid LONG,
  -- Step or phase name.
  name STRING,
  -- Slice start timestamp.
  ts TIMESTAMP,
  -- Slice duration.
  dur DURATION
)
AS
SELECT span_id, id, upid, coalesce(name, 'Step') AS name, ts, dur
FROM _org_pytorch_cpu_slices
WHERE
  category = 'user_annotation'
  AND ((name GLOB 'ProfilerStep#[0-9]*'
  AND substr(name, 14) NOT GLOB '*[^0-9]*')
  OR name IN ('## forward ##', '## backward ##', '## optimizer ##'))
ORDER BY
  span_id,
  upid,
  ts,
  id;

-- Swept active kernel intervals tagged with 48-bin indices, materialized once
-- so org_pytorch_rank_activity_bins does not re-run window functions across
-- same-bin and spanning-bin branches.
CREATE PERFETTO TABLE _org_pytorch_rank_swept_bins AS
WITH
  bounds AS (
    SELECT span_id, min(ts) AS start_ts, max(ts + dur) AS end_ts
    FROM _org_pytorch_gpu_events
    WHERE
      is_kernel
      AND dur > 0
    GROUP BY
      span_id
  ),
  disjoint_segments AS (
    SELECT
      span_id,
      ugpu,
      max(
        ts,
        coalesce(
          max(ts + dur) OVER (
            PARTITION BY
              span_id,
              ugpu
            ORDER BY ts, id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),
          ts
        )
      ) AS ts,
      ts + dur AS end_ts
    FROM _org_pytorch_gpu_events
    WHERE
      is_kernel
      AND dur > 0
  )
SELECT
  s.span_id,
  s.ugpu,
  s.ts,
  s.end_ts,
  b.start_ts,
  b.end_ts AS max_ts,
  max(
    0,
    min(47, CAST((s.ts - b.start_ts) * 48 / (b.end_ts - b.start_ts) AS INT))
  ) AS b0,
  max(
    0,
    min(
      47,
      CAST((s.end_ts - 1 - b.start_ts) * 48 / (b.end_ts - b.start_ts) AS INT)
    )
  ) AS b1
FROM disjoint_segments AS s
JOIN bounds AS b ON b.span_id = s.span_id
WHERE
  s.end_ts > s.ts
  AND b.end_ts > b.start_ts;

-- 48-bin device compute activity series (0..1000 permille) per (span_id, ugpu).
CREATE PERFETTO TABLE org_pytorch_rank_activity_bins(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Bin index (0..47).
  bin LONG,
  -- Busy fraction in permille (0..1000).
  busy_permille LONG
)
AS
WITH RECURSIVE
  bins(n) AS (
    SELECT 0
    UNION ALL
    SELECT n + 1 FROM bins WHERE n < 47
  ),
  same_bin_parts AS (
    SELECT
      span_id,
      ugpu,
      b0 AS bin,
      sum(end_ts - ts) AS dur,
      max(max_ts - start_ts) AS win_dur
    FROM _org_pytorch_rank_swept_bins
    WHERE
      b0 = b1
    GROUP BY
      span_id,
      ugpu,
      b0
  ),
  spanning_segments AS (
    SELECT * FROM _org_pytorch_rank_swept_bins WHERE b1 > b0
  ),
  parts AS (
    SELECT * FROM same_bin_parts
    UNION ALL
    SELECT
      t.span_id,
      t.ugpu,
      bins.n AS bin,
      max(
        0,
        min(t.end_ts, t.start_ts + (t.max_ts - t.start_ts) * (bins.n + 1) / 48)
        - max(t.ts, t.start_ts + (t.max_ts - t.start_ts) * bins.n / 48)
      ) AS dur,
      t.max_ts - t.start_ts AS win_dur
    FROM spanning_segments AS t
    JOIN bins ON bins.n BETWEEN t.b0 AND t.b1
  )
SELECT
  span_id,
  ugpu,
  bin,
  CAST(round(min(1.0, sum(dur) * 48.0 / win_dur) * 1000) AS INT) AS busy_permille
FROM parts
GROUP BY
  span_id,
  ugpu,
  bin
ORDER BY
  span_id,
  ugpu,
  bin;

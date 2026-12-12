-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- ProfilerStep#N markers on the primary step lane for each profiler span.
CREATE PERFETTO TABLE org_pytorch_step_markers(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Slice ID of the ProfilerStep#N annotation.
  id LONG,
  -- Start timestamp of the step marker.
  ts TIMESTAMP,
  -- Slice name (e.g. "ProfilerStep#5").
  name STRING,
  -- Parsed integer step number.
  step_number LONG,
  -- Number of distinct threads with ProfilerStep#N annotations in the span.
  lane_count LONG
)
AS
WITH
  markers AS (
    SELECT
      span_id,
      id,
      ts,
      name,
      track_id,
      CAST(substr(name, 14) AS INT) AS step_number
    FROM _org_pytorch_cpu_slices
    WHERE
      category = 'user_annotation'
      AND name GLOB 'ProfilerStep#[0-9]*'
      AND substr(name, 14) NOT GLOB '*[^0-9]*'
  ),
  lane_counts AS (
    SELECT span_id, count(DISTINCT track_id) AS lane_count
    FROM markers
    GROUP BY
      span_id
  ),
  ranked_lanes AS (
    SELECT
      span_id,
      track_id,
      row_number() OVER (PARTITION BY span_id ORDER BY count(*) DESC, track_id) AS lane_rank
    FROM markers
    GROUP BY
      span_id,
      track_id
  )
SELECT m.span_id, m.id, m.ts, m.name, m.step_number, lc.lane_count
FROM markers AS m
JOIN ranked_lanes AS rl
  ON rl.span_id = m.span_id
  AND rl.track_id = m.track_id
  AND rl.lane_rank = 1
JOIN lane_counts AS lc ON lc.span_id = m.span_id
ORDER BY
  m.span_id,
  m.ts,
  m.id;

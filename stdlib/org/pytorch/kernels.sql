-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- GPU/accelerator kernel aggregations, sample launch args, hardware counters,
-- and CUDA graph topologies per profiler span.

-- Whether a kernel moves data between devices instead of computing. This is the
-- only definition: the UI and the workflows use it through the tables below.
CREATE PERFETTO FUNCTION org_pytorch_is_collective_kernel(
  -- Kernel name.
  name STRING
)
-- 1 for collective and other device-to-device kernels, otherwise 0.
RETURNS LONG
AS
SELECT
  coalesce(
    lower($name) GLOB '*aiter::ar_*'
    OR plain GLOB '*nccl*'
    OR plain GLOB '*rccl*'
    OR plain GLOB '*hccl*'
    OR plain GLOB '*crossdevicereduce*'
    OR plain GLOB '*allreduce*'
    OR plain GLOB '*allgather*'
    OR plain GLOB '*reducescatter*'
    OR plain GLOB '*broadcast*'
    OR plain GLOB '*alltoall*'
    OR plain GLOB '*moea2a*'
    OR plain GLOB '*epdispatch*'
    OR plain GLOB '*epcombine*'
    OR plain GLOB '*semwait*'
    OR plain GLOB '*semnotify*',
    0
  )
FROM (SELECT lower(replace($name, '_', '')) AS plain);

-- Aggregated compute kernels per (span_id, ugpu, name).
CREATE PERFETTO TABLE org_pytorch_kernels(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Demangled or raw kernel name.
  name STRING,
  -- Launch count in the span.
  count LONG,
  -- Summed kernel duration in the span.
  total DURATION,
  -- Mean single-launch duration.
  mean_duration DURATION,
  -- Minimum single-launch duration.
  min_duration DURATION,
  -- Median (P50) single-launch duration.
  p50_duration DURATION,
  -- 90th percentile single-launch duration.
  p90_duration DURATION,
  -- 95th percentile single-launch duration.
  p95_duration DURATION,
  -- 99th percentile single-launch duration.
  p99_duration DURATION,
  -- Maximum single-launch duration.
  max_duration DURATION,
  -- Representative sample gpu_slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION,
  -- Sample slice arg_set_id for launch configuration inspection.
  sample_arg_set_id LONG,
  -- 1 for collective kernels (see org_pytorch_is_collective_kernel).
  is_collective LONG
)
AS
WITH
  aggregated AS (
    SELECT
      span_id,
      ugpu,
      kernel_name AS name,
      count(*) AS count,
      sum(dur) AS total,
      min(dur) AS min_duration,
      CAST(percentile(dur, 50) AS INT) AS p50_duration,
      CAST(percentile(dur, 90) AS INT) AS p90_duration,
      CAST(percentile(dur, 95) AS INT) AS p95_duration,
      CAST(percentile(dur, 99) AS INT) AS p99_duration,
      max(dur) AS max_duration,
      min(id) AS sample_id
    FROM _org_pytorch_gpu_events
    WHERE
      is_kernel
    GROUP BY
      span_id,
      ugpu,
      kernel_name
  )
SELECT
  a.span_id,
  a.ugpu,
  a.name,
  a.count,
  a.total,
  a.total / a.count AS mean_duration,
  a.min_duration,
  a.p50_duration,
  a.p90_duration,
  a.p95_duration,
  a.p99_duration,
  a.max_duration,
  a.sample_id,
  g.ts AS sample_ts,
  g.dur AS sample_duration,
  g.arg_set_id AS sample_arg_set_id,
  org_pytorch_is_collective_kernel(a.name) AS is_collective
FROM aggregated AS a
JOIN gpu_slice AS g ON g.id = a.sample_id
ORDER BY
  a.span_id,
  a.total DESC,
  a.name;

-- Individual compute kernel launch instances per profiler span.
CREATE PERFETTO VIEW org_pytorch_kernel_instances(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Demangled or raw kernel name.
  name STRING,
  -- Kernel gpu_slice ID.
  id LONG,
  -- Launch start timestamp.
  ts TIMESTAMP,
  -- Launch duration.
  dur DURATION
)
AS
SELECT span_id, ugpu, kernel_name AS name, id, ts, dur
FROM _org_pytorch_gpu_events
WHERE
  is_kernel;

-- Launch configuration args and hardware counter values for a specific kernel launch slice.
CREATE PERFETTO FUNCTION org_pytorch_kernel_instance_metrics(
  -- Kernel gpu_slice ID.
  slice_id LONG
)
RETURNS TABLE(
  -- Argument or counter key.
  key STRING,
  -- Stringified argument or counter value.
  value STRING
)
AS
SELECT a.key, a.display_value AS value
FROM gpu_slice AS g
JOIN args AS a ON a.arg_set_id = g.arg_set_id
WHERE
  g.id = $slice_id
  AND a.value_type != 'null'
  AND a.display_value IS NOT NULL
UNION ALL
SELECT t.name AS key, CAST(avg(c.value) AS TEXT) AS value
FROM gpu_slice AS g
JOIN track AS t
  ON t.type = 'gpu_counter'
  AND t.name NOT GLOB '*_pe[0-9]*_[0-9]*_cpu[0-9]*'
JOIN counter AS c ON c.track_id = t.id AND c.ts >= g.ts AND c.ts <= g.ts + g.dur
WHERE
  g.id = $slice_id
GROUP BY
  t.name;

-- Launch configuration args on each kernel's representative sample slice.
CREATE PERFETTO TABLE org_pytorch_kernel_launch_args(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Kernel name.
  name STRING,
  -- Argument key on the sample gpu_slice.
  key STRING,
  -- Stringified argument value.
  value STRING
)
AS
SELECT k.span_id, k.ugpu, k.name, a.key, a.display_value AS value
FROM org_pytorch_kernels AS k
JOIN args AS a ON a.arg_set_id = k.sample_arg_set_id
WHERE
  a.value_type != 'null'
  AND a.display_value IS NOT NULL;

-- Per-kernel hardware counter values sampled within the representative kernel's
-- execution window [sample_ts, sample_ts + sample_duration].
CREATE PERFETTO TABLE org_pytorch_kernel_counters(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Kernel name.
  name STRING,
  -- Counter track name.
  counter_name STRING,
  -- Average sampled counter value across the kernel window.
  value DOUBLE
)
AS
WITH
  gpu_counter_tracks AS MATERIALIZED (
    SELECT id, name FROM track WHERE type = 'gpu_counter'
  ),
  track_bounds AS MATERIALIZED (
    SELECT min(id) AS min_id, max(id) AS max_id
    FROM gpu_counter_tracks
    HAVING
      min_id IS NOT NULL
  ),
  raw_samples AS (
    SELECT k.span_id, k.ugpu, k.name, +c.track_id AS track_id, c.value
    FROM track_bounds AS tb
    CROSS JOIN org_pytorch_kernels AS k
    CROSS JOIN counter AS c
      ON c.ts >= k.sample_ts
      AND c.ts <= k.sample_ts + k.sample_duration
      AND c.track_id >= tb.min_id
      AND c.track_id <= tb.max_id
  )
SELECT r.span_id, r.ugpu, r.name, t.name AS counter_name, avg(r.value) AS value
FROM raw_samples AS r
JOIN gpu_counter_tracks AS t ON t.id = r.track_id
GROUP BY
  r.span_id,
  r.ugpu,
  r.name,
  t.name;

-- CUDA/HIP graph kernel launches per profiler span.
CREATE PERFETTO TABLE org_pytorch_cuda_graph_kernels(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Kernel gpu_slice ID.
  id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Kernel start timestamp.
  ts TIMESTAMP,
  -- Kernel duration.
  dur DURATION,
  -- Kernel name.
  name STRING,
  -- Stream or track ID.
  stream_id LONG,
  -- Graph identifier string.
  graph_id STRING,
  -- Graph node identifier, if recorded.
  node_id LONG,
  -- Predecessor node IDs string, if recorded.
  deps STRING,
  -- Host launch slice ID, if correlated.
  launch_id LONG,
  -- 1 for collective kernels (see org_pytorch_is_collective_kernel).
  is_collective LONG
)
AS
WITH
  graph_launch_links AS (
    SELECT
      k.id AS gpu_id,
      min(rt.id) AS launch_id,
      min(rt.name) AS launch_name,
      min(rt.ts) AS launch_ts
    FROM _org_pytorch_gpu_events AS k
    JOIN flow AS f ON f.slice_in = k.id
    JOIN slice AS rt ON rt.id = f.slice_out
    WHERE
      k.is_kernel
      AND (rt.category IN ('cuda_runtime', 'cuda_driver', 'hip_runtime')
      OR rt.name GLOB '*GraphLaunch*')
    GROUP BY
      k.id
  ),
  candidate_kernels AS (
    SELECT
      k.*,
      coalesce(
        nullif(CAST(extract_arg(k.arg_set_id, 'graph id') AS TEXT), '0'),
        nullif(CAST(extract_arg(k.arg_set_id, 'graph_id') AS TEXT), '0'),
        CASE WHEN gl.launch_name GLOB '*GraphLaunch*' THEN '0' END
      ) AS raw_graph_id,
      gl.launch_id AS graph_launch_id,
      gl.launch_ts AS graph_launch_ts
    FROM _org_pytorch_gpu_events AS k
    LEFT JOIN graph_launch_links AS gl ON gl.gpu_id = k.id
    WHERE
      k.is_kernel
  )
SELECT
  k.span_id,
  k.id,
  k.ugpu,
  k.ts,
  k.dur,
  k.kernel_name AS name,
  coalesce(CAST(extract_arg(k.arg_set_id, 'stream') AS INT), k.track_id) AS stream_id,
  k.raw_graph_id AS graph_id,
  nullif(
    coalesce(
      CAST(extract_arg(k.arg_set_id, 'graph node id') AS INT),
      CAST(extract_arg(k.arg_set_id, 'graph_node_id') AS INT)
    ),
    0
  ) AS node_id,
  coalesce(
    CAST(extract_arg(k.arg_set_id, 'graph_node_deps') AS TEXT),
    CAST(extract_arg(k.arg_set_id, 'predecessor_node_ids') AS TEXT),
    CAST(extract_arg(k.arg_set_id, 'parent_node_ids') AS TEXT)
  ) AS deps,
  k.graph_launch_id AS launch_id,
  org_pytorch_is_collective_kernel(k.kernel_name) AS is_collective
FROM candidate_kernels AS k
WHERE
  k.raw_graph_id IS NOT NULL
ORDER BY
  k.span_id,
  k.ugpu,
  graph_id,
  k.graph_launch_ts,
  k.ts,
  k.id;

-- Launches and kernel time of each CUDA/HIP graph.
CREATE PERFETTO VIEW org_pytorch_cuda_graphs(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Graph ID.
  graph_id STRING,
  -- Recorded launches of the graph.
  launches LONG,
  -- Kernels that all launches ran.
  kernels LONG,
  -- Summed duration of those kernels.
  kernel_time DURATION
)
AS
SELECT
  span_id,
  ugpu,
  graph_id,
  count(DISTINCT launch_id) AS launches,
  count(*) AS kernels,
  sum(dur) AS kernel_time
FROM org_pytorch_cuda_graph_kernels
GROUP BY
  span_id,
  ugpu,
  graph_id;

-- Device-to-device flow edges between compute kernels for CUDA graph DAGs.
CREATE PERFETTO TABLE org_pytorch_cuda_graph_edges(
  -- Predecessor kernel gpu_slice ID.
  pred_id LONG,
  -- Successor kernel gpu_slice ID.
  succ_id LONG
)
AS
SELECT f.slice_out AS pred_id, f.slice_in AS succ_id
FROM flow AS f
JOIN gpu_slice AS g1 ON g1.id = f.slice_out
JOIN gpu_slice AS g2 ON g2.id = f.slice_in
WHERE
  EXISTS (SELECT 1 FROM org_pytorch_cuda_graph_kernels LIMIT 1)
  AND g1.render_stage_category = 2
  AND g2.render_stage_category = 2;

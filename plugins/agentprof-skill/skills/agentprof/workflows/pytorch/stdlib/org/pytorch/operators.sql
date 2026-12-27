-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE slices.self_dur;

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Annotated function regions (user_annotation), CPU operators (cpu_op), and
-- CPU-to-GPU kernel attribution per profiler span.

-- Raw user_annotation slices (excluding ProfilerStep#N markers) materialized
-- before parent lookups so parent joins only run on the small annotation set.
CREATE PERFETTO TABLE _org_pytorch_raw_annotations AS
SELECT *
FROM _org_pytorch_cpu_slices
WHERE
  category = 'user_annotation'
  AND name NOT GLOB 'ProfilerStep#*';

-- Materialized backward markers so _org_pytorch_function_spans does not rescan
-- _org_pytorch_cpu_slices for each annotation row.
CREATE PERFETTO TABLE _org_pytorch_backward_markers AS
SELECT span_id, track_id, ts, dur
FROM _org_pytorch_cpu_slices
WHERE
  name GLOB '*: backward'
  OR name GLOB '*run_backward*';

-- Normalized user_annotation function spans (excluding ProfilerStep#N markers).
CREATE PERFETTO TABLE _org_pytorch_function_spans AS
WITH
  raw_functions AS (
    SELECT
      rf.span_id,
      rf.id,
      coalesce(rf.name, 'Unnamed function') AS name,
      rf.upid,
      rf.track_id,
      rf.thread_name,
      coalesce(
        CASE
          WHEN p1.name GLOB '*_record_function_enter*'
          AND p3.name GLOB '*: __enter__' THEN p3.ts
        END,
        rf.ts
      ) AS ts,
      coalesce(
        CASE
          WHEN p1.name GLOB '*_record_function_enter*'
          AND p3.name GLOB '*: __enter__' THEN p3.dur
        END,
        rf.dur
      ) AS dur
    FROM _org_pytorch_raw_annotations AS rf
    LEFT JOIN _org_pytorch_cpu_slices AS p1 ON p1.id = rf.parent_id
    LEFT JOIN _org_pytorch_cpu_slices AS p2 ON p2.id = p1.parent_id
    LEFT JOIN _org_pytorch_cpu_slices AS p3 ON p3.id = p2.parent_id
  )
SELECT
  r.span_id,
  r.id,
  r.name,
  r.upid,
  r.track_id,
  r.thread_name,
  r.ts,
  r.dur,
  (NOT (coalesce(r.thread_name, '') GLOB '*pt_autograd*')
  AND (lower(r.name) GLOB '*backward*'
  OR EXISTS (
    SELECT 1
    FROM _org_pytorch_backward_markers AS b
    WHERE
      b.span_id = r.span_id
      AND b.track_id = r.track_id
      AND b.ts >= r.ts
      AND b.ts + b.dur <= r.ts + r.dur
  ))) AS include_autograd
FROM raw_functions AS r;

CREATE PERFETTO INDEX _org_pytorch_function_spans_id ON _org_pytorch_function_spans(
  id
);

-- Outermost non-nested intervals per (span_id, name, track_id) with an integer
-- fn_group_id so operator containment joins individual function spans without
-- double-counting recursive same-name calls on the same thread track.
CREATE PERFETTO TABLE _org_pytorch_merged_fn_spans AS
WITH
  ordered AS (
    SELECT
      span_id,
      id,
      name AS function_name,
      upid,
      track_id,
      include_autograd,
      ts,
      dur,
      ts + dur AS end_ts,
      max(ts + dur) OVER (
        PARTITION BY
          span_id,
          name,
          track_id
        ORDER BY ts, id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS prev_max_end
    FROM _org_pytorch_function_spans
  )
SELECT
  dense_rank() OVER (ORDER BY span_id, function_name) AS fn_group_id,
  span_id,
  function_name,
  upid,
  track_id,
  include_autograd,
  ts,
  dur,
  end_ts
FROM ordered
WHERE
  prev_max_end IS NULL
  OR end_ts > prev_max_end
ORDER BY
  fn_group_id,
  ts;

-- Materialized autograd-enabled function spans (empty on inference traces,
-- preventing full scans of cpu_ops / launches when no backward spans exist).
CREATE PERFETTO TABLE _org_pytorch_autograd_fn_spans AS
SELECT * FROM _org_pytorch_merged_fn_spans WHERE include_autograd;

-- Materialized cpu_op slices with self_dur joined once and ordered by ts so
-- range joins use C++ binary search.
CREATE PERFETTO TABLE _org_pytorch_cpu_ops AS
SELECT
  s.span_id,
  s.id,
  coalesce(s.name, 'Unnamed operator') AS name,
  s.upid,
  s.track_id,
  coalesce(s.thread_name, '') GLOB '*pt_autograd*' AS is_autograd,
  s.ts,
  s.dur,
  max(sd.self_dur, 0) AS self,
  sd.self_dur < 0 AS invalid_self
FROM _org_pytorch_cpu_slices AS s
JOIN slice_self_dur AS sd USING (id)
WHERE
  s.category = 'cpu_op'
ORDER BY
  s.ts;

-- Aggregated CPU operators (cpu_op) per profiler span.
CREATE PERFETTO TABLE org_pytorch_operators(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Operator name (e.g. "aten::mm").
  name STRING,
  -- Call count in the span.
  count LONG,
  -- Summed inclusive duration across calls.
  inclusive DURATION,
  -- Summed self duration across calls.
  self DURATION,
  -- Minimum single-call inclusive duration.
  min_duration DURATION,
  -- Median (P50) single-call inclusive duration.
  p50_duration DURATION,
  -- 90th percentile single-call inclusive duration.
  p90_duration DURATION,
  -- 95th percentile single-call inclusive duration.
  p95_duration DURATION,
  -- 99th percentile single-call inclusive duration.
  p99_duration DURATION,
  -- Maximum single-call inclusive duration.
  max_duration DURATION,
  -- Count of slices with negative self_dur before clamping.
  invalid_self LONG,
  -- Representative sample slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION
)
AS
WITH
  aggregated AS (
    SELECT
      span_id,
      name,
      count(*) AS count,
      sum(dur) AS inclusive,
      sum(self) AS self,
      min(dur) AS min_duration,
      CAST(percentile(dur, 50) AS INT) AS p50_duration,
      CAST(percentile(dur, 90) AS INT) AS p90_duration,
      CAST(percentile(dur, 95) AS INT) AS p95_duration,
      CAST(percentile(dur, 99) AS INT) AS p99_duration,
      max(dur) AS max_duration,
      sum(invalid_self) AS invalid_self,
      min(id) AS sample_id
    FROM _org_pytorch_cpu_ops
    GROUP BY
      span_id,
      name
  )
SELECT
  a.span_id,
  a.name,
  a.count,
  a.inclusive,
  a.self,
  a.min_duration,
  a.p50_duration,
  a.p90_duration,
  a.p95_duration,
  a.p99_duration,
  a.max_duration,
  a.invalid_self,
  a.sample_id,
  s.ts AS sample_ts,
  s.dur AS sample_duration
FROM aggregated AS a
JOIN slice AS s ON s.id = a.sample_id
ORDER BY
  a.span_id,
  a.self DESC,
  a.name;

-- Aggregated annotated function regions per profiler span.
CREATE PERFETTO TABLE org_pytorch_functions(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Annotated function name.
  name STRING,
  -- Occurrence count in the span.
  count LONG,
  -- Summed duration in the span.
  total DURATION,
  -- Minimum single-call duration.
  min_duration DURATION,
  -- Median (P50) single-call duration.
  p50_duration DURATION,
  -- 90th percentile single-call duration.
  p90_duration DURATION,
  -- 95th percentile single-call duration.
  p95_duration DURATION,
  -- 99th percentile single-call duration.
  p99_duration DURATION,
  -- Maximum single-call duration.
  max_duration DURATION,
  -- Representative sample slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION
)
AS
WITH
  aggregated AS (
    SELECT
      span_id,
      name,
      count(*) AS count,
      sum(dur) AS total,
      min(dur) AS min_duration,
      CAST(percentile(dur, 50) AS INT) AS p50_duration,
      CAST(percentile(dur, 90) AS INT) AS p90_duration,
      CAST(percentile(dur, 95) AS INT) AS p95_duration,
      CAST(percentile(dur, 99) AS INT) AS p99_duration,
      max(dur) AS max_duration,
      min(id) AS sample_id
    FROM _org_pytorch_function_spans
    GROUP BY
      span_id,
      name
  )
SELECT
  a.span_id,
  a.name,
  a.count,
  a.total,
  a.min_duration,
  a.p50_duration,
  a.p90_duration,
  a.p95_duration,
  a.p99_duration,
  a.max_duration,
  a.sample_id,
  f.ts AS sample_ts,
  f.dur AS sample_duration
FROM aggregated AS a
JOIN _org_pytorch_function_spans AS f
  ON f.id = a.sample_id
  AND +f.span_id = a.span_id
ORDER BY
  a.span_id,
  a.total DESC,
  a.name;

-- Matched (fn_group_id, cpu_op) pairs materialized as a PERFETTO TABLE so
-- org_pytorch_function_operators pushes GROUP BY (fn_group_id, name) into C++
-- hash aggregation instead of SQLite B-tree sorting.
CREATE PERFETTO TABLE _org_pytorch_same_track_fn_ops AS
SELECT f.fn_group_id, op.id, op.name, op.dur, op.self, op.invalid_self
FROM _org_pytorch_merged_fn_spans AS f
JOIN _org_pytorch_cpu_ops AS op ON op.ts >= f.ts AND op.ts <= f.end_ts
WHERE
  op.span_id = f.span_id
  AND op.track_id = f.track_id
  AND op.ts + op.dur <= f.end_ts;

CREATE PERFETTO TABLE _org_pytorch_all_fn_ops AS
SELECT fn_group_id, id, name, dur, self, invalid_self
FROM _org_pytorch_same_track_fn_ops
UNION ALL
SELECT f.fn_group_id, op.id, op.name, op.dur, op.self, op.invalid_self
FROM _org_pytorch_autograd_fn_spans AS f
JOIN _org_pytorch_cpu_ops AS op ON op.ts >= f.ts AND op.ts <= f.end_ts
WHERE
  op.span_id = f.span_id
  AND op.upid = f.upid
  AND op.track_id != f.track_id
  AND op.is_autograd
  AND op.ts + op.dur <= f.end_ts
  AND NOT EXISTS (
    SELECT 1
    FROM _org_pytorch_same_track_fn_ops AS st
    WHERE
      st.fn_group_id = f.fn_group_id
      AND st.id = op.id
  )
GROUP BY
  f.fn_group_id,
  op.id;

-- CPU operators nested inside each annotated function region, using C++
-- GROUP BY pushdown on _org_pytorch_all_fn_ops.
CREATE PERFETTO TABLE org_pytorch_function_operators(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Enclosing annotated function name.
  function_name STRING,
  -- Operator name.
  name STRING,
  -- Call count within the function.
  count LONG,
  -- Summed inclusive duration within the function.
  inclusive DURATION,
  -- Summed self duration within the function.
  self DURATION,
  -- Minimum single-call inclusive duration within the function.
  min_duration DURATION,
  -- Median (P50) single-call inclusive duration within the function.
  p50_duration DURATION,
  -- 90th percentile single-call inclusive duration within the function.
  p90_duration DURATION,
  -- 95th percentile single-call inclusive duration within the function.
  p95_duration DURATION,
  -- 99th percentile single-call inclusive duration within the function.
  p99_duration DURATION,
  -- Maximum single-call inclusive duration within the function.
  max_duration DURATION,
  -- Count of slices with negative self_dur before clamping.
  invalid_self LONG,
  -- Representative sample slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION
)
AS
WITH
  fn_groups AS (
    SELECT DISTINCT fn_group_id, span_id, function_name
    FROM _org_pytorch_merged_fn_spans
  ),
  combined AS (
    SELECT
      fn_group_id,
      name,
      count(*) AS count,
      sum(dur) AS inclusive,
      sum(self) AS self,
      min(dur) AS min_duration,
      CAST(percentile(dur, 50) AS INT) AS p50_duration,
      CAST(percentile(dur, 90) AS INT) AS p90_duration,
      CAST(percentile(dur, 95) AS INT) AS p95_duration,
      CAST(percentile(dur, 99) AS INT) AS p99_duration,
      max(dur) AS max_duration,
      sum(invalid_self) AS invalid_self,
      min(id) AS sample_id
    FROM _org_pytorch_all_fn_ops
    GROUP BY
      fn_group_id,
      name
  )
SELECT
  fg.span_id,
  fg.function_name,
  a.name,
  a.count,
  a.inclusive,
  a.self,
  a.min_duration,
  a.p50_duration,
  a.p90_duration,
  a.p95_duration,
  a.p99_duration,
  a.max_duration,
  a.invalid_self,
  a.sample_id,
  s.ts AS sample_ts,
  s.dur AS sample_duration
FROM combined AS a
JOIN fn_groups AS fg ON fg.fn_group_id = a.fn_group_id
JOIN slice AS s ON s.id = a.sample_id
ORDER BY
  fg.span_id,
  fg.function_name,
  a.self DESC,
  a.name;

-- Host-to-GPU flow links for correlating GPU slices to their launching CPU
-- runtime slice.
CREATE PERFETTO TABLE _org_pytorch_host_links AS
SELECT
  rt.span_id,
  f.slice_in AS gpu_id,
  rt.id AS launch_id,
  rt.parent_id,
  rt.track_id,
  rt.ts AS launch_ts,
  rt.dur AS launch_dur,
  rt.upid,
  coalesce(rt.thread_name, '') GLOB '*pt_autograd*' AS is_autograd
FROM _org_pytorch_cpu_slices AS rt
JOIN flow AS f ON f.slice_out = rt.id;

CREATE PERFETTO INDEX _org_pytorch_host_links_gpu ON _org_pytorch_host_links(
  gpu_id
);

-- Distinct host launch slices (1 row per launch_id instead of 1 row per flow
-- edge), ordered by launch_ts so function interval containment uses C++
-- binary search.
CREATE PERFETTO TABLE _org_pytorch_distinct_launches AS
SELECT
  span_id,
  launch_id,
  parent_id,
  upid,
  track_id,
  is_autograd,
  launch_ts,
  launch_dur
FROM _org_pytorch_host_links
GROUP BY
  span_id,
  launch_id
ORDER BY
  launch_ts;

-- Shared kernel launch links built once by scanning _org_pytorch_gpu_events
-- and looking up _org_pytorch_host_links via its gpu_id index, preserving
-- every (span_id, launch_id, parent_id, gpu_id).
CREATE PERFETTO TABLE _org_pytorch_kernel_launch_links AS
SELECT
  l.span_id,
  l.launch_id,
  l.parent_id,
  k.id AS gpu_id,
  min(k.kernel_name) AS name,
  max(k.dur) AS gpu_dur
FROM _org_pytorch_gpu_events AS k
JOIN _org_pytorch_host_links AS l ON l.gpu_id = k.id
WHERE
  k.is_kernel
  AND +l.span_id = k.span_id
GROUP BY
  l.span_id,
  l.launch_id,
  l.parent_id,
  k.id;

CREATE PERFETTO INDEX _org_pytorch_kernel_launch_links_parent ON _org_pytorch_kernel_launch_links(
  parent_id
);

-- Distinct (span_id, fn_group_id, launch_id) mapping materialized and indexed on
-- launch_id so org_pytorch_function_kernels scans _org_pytorch_kernel_launch_links
-- once without building an automatic B-tree.
CREATE PERFETTO TABLE _org_pytorch_fn_launches AS
SELECT DISTINCT f.span_id, f.fn_group_id, dl.launch_id
FROM _org_pytorch_merged_fn_spans AS f
JOIN _org_pytorch_distinct_launches AS dl
  ON dl.launch_ts >= f.ts
  AND dl.launch_ts <= f.end_ts
WHERE
  dl.span_id = f.span_id
  AND dl.track_id = f.track_id
  AND dl.launch_ts + dl.launch_dur <= f.end_ts
UNION
SELECT DISTINCT f.span_id, f.fn_group_id, dl.launch_id
FROM _org_pytorch_autograd_fn_spans AS f
JOIN _org_pytorch_distinct_launches AS dl
  ON dl.launch_ts >= f.ts
  AND dl.launch_ts <= f.end_ts
WHERE
  dl.span_id = f.span_id
  AND dl.upid = f.upid
  AND dl.is_autograd
  AND dl.launch_ts + dl.launch_dur <= f.end_ts;

CREATE PERFETTO INDEX _org_pytorch_fn_launches_launch ON _org_pytorch_fn_launches(
  launch_id
);

-- Deduplicated (fn_group_id, gpu_id) kernel rows materialized so C++ GROUP BY
-- pushdown aggregates (fn_group_id, name) without a SQLite B-tree.
CREATE PERFETTO TABLE _org_pytorch_fast_fn_kernels AS
SELECT
  fl.fn_group_id,
  kl.gpu_id,
  min(kl.name) AS name,
  max(kl.gpu_dur) AS gpu_dur
FROM _org_pytorch_kernel_launch_links AS kl
CROSS JOIN _org_pytorch_fn_launches AS fl
  ON fl.launch_id = kl.launch_id
  AND +fl.span_id = kl.span_id
GROUP BY
  fl.fn_group_id,
  kl.gpu_id;

-- GPU kernels launched within each annotated function region.
CREATE PERFETTO TABLE org_pytorch_function_kernels(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Enclosing annotated function name.
  function_name STRING,
  -- Kernel name.
  name STRING,
  -- Launch count attributed to this function.
  count LONG,
  -- Summed kernel duration attributed to this function.
  total DURATION,
  -- Minimum single-launch duration attributed to this function.
  min_duration DURATION,
  -- Median (P50) single-launch duration attributed to this function.
  p50_duration DURATION,
  -- 90th percentile single-launch duration attributed to this function.
  p90_duration DURATION,
  -- 95th percentile single-launch duration attributed to this function.
  p95_duration DURATION,
  -- 99th percentile single-launch duration attributed to this function.
  p99_duration DURATION,
  -- Maximum single-launch duration attributed to this function.
  max_duration DURATION,
  -- Representative sample gpu_slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION
)
AS
WITH
  fn_groups AS (
    SELECT DISTINCT fn_group_id, span_id, function_name
    FROM _org_pytorch_merged_fn_spans
  ),
  by_fn_group AS (
    SELECT
      fn_group_id,
      name,
      count(*) AS count,
      sum(gpu_dur) AS total,
      min(gpu_dur) AS min_duration,
      CAST(percentile(gpu_dur, 50) AS INT) AS p50_duration,
      CAST(percentile(gpu_dur, 90) AS INT) AS p90_duration,
      CAST(percentile(gpu_dur, 95) AS INT) AS p95_duration,
      CAST(percentile(gpu_dur, 99) AS INT) AS p99_duration,
      max(gpu_dur) AS max_duration,
      min(gpu_id) AS sample_id
    FROM _org_pytorch_fast_fn_kernels
    GROUP BY
      fn_group_id,
      name
  )
SELECT
  fg.span_id,
  fg.function_name,
  b.name,
  b.count,
  b.total,
  b.min_duration,
  b.p50_duration,
  b.p90_duration,
  b.p95_duration,
  b.p99_duration,
  b.max_duration,
  b.sample_id,
  g.ts AS sample_ts,
  g.dur AS sample_duration
FROM by_fn_group AS b
JOIN fn_groups AS fg ON fg.fn_group_id = b.fn_group_id
JOIN gpu_slice AS g ON g.id = b.sample_id
ORDER BY
  fg.span_id,
  fg.function_name,
  b.total DESC,
  b.name;

-- Distinct parent slice IDs of host launches and their 4-level ancestor chain
-- (keeping only parent chains with at least one cpu_op ancestor), materialized
-- and indexed on (parent_id).
CREATE PERFETTO TABLE _org_pytorch_launch_parent_chain AS
WITH
  launch_parents AS (
    SELECT DISTINCT span_id, parent_id
    FROM _org_pytorch_distinct_launches
    WHERE
      parent_id IS NOT NULL
  )
SELECT
  lp.span_id,
  lp.parent_id,
  p1.name AS op1_name,
  p1.category AS op1_cat,
  p2.name AS op2_name,
  p2.category AS op2_cat,
  p3.name AS op3_name,
  p3.category AS op3_cat,
  p4.name AS op4_name,
  p4.category AS op4_cat
FROM launch_parents AS lp
JOIN _org_pytorch_cpu_slices AS p1
  ON p1.id = lp.parent_id
  AND +p1.span_id = lp.span_id
LEFT JOIN _org_pytorch_cpu_slices AS p2
  ON p2.id = p1.parent_id
  AND +p2.span_id = lp.span_id
LEFT JOIN _org_pytorch_cpu_slices AS p3
  ON p3.id = p2.parent_id
  AND +p3.span_id = lp.span_id
LEFT JOIN _org_pytorch_cpu_slices AS p4
  ON p4.id = p3.parent_id
  AND +p4.span_id = lp.span_id
WHERE
  p1.category = 'cpu_op'
  OR p2.category = 'cpu_op'
  OR p3.category = 'cpu_op'
  OR p4.category = 'cpu_op';

CREATE PERFETTO INDEX _org_pytorch_launch_parent_chain_idx ON _org_pytorch_launch_parent_chain(
  parent_id
);

-- Unpivoted distinct (span_id, parent_id, operator_name) ancestor mapping so
-- each launching parent attributes to its enclosing cpu_op ancestors without
-- dropping multi-parent GPU kernels.
CREATE PERFETTO TABLE _org_pytorch_parent_operators AS
SELECT DISTINCT
  span_id,
  parent_id,
  coalesce(op_name, 'Unnamed operator') AS operator_name
FROM (
  SELECT span_id, parent_id, op1_name AS op_name
  FROM _org_pytorch_launch_parent_chain
  WHERE
    op1_cat = 'cpu_op'
  UNION ALL
  SELECT span_id, parent_id, op2_name AS op_name
  FROM _org_pytorch_launch_parent_chain
  WHERE
    op2_cat = 'cpu_op'
  UNION ALL
  SELECT span_id, parent_id, op3_name AS op_name
  FROM _org_pytorch_launch_parent_chain
  WHERE
    op3_cat = 'cpu_op'
  UNION ALL
  SELECT span_id, parent_id, op4_name AS op_name
  FROM _org_pytorch_launch_parent_chain
  WHERE
    op4_cat = 'cpu_op'
);

CREATE PERFETTO INDEX _org_pytorch_parent_operators_idx ON _org_pytorch_parent_operators(
  parent_id
);

-- Deduplicated (span_id, operator_name, gpu_id) kernel rows materialized so
-- C++ GROUP BY pushdown aggregates (span_id, operator_name, name).
CREATE PERFETTO TABLE _org_pytorch_parent_kernel_chains AS
SELECT
  kl.span_id,
  po.operator_name,
  kl.gpu_id,
  min(kl.name) AS name,
  max(kl.gpu_dur) AS gpu_dur
FROM _org_pytorch_kernel_launch_links AS kl
JOIN _org_pytorch_parent_operators AS po
  ON po.parent_id = kl.parent_id
  AND +po.span_id = kl.span_id
WHERE
  kl.parent_id IS NOT NULL
GROUP BY
  kl.span_id,
  po.operator_name,
  kl.gpu_id;

-- GPU kernels launched by each CPU operator (up to 4 parent levels), using C++
-- GROUP BY pushdown on _org_pytorch_parent_kernel_chains.
CREATE PERFETTO TABLE org_pytorch_operator_kernels(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Launching CPU operator name.
  operator_name STRING,
  -- Kernel name.
  name STRING,
  -- Launch count attributed to this operator.
  count LONG,
  -- Summed kernel duration attributed to this operator.
  total DURATION,
  -- Minimum single-launch duration attributed to this operator.
  min_duration DURATION,
  -- Median (P50) single-launch duration attributed to this operator.
  p50_duration DURATION,
  -- 90th percentile single-launch duration attributed to this operator.
  p90_duration DURATION,
  -- 95th percentile single-launch duration attributed to this operator.
  p95_duration DURATION,
  -- 99th percentile single-launch duration attributed to this operator.
  p99_duration DURATION,
  -- Maximum single-launch duration attributed to this operator.
  max_duration DURATION,
  -- Representative sample gpu_slice ID.
  sample_id LONG,
  -- Sample slice start timestamp.
  sample_ts TIMESTAMP,
  -- Sample slice duration.
  sample_duration DURATION
)
AS
WITH
  aggregated AS (
    SELECT
      span_id,
      operator_name,
      name,
      count(*) AS count,
      sum(gpu_dur) AS total,
      min(gpu_dur) AS min_duration,
      CAST(percentile(gpu_dur, 50) AS INT) AS p50_duration,
      CAST(percentile(gpu_dur, 90) AS INT) AS p90_duration,
      CAST(percentile(gpu_dur, 95) AS INT) AS p95_duration,
      CAST(percentile(gpu_dur, 99) AS INT) AS p99_duration,
      max(gpu_dur) AS max_duration,
      min(gpu_id) AS sample_id
    FROM _org_pytorch_parent_kernel_chains
    GROUP BY
      span_id,
      operator_name,
      name
  )
SELECT
  a.span_id,
  a.operator_name,
  a.name,
  a.count,
  a.total,
  a.min_duration,
  a.p50_duration,
  a.p90_duration,
  a.p95_duration,
  a.p99_duration,
  a.max_duration,
  a.sample_id,
  g.ts AS sample_ts,
  g.dur AS sample_duration
FROM aggregated AS a
JOIN gpu_slice AS g ON g.id = a.sample_id
ORDER BY
  a.span_id,
  a.operator_name,
  a.total DESC,
  a.name;

-- How much of the kernel time in each span was launched by operators. The rest
-- was launched outside of any operator, for example by a CUDA/HIP graph replay,
-- and is missing from org_pytorch_operator_kernels.
CREATE PERFETTO VIEW org_pytorch_operator_kernel_coverage(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Summed duration of all kernels.
  kernel_time DURATION,
  -- Summed duration of the kernels that an operator launched, each counted once.
  operator_kernel_time DURATION
)
AS
WITH
  launched AS (
    -- A kernel is here once for each operator around its launch.
    SELECT span_id, gpu_id, max(gpu_dur) AS dur
    FROM _org_pytorch_parent_kernel_chains
    GROUP BY
      span_id,
      gpu_id
  )
SELECT
  s.span_id,
  s.kernel_time,
  coalesce(
    (SELECT sum(l.dur) FROM launched AS l WHERE l.span_id = s.span_id),
    0
  ) AS operator_kernel_time
FROM org_pytorch_span_stats AS s;

-- Individual CPU operator call instances per profiler span.
CREATE PERFETTO VIEW org_pytorch_operator_instances(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Operator name.
  name STRING,
  -- Operator slice ID.
  id LONG,
  -- Call start timestamp.
  ts TIMESTAMP,
  -- Call inclusive duration.
  dur DURATION,
  -- Call self duration.
  self DURATION
)
AS
SELECT span_id, name, id, ts, dur, self FROM _org_pytorch_cpu_ops;

-- Individual annotated function call instances per profiler span.
CREATE PERFETTO VIEW org_pytorch_function_instances(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Annotated function name.
  name STRING,
  -- Function slice ID.
  id LONG,
  -- Call start timestamp.
  ts TIMESTAMP,
  -- Call duration.
  dur DURATION
)
AS
SELECT span_id, name, id, ts, dur FROM _org_pytorch_function_spans;

-- Sample execution waterfall events (nested functions, operators, and launched
-- GPU kernels) within a representative function or operator slice window.
CREATE PERFETTO FUNCTION org_pytorch_sample_waterfall(
  -- 1 when inspecting a sample operator slice, 0 when inspecting a function.
  is_operator LONG,
  -- Representative sample slice ID.
  sample_id LONG,
  -- 1 to include pt_autograd thread slices in the window, 0 otherwise.
  include_autograd LONG,
  -- Sample window start timestamp.
  sample_ts TIMESTAMP,
  -- Sample window duration.
  sample_dur DURATION
)
RETURNS TABLE(
  -- Event kind ("function", "operator", or "kernel").
  kind STRING,
  -- Slice or gpu_slice ID.
  id LONG,
  -- Event display name.
  name STRING,
  -- Event start timestamp.
  ts TIMESTAMP,
  -- Event duration.
  dur DURATION,
  -- Display nesting depth.
  depth LONG,
  -- Enclosing operator slice ID for kernel rows, NULL for host rows.
  parent_op_id LONG,
  -- Total host events before the 24-row display cap.
  total_events LONG
)
AS
WITH
  target AS MATERIALIZED (
    SELECT s.span_id, s.track_id, s.upid
    FROM _org_pytorch_cpu_slices AS s
    WHERE
      s.id = $sample_id
    LIMIT 1
  ),
  window_slices AS MATERIALIZED (
    SELECT
      s.id,
      s.parent_id,
      s.track_id,
      s.category,
      coalesce(s.name, 'Unnamed') AS name,
      s.ts,
      s.dur
    FROM target AS t
    CROSS JOIN _org_pytorch_cpu_slices AS s
      ON s.ts >= $sample_ts
      AND s.ts <= $sample_ts + $sample_dur
    WHERE
      s.span_id = t.span_id
      AND s.upid = t.upid
      AND s.ts + s.dur <= $sample_ts + $sample_dur
      AND (s.track_id = t.track_id
      OR ($include_autograd = 1
      AND coalesce(s.thread_name, '') GLOB '*pt_autograd*'))
  ),
  cpu_op_count AS MATERIALIZED (
    SELECT count(*) AS cnt FROM window_slices WHERE category = 'cpu_op'
  ),
  all_host_events AS MATERIALIZED (
    SELECT
      CASE
        WHEN w.category = 'user_annotation' THEN 'function'
        ELSE 'operator'
      END AS kind,
      w.id AS id,
      w.track_id AS track_id,
      w.name AS name,
      w.ts AS ts,
      w.dur AS dur,
      1
      + (
        SELECT count(*)
        FROM _org_pytorch_cpu_slices AS p
        WHERE
          p.id = w.parent_id
          AND p.category = 'cpu_op'
          AND p.id != $sample_id
      ) AS depth
    FROM window_slices AS w, cpu_op_count AS c
    WHERE
      w.id != $sample_id
      AND ((w.category = 'user_annotation' AND w.name NOT GLOB 'ProfilerStep#*')
      OR (w.category = 'cpu_op'
      AND ($is_operator = 1
      OR c.cnt <= 24
      OR NOT EXISTS (
        SELECT 1
        FROM _org_pytorch_cpu_slices AS p
        WHERE
          p.id = w.parent_id
          AND p.category = 'cpu_op'
      ))))
  ),
  host_events AS MATERIALIZED (
    SELECT kind, id, track_id, name, ts, dur, depth, NULL AS parent_op_id
    FROM all_host_events
    ORDER BY
      ts,
      id
  ),
  rt_launches AS MATERIALIZED (
    SELECT
      rt.id,
      rt.track_id,
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM all_host_events AS h
          WHERE
            h.id = p3.id
            AND h.kind = 'operator'
        ) THEN p3.id
        WHEN EXISTS (
          SELECT 1
          FROM all_host_events AS h
          WHERE
            h.id = p2.id
            AND h.kind = 'operator'
        ) THEN p2.id
        WHEN EXISTS (
          SELECT 1
          FROM all_host_events AS h
          WHERE
            h.id = p1.id
            AND h.kind = 'operator'
        ) THEN p1.id
        ELSE (
          SELECT max(h.id)
          FROM all_host_events AS h
          WHERE
            h.kind = 'operator'
            AND h.track_id = rt.track_id
            AND rt.ts >= h.ts
            AND rt.ts + rt.dur <= h.ts + h.dur
        )
      END AS parent_op_id
    FROM window_slices AS rt
    LEFT JOIN _org_pytorch_cpu_slices AS p1 ON p1.id = rt.parent_id
    LEFT JOIN _org_pytorch_cpu_slices AS p2 ON p2.id = p1.parent_id
    LEFT JOIN _org_pytorch_cpu_slices AS p3 ON p3.id = p2.parent_id
    WHERE
      rt.category NOT IN ('cpu_op', 'user_annotation', 'python_function')
  ),
  kernel_events AS (
    SELECT
      'kernel' AS kind,
      g.id AS id,
      rt.track_id AS track_id,
      coalesce(
        extract_arg(g.arg_set_id, 'kernel_demangled_name'),
        extract_arg(g.arg_set_id, 'kernel_name'),
        g.name,
        'Unnamed compute activity'
      ) AS name,
      min(g.ts) AS ts,
      max(g.dur) AS dur,
      2 AS depth,
      max(rt.parent_op_id) AS parent_op_id
    FROM rt_launches AS rt
    JOIN flow AS f ON f.slice_out = rt.id
    JOIN gpu_slice AS g ON g.id = f.slice_in
    WHERE
      ($is_operator = 1 OR rt.parent_op_id IS NOT NULL)
      AND g.dur >= 0
      AND g.render_stage_category = 2
    GROUP BY
      g.id
    ORDER BY
      ts,
      id
    LIMIT 64
  ),
  combined AS (
    SELECT kind, id, name, ts, dur, depth, parent_op_id FROM host_events
    UNION ALL
    SELECT kind, id, name, ts, dur, depth, parent_op_id FROM kernel_events
  )
SELECT
  kind,
  id,
  name,
  ts,
  dur,
  depth,
  parent_op_id,
  (SELECT count(*) FROM all_host_events) AS total_events
FROM combined
ORDER BY
  ts,
  kind DESC,
  id;

-- Recording-level annotated function timeline and function-vs-kernel overlap
-- breakdown for a profiler span.
CREATE PERFETTO FUNCTION org_pytorch_recording_waterfall(
  -- Grouped profiler span ID.
  target_span_id LONG
)
RETURNS TABLE(
  -- Row discriminator ("function" or "activity").
  row_kind STRING,
  -- Function name for "function" rows, empty string for "activity".
  name STRING,
  -- Start timestamp for "function" rows, or functions_only duration for "activity".
  ts LONG,
  -- Duration for "function" rows, or kernels_only duration for "activity".
  dur LONG,
  -- Nesting depth for "function" rows.
  depth LONG,
  -- Function-and-kernel overlap duration for "activity" row.
  overlap LONG
)
AS
WITH
  primary_member AS MATERIALIZED (
    SELECT span_id, upid, ts AS start_ts, ts + dur AS end_ts
    FROM org_pytorch_span_members
    WHERE
      span_id = $target_span_id
    ORDER BY
      ts,
      id
    LIMIT 1
  ),
  raw_functions AS MATERIALIZED (
    SELECT f.id, f.name, f.track_id, f.ts, f.dur
    FROM _org_pytorch_function_spans AS f
    JOIN primary_member AS pm ON pm.span_id = f.span_id AND pm.upid = f.upid
    WHERE
      f.ts >= pm.start_ts
      AND f.ts < pm.end_ts
  ),
  -- Functions on a track are properly nested, so depth is the number of open
  -- functions. Sweep the edges instead of comparing every pair of functions.
  fn_edges AS (
    SELECT
      id,
      name,
      track_id,
      ts,
      dur,
      ts AS edge_ts,
      1 AS edge_order,
      1 AS delta
    FROM raw_functions
    UNION ALL
    -- Close before opening at the same timestamp, except for empty functions,
    -- which must close after they open.
    SELECT
      id,
      name,
      track_id,
      ts,
      dur,
      ts + dur AS edge_ts,
      iif(dur > 0, 0, 2) AS edge_order,
      -1 AS delta
    FROM raw_functions
  ),
  fn_depths AS (
    SELECT
      id,
      name,
      ts,
      dur,
      delta,
      sum(delta) OVER (
        PARTITION BY
          track_id
        ORDER BY edge_ts, edge_order, dur DESC, id
        ROWS UNBOUNDED PRECEDING
      ) AS depth
    FROM fn_edges
  ),
  fn_events AS MATERIALIZED (
    SELECT id, name, ts, dur, depth FROM fn_depths WHERE delta = 1
  ),
  span_kernels AS MATERIALIZED (
    SELECT
      max(g.ts, pm.start_ts) AS start_ts,
      min(g.ts + g.dur, pm.end_ts) AS end_ts
    FROM primary_member AS pm
    JOIN _org_pytorch_gpu_events AS g ON g.span_id = pm.span_id AND g.is_kernel
    WHERE
      g.upid = pm.upid
      AND g.dur > 0
      AND g.ts + g.dur > pm.start_ts
      AND g.ts < pm.end_ts
  ),
  activity_edges AS (
    SELECT max(f.ts, pm.start_ts) AS ts, 1 AS df, 0 AS dk
    FROM fn_events AS f
    CROSS JOIN primary_member AS pm
    WHERE
      f.dur > 0
      AND f.ts + f.dur > pm.start_ts
      AND f.ts < pm.end_ts
    UNION ALL
    SELECT min(f.ts + f.dur, pm.end_ts) AS ts, -1 AS df, 0 AS dk
    FROM fn_events AS f
    CROSS JOIN primary_member AS pm
    WHERE
      f.dur > 0
      AND f.ts + f.dur > pm.start_ts
      AND f.ts < pm.end_ts
    UNION ALL
    SELECT start_ts AS ts, 0 AS df, 1 AS dk FROM span_kernels
    UNION ALL
    SELECT end_ts AS ts, 0 AS df, -1 AS dk FROM span_kernels
  ),
  net_edges AS (
    SELECT ts, sum(df) AS df, sum(dk) AS dk FROM activity_edges GROUP BY ts
  ),
  swept AS (
    SELECT
      ts,
      coalesce(lead(ts) OVER (ORDER BY ts) - ts, 0) AS seg_dur,
      sum(df) OVER (ORDER BY ts) AS active_fn,
      sum(dk) OVER (ORDER BY ts) AS active_kernel
    FROM net_edges
  ),
  activity_totals AS (
    SELECT
      coalesce(
        sum(
          CASE WHEN active_fn > 0 AND active_kernel <= 0 THEN seg_dur ELSE 0 END
        ),
        0
      ) AS functions_only,
      coalesce(
        sum(
          CASE WHEN active_fn <= 0 AND active_kernel > 0 THEN seg_dur ELSE 0 END
        ),
        0
      ) AS kernels_only,
      coalesce(
        sum(
          CASE WHEN active_fn > 0 AND active_kernel > 0 THEN seg_dur ELSE 0 END
        ),
        0
      ) AS overlap
    FROM swept
  )
SELECT 'function' AS row_kind, name, ts, dur, depth, 0 AS overlap FROM fn_events
UNION ALL
SELECT
  'activity' AS row_kind,
  '' AS name,
  functions_only AS ts,
  kernels_only AS dur,
  0 AS depth,
  overlap
FROM activity_totals
WHERE
  EXISTS (SELECT 1 FROM primary_member)
ORDER BY
  row_kind DESC,
  ts;

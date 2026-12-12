-- SPDX-License-Identifier: Apache-2.0

-- PyTorch Profiler recording spans, multi-rank span grouping, execution
-- context, and shared span-scoped CPU/GPU slice tables used by all
-- org.pytorch.* modules.

-- All slices recorded on a "PyTorch Workload" track or child track ("PyTorch Workload -> Spans").
CREATE PERFETTO TABLE _org_pytorch_workload_slices AS
WITH
  workload_tracks AS (
    SELECT
      t.id AS track_id,
      t.name AS track_name,
      coalesce(t.machine_id, coalesce(parent.machine_id, 0)) AS machine_id,
      coalesce(
        extract_arg(t.dimension_arg_set_id, 'custom_dimension.span_index'),
        extract_arg(t.dimension_arg_set_id, 'custom_dimension.iteration')
      ) AS track_span_index
    FROM track AS t
    LEFT JOIN track AS parent ON parent.id = t.parent_id
    WHERE
      t.name = 'PyTorch Workload'
      OR parent.name = 'PyTorch Workload'
  )
SELECT
  s.id,
  s.ts,
  s.dur,
  coalesce(s.name, 'PyTorch Workload') AS name,
  wt.track_name,
  s.arg_set_id,
  wt.machine_id,
  CAST(coalesce(
    wt.track_span_index,
    extract_arg(s.arg_set_id, 'debug.span_index'),
    extract_arg(s.arg_set_id, 'debug.span_iteration'),
    extract_arg(s.arg_set_id, 'debug.iteration')
  ) AS INT) AS explicit_index,
  row_number() OVER (PARTITION BY wt.machine_id ORDER BY s.ts, s.id) - 1 AS ordinal_index
FROM workload_tracks AS wt
JOIN slice AS s ON s.track_id = wt.track_id;

-- Raw Profile and Workload span slices before multi-rank grouping.
CREATE PERFETTO TABLE org_pytorch_raw_spans(
  -- Slice ID of the span.
  id LONG,
  -- Start timestamp of the span.
  ts TIMESTAMP,
  -- Duration of the span.
  dur DURATION,
  -- Span kind or display name ("Profile" or "Workload").
  name STRING,
  -- Process unique ID that recorded the span (0 for workload-only spans).
  upid LONG,
  -- Machine ID of the recording process/track (0 for default machine).
  machine_id LONG,
  -- Optional explicit span index recorded on the track or slice args.
  span_index LONG
)
AS
WITH
  span_tracks AS (
    SELECT
      t.id AS track_id,
      pt.upid,
      coalesce(t.machine_id, coalesce(parent.machine_id, 0)) AS machine_id,
      coalesce(
        extract_arg(t.dimension_arg_set_id, 'custom_dimension.span_index'),
        extract_arg(t.dimension_arg_set_id, 'custom_dimension.iteration')
      ) AS track_span_index
    FROM track AS t
    LEFT JOIN track AS parent ON parent.id = t.parent_id
    JOIN process_track AS pt ON pt.id = t.id
    WHERE
      (t.name = 'Spans' AND parent.name = 'PyTorch Profiler')
      OR t.name = 'PyTorch Profiler'
  ),
  raw_profiler_spans AS (
    SELECT
      s.id,
      s.ts,
      s.dur,
      CASE
        WHEN s.name IS NULL
        OR s.name = 'PyTorch Profiler'
        OR s.name = 'Profile'
        OR (s.name GLOB 'PyTorch Profiler ([0-9]*)'
        AND substr(s.name, 19, length(s.name) - 19) NOT GLOB '*[^0-9]*') THEN 'Profile'
        ELSE s.name
      END AS name,
      st.upid,
      st.machine_id,
      CAST(coalesce(
        st.track_span_index,
        extract_arg(s.arg_set_id, 'debug.span_index'),
        extract_arg(s.arg_set_id, 'kineto.span_index'),
        extract_arg(s.arg_set_id, 'kineto.span_iteration'),
        CASE
          WHEN s.name GLOB 'PyTorch Profiler ([0-9]*)'
          AND substr(s.name, 19, length(s.name) - 19) NOT GLOB '*[^0-9]*' THEN substr(
            s.name,
            19,
            length(s.name) - 19
          )
        END
      ) AS INT) AS span_index
    FROM span_tracks AS st
    JOIN slice AS s ON s.track_id = st.track_id
    WHERE
      s.dur > 0
      AND coalesce(s.name, '') NOT GLOB '* (-1)'
  ),
  grouped_profiler_members AS (
    SELECT
      coalesce(
        (
          SELECT min(l.id)
          FROM raw_profiler_spans AS l
          WHERE
            l.name = r.name
            AND l.machine_id = r.machine_id
            AND (l.span_index IS NULL
            OR r.span_index IS NULL
            OR l.span_index = r.span_index)
            AND (l.ts < r.ts OR (l.ts = r.ts AND l.id <= r.id))
            AND r.ts < l.ts + l.dur
            AND r.ts + r.dur > l.ts
            AND NOT EXISTS (
              SELECT 1
              FROM raw_profiler_spans AS dup
              WHERE
                dup.name = r.name
                AND dup.machine_id = r.machine_id
                AND dup.upid = r.upid
                AND dup.id != r.id
                AND (dup.ts < r.ts OR (dup.ts = r.ts AND dup.id < r.id))
                AND dup.ts < l.ts + l.dur
                AND dup.ts + dup.dur > l.ts
            )
        ),
        r.id
      ) AS span_id,
      r.machine_id,
      r.ts,
      r.span_index
    FROM raw_profiler_spans AS r
  ),
  profiler_span_indices AS (
    SELECT
      machine_id,
      coalesce(
        min(span_index),
        row_number() OVER (PARTITION BY machine_id ORDER BY min(ts), span_id)
        - 1
      ) AS resolved_index
    FROM grouped_profiler_members
    GROUP BY
      span_id,
      machine_id
  ),
  unmatched_workload_spans AS (
    SELECT
      w.id,
      w.ts,
      CASE
        WHEN w.dur > 0 THEN w.dur
        ELSE max(
          1,
          coalesce(
            CAST(extract_arg(w.arg_set_id, 'debug.duration_s') * 1e9 AS INT),
            1
          )
        )
      END AS dur,
      'Workload' AS name,
      0 AS upid,
      w.machine_id,
      coalesce(w.explicit_index, w.ordinal_index) AS span_index
    FROM _org_pytorch_workload_slices AS w
    WHERE
      NOT EXISTS (
        SELECT 1
        FROM profiler_span_indices AS p
        WHERE
          p.machine_id = w.machine_id
          AND coalesce(w.explicit_index, w.ordinal_index) = p.resolved_index
      )
  )
SELECT * FROM raw_profiler_spans
UNION ALL
SELECT * FROM unmatched_workload_spans ORDER BY ts, id;

-- Member slices belonging to each grouped span. Concurrent rank spans on the
-- same machine with the same name and distinct upids are grouped under the
-- earliest member's slice ID as span_id.
CREATE PERFETTO TABLE org_pytorch_span_members(
  -- Canonical grouped profiler span ID (MIN(id) of the group).
  span_id LONG,
  -- Member slice ID.
  id LONG,
  -- Member start timestamp.
  ts TIMESTAMP,
  -- Member duration.
  dur DURATION,
  -- Recording span name.
  name STRING,
  -- Process unique ID for this rank/member.
  upid LONG,
  -- Machine ID for this rank/member.
  machine_id LONG,
  -- Optional explicit span index recorded on the member.
  span_index LONG
)
AS
SELECT
  CASE
    WHEN r.name != 'Workload'
    AND r.upid > 0 THEN coalesce(
      (
        SELECT min(l.id)
        FROM org_pytorch_raw_spans AS l
        WHERE
          l.name = r.name
          AND l.upid > 0
          AND l.machine_id = r.machine_id
          AND (l.span_index IS NULL
          OR r.span_index IS NULL
          OR l.span_index = r.span_index)
          AND (l.ts < r.ts OR (l.ts = r.ts AND l.id <= r.id))
          AND r.ts < l.ts + l.dur
          AND r.ts + r.dur > l.ts
          AND NOT EXISTS (
            SELECT 1
            FROM org_pytorch_raw_spans AS dup
            WHERE
              dup.name = r.name
              AND dup.upid > 0
              AND dup.machine_id = r.machine_id
              AND dup.upid = r.upid
              AND dup.id != r.id
              AND (dup.ts < r.ts OR (dup.ts = r.ts AND dup.id < r.id))
              AND dup.ts < l.ts + l.dur
              AND dup.ts + dup.dur > l.ts
          )
      ),
      r.id
    )
    ELSE r.id
  END AS span_id,
  r.id,
  r.ts,
  r.dur,
  r.name,
  r.upid,
  r.machine_id,
  r.span_index
FROM org_pytorch_raw_spans AS r
ORDER BY
  r.ts,
  r.id;

-- Grouped PyTorch Profiler spans (one row per logical recording span).
CREATE PERFETTO TABLE org_pytorch_spans(
  -- Canonical profiler span ID.
  span_id LONG,
  -- Primary slice ID (same as span_id).
  id LONG,
  -- Earliest start timestamp across member ranks.
  ts TIMESTAMP,
  -- Union duration from earliest start to latest end across member ranks.
  dur DURATION,
  -- Recording span name.
  name STRING,
  -- Primary process unique ID.
  upid LONG,
  -- Machine ID of the profiler span.
  machine_id LONG,
  -- Resolved 0-based per-machine span index.
  span_index LONG,
  -- Number of member processes/ranks grouped into this span.
  rank_count LONG
)
AS
WITH
  grouped AS (
    SELECT
      span_id,
      min(ts) AS ts,
      max(ts + dur) - min(ts) AS dur,
      min(name) AS name,
      min(upid) AS upid,
      min(machine_id) AS machine_id,
      min(span_index) AS explicit_index,
      count(*) AS rank_count
    FROM org_pytorch_span_members
    GROUP BY
      span_id
  )
SELECT
  span_id,
  span_id AS id,
  ts,
  dur,
  name,
  upid,
  machine_id,
  coalesce(
    explicit_index,
    row_number() OVER (
      PARTITION BY
        machine_id,
        CASE WHEN upid > 0 THEN 1 ELSE 0 END
      ORDER BY ts, span_id
    )
    - 1
  ) AS span_index,
  rank_count
FROM grouped
ORDER BY
  ts,
  span_id;

-- Process metadata for every member of a grouped profiler span.
CREATE PERFETTO TABLE org_pytorch_span_processes(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Process unique ID.
  upid LONG,
  -- OS process ID.
  pid LONG,
  -- Process name.
  name STRING,
  -- Machine ID of the process.
  machine_id LONG,
  -- Chrome process label (e.g. "rank #0"), if recorded.
  process_label STRING,
  -- Total count of processes with pid > 0 in the trace.
  processes LONG
)
AS
SELECT
  m.span_id,
  p.upid,
  p.pid,
  p.name,
  p.machine_id,
  extract_arg(p.arg_set_id, 'chrome.process_label[0]') AS process_label,
  (SELECT count(*) FROM process WHERE pid > 0) AS processes
FROM org_pytorch_span_members AS m
JOIN process AS p ON p.upid = m.upid
ORDER BY
  m.span_id,
  p.upid;

-- Distributed info JSON payloads recorded in trace metadata per machine.
CREATE PERFETTO TABLE org_pytorch_distributed_info(
  -- Machine ID (0 for default machine).
  machine_id LONG,
  -- Raw JSON string from trace_attribute.distributedInfo.
  str_value STRING,
  -- Rank in the distributed job (`$.rank` of the JSON), or NULL.
  rank LONG
)
AS
SELECT DISTINCT
  coalesce(machine_id, 0) AS machine_id,
  str_value,
  CAST(json_extract(str_value, '$.rank') AS INT) AS rank
FROM metadata
WHERE
  name = 'trace_attribute.distributedInfo'
  AND str_value IS NOT NULL;

-- Non-container trace files in a multi-trace archive (excluding manifest JSONs).
CREATE PERFETTO VIEW org_pytorch_trace_files(
  -- Trace file name or path.
  name STRING,
  -- Trace file size in bytes.
  size LONG
)
AS
SELECT name, coalesce(size, 0) AS size
FROM __intrinsic_trace_file
WHERE
  is_container = 0
  AND name IS NOT NULL
  AND name NOT IN ('merge_manifest.json', 'perfetto_manifest.json')
ORDER BY
  id;

-- Shared span-scoped CPU thread slices materialized once for all org.pytorch.*
-- card queries.
CREATE PERFETTO TABLE _org_pytorch_cpu_slices AS
SELECT
  m.span_id,
  s.id,
  s.parent_id,
  s.track_id,
  th.upid,
  th.name AS thread_name,
  s.category,
  s.name,
  s.ts,
  s.dur,
  s.arg_set_id
FROM org_pytorch_span_members AS m
JOIN thread AS th ON th.upid = m.upid
JOIN thread_track AS tt ON tt.utid = th.utid
JOIN slice AS s ON s.track_id = tt.id
WHERE
  s.ts >= m.ts
  AND s.ts < m.ts + m.dur
  AND s.dur >= 0;

CREATE PERFETTO INDEX _org_pytorch_cpu_slices_span_cat ON _org_pytorch_cpu_slices(
  span_id,
  category
);

CREATE PERFETTO INDEX _org_pytorch_cpu_slices_id ON _org_pytorch_cpu_slices(id);

-- Shared span-scoped GPU slices materialized once for all org.pytorch.* card
-- queries. Resolves ugpu, upid, and single-span member bounds once per GPU
-- track and scans GPU slices in a single pass.
CREATE PERFETTO TABLE _org_pytorch_gpu_events AS
WITH
  member_by_upid AS MATERIALIZED (
    SELECT
      upid,
      min(span_id) AS single_span_id,
      min(ts) AS member_ts,
      min(ts + dur) AS member_end_ts
    FROM org_pytorch_span_members
    WHERE
      upid IS NOT NULL
      AND (SELECT count(*) FROM org_pytorch_spans WHERE name != 'Workload') = 1
    GROUP BY
      upid
    HAVING
      count(*) = 1
  ),
  gpu_tracks AS MATERIALIZED (
    SELECT
      gt.track_id,
      coalesce(extract_arg(t.dimension_arg_set_id, 'ugpu'), 0) AS ugpu,
      extract_arg(gt.sample_arg_set_id, 'upid') AS track_upid
    FROM (
      SELECT track_id, min(arg_set_id) AS sample_arg_set_id
      FROM gpu_slice
      GROUP BY
        track_id
    ) AS gt
    LEFT JOIN track AS t ON t.id = gt.track_id
  ),
  gpu_tracks_with_span AS MATERIALIZED (
    SELECT
      gt.track_id,
      gt.ugpu,
      gt.track_upid,
      mu.single_span_id,
      mu.member_ts,
      mu.member_end_ts
    FROM gpu_tracks AS gt
    LEFT JOIN member_by_upid AS mu ON mu.upid = gt.track_upid
  ),
  fast_gpu AS (
    SELECT
      gt.single_span_id AS span_id,
      s.id,
      s.ts,
      s.dur,
      gt.track_upid AS upid,
      gt.ugpu,
      s.track_id,
      s.name,
      s.render_stage_category,
      s.arg_set_id
    FROM gpu_tracks_with_span AS gt
    JOIN gpu_slice AS s ON s.track_id = gt.track_id
    WHERE
      gt.single_span_id IS NOT NULL
      AND s.dur >= 0
      AND s.ts >= gt.member_ts
      AND s.ts < gt.member_end_ts
  ),
  fallback_matched AS (
    SELECT DISTINCT
      rt.span_id,
      s.id,
      coalesce(gt.track_upid, rt.upid) AS upid,
      gt.ugpu
    FROM gpu_tracks_with_span AS gt
    JOIN gpu_slice AS s ON s.track_id = gt.track_id
    JOIN flow AS f ON f.slice_in = s.id
    JOIN _org_pytorch_cpu_slices AS rt ON rt.id = f.slice_out
    WHERE
      s.dur >= 0
      AND NOT (gt.single_span_id IS NOT NULL
      AND s.ts >= gt.member_ts
      AND s.ts < gt.member_end_ts)
    UNION
    SELECT DISTINCT m.span_id, s.id, gt.track_upid AS upid, gt.ugpu
    FROM gpu_tracks_with_span AS gt
    JOIN gpu_slice AS s ON s.track_id = gt.track_id
    JOIN org_pytorch_span_members AS m
      ON m.upid = gt.track_upid
      AND s.ts >= m.ts
      AND s.ts < m.ts + m.dur
    WHERE
      s.dur >= 0
      AND NOT (gt.single_span_id IS NOT NULL
      AND s.ts >= gt.member_ts
      AND s.ts < gt.member_end_ts)
      AND NOT EXISTS (
        SELECT 1
        FROM flow AS f
        JOIN _org_pytorch_cpu_slices AS rt ON rt.id = f.slice_out
        WHERE
          f.slice_in = s.id
      )
  ),
  raw_gpu AS (
    SELECT * FROM fast_gpu
    UNION ALL
    SELECT
      fm.span_id,
      s.id,
      s.ts,
      s.dur,
      fm.upid,
      fm.ugpu,
      s.track_id,
      s.name,
      s.render_stage_category,
      s.arg_set_id
    FROM fallback_matched AS fm
    JOIN gpu_slice AS s ON s.id = fm.id
  )
SELECT
  rg.span_id,
  rg.id,
  rg.ts,
  rg.dur,
  rg.upid,
  rg.ugpu,
  rg.track_id,
  rg.name,
  rg.render_stage_category,
  rg.arg_set_id,
  CASE
    WHEN rg.render_stage_category IN (1, 2) THEN TRUE
    WHEN extract_arg(rg.arg_set_id, 'bytes') IS NOT NULL THEN TRUE
    WHEN extract_arg(rg.arg_set_id, 'device') IS NOT NULL THEN TRUE
    ELSE FALSE
  END AS is_device_work,
  (rg.render_stage_category = 2) AS is_kernel,
  CASE
    WHEN rg.render_stage_category = 2 THEN coalesce(
      extract_arg(rg.arg_set_id, 'kernel_demangled_name'),
      extract_arg(rg.arg_set_id, 'kernel_name'),
      rg.name,
      'Unnamed compute activity'
    )
    ELSE coalesce(rg.name, 'Unnamed compute activity')
  END AS kernel_name
FROM raw_gpu AS rg
WHERE
  rg.span_id IS NOT NULL;

CREATE PERFETTO INDEX _org_pytorch_gpu_events_span ON _org_pytorch_gpu_events(
  span_id,
  is_kernel
);

CREATE PERFETTO INDEX _org_pytorch_gpu_events_id ON _org_pytorch_gpu_events(id);

-- High-level slice & device counts per profiler span.
CREATE PERFETTO TABLE org_pytorch_span_stats(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Total cpu_op slices in the span.
  operator_calls LONG,
  -- Distinct CPU threads with PyTorch activity in the span.
  thread_count LONG,
  -- cpu_op slices with recorded tensor input shapes.
  input_calls LONG,
  -- python_function slices in the span.
  python_calls LONG,
  -- Device work slices in the span.
  device_work LONG,
  -- Compute kernel slices in the span.
  kernel_count LONG,
  -- Summed duration of compute kernels in the span.
  kernel_time DURATION,
  -- Latest device slice end timestamp (or span end when no device work).
  device_end TIMESTAMP
)
AS
WITH
  present_args AS MATERIALIZED (
    SELECT DISTINCT arg_set_id
    FROM args
    WHERE
      key = 'kineto.inputs[0].present'
      AND value_type != 'null'
  ),
  input_agg AS (
    SELECT c.span_id, count(*) AS input_calls
    FROM present_args AS pa
    JOIN _org_pytorch_cpu_slices AS c ON c.arg_set_id = pa.arg_set_id
    WHERE
      c.category = 'cpu_op'
    GROUP BY
      c.span_id
  ),
  gpu_agg AS (
    SELECT
      span_id,
      sum(CASE WHEN is_device_work THEN 1 ELSE 0 END) AS device_work,
      sum(CASE WHEN is_kernel THEN 1 ELSE 0 END) AS kernel_count,
      coalesce(sum(CASE WHEN is_kernel THEN dur ELSE 0 END), 0) AS kernel_time,
      max(CASE WHEN is_device_work THEN ts + dur END) AS max_dev_end
    FROM _org_pytorch_gpu_events
    GROUP BY
      span_id
  )
SELECT
  s.span_id,
  (
    SELECT count(*)
    FROM _org_pytorch_cpu_slices AS c
    WHERE
      c.span_id = s.span_id
      AND c.category = 'cpu_op'
  ) AS operator_calls,
  (
    SELECT count(DISTINCT c.track_id)
    FROM _org_pytorch_cpu_slices AS c
    WHERE
      c.span_id = s.span_id
      AND c.category IN ('cpu_op', 'python_function', 'user_annotation')
  ) AS thread_count,
  coalesce(ia.input_calls, 0) AS input_calls,
  (
    SELECT count(*)
    FROM _org_pytorch_cpu_slices AS c
    WHERE
      c.span_id = s.span_id
      AND c.category = 'python_function'
  ) AS python_calls,
  coalesce(ga.device_work, 0) AS device_work,
  coalesce(ga.kernel_count, 0) AS kernel_count,
  coalesce(ga.kernel_time, 0) AS kernel_time,
  max(s.ts + s.dur, coalesce(ga.max_dev_end, s.ts + s.dur)) AS device_end
FROM org_pytorch_spans AS s
LEFT JOIN input_agg AS ia USING (span_id)
LEFT JOIN gpu_agg AS ga USING (span_id);

-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Accelerator APIs, per-device busy/empty intervals, DMA transfer totals,
-- and counter-based compute/memory/HBM/LLC utilization per profiler span.

-- Distinct accelerator runtime APIs observed in each profiler span.
CREATE PERFETTO TABLE org_pytorch_accelerator_apis(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Accelerator API identifier (e.g. "GPU_API_CUDA", "GPU_API_HIP").
  api STRING
)
AS
WITH
  cpu_arg_sets AS (
    SELECT DISTINCT span_id, category, arg_set_id FROM _org_pytorch_cpu_slices
  ),
  resolved AS (
    SELECT
      span_id,
      CASE
        WHEN extract_arg(arg_set_id, 'gpu_api') IS NOT NULL
        AND extract_arg(arg_set_id, 'gpu_api') != 'GPU_API_UNDEFINED' THEN CAST(extract_arg(
          arg_set_id,
          'gpu_api'
        ) AS TEXT)
      END AS api
    FROM cpu_arg_sets
  )
SELECT DISTINCT span_id, api
FROM resolved
WHERE
  api IS NOT NULL
ORDER BY
  span_id,
  api;

-- Per-device slice activity, unioned busy time, and memory transfer totals.
CREATE PERFETTO TABLE org_pytorch_accelerator_devices(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  id LONG,
  -- Resolved per-machine device index.
  device_index LONG,
  -- Hardware device name from the gpu table.
  name STRING,
  -- Hardware vendor from the gpu table.
  vendor STRING,
  -- Count of device work slices in the span.
  device_work LONG,
  -- Distinct device stream/queue tracks active in the span.
  stream_count LONG,
  -- Count of compute kernel slices on this device.
  kernel_count LONG,
  -- Summed compute kernel duration on this device.
  kernel_time DURATION,
  -- Unioned busy duration across streams on this device.
  busy_time DURATION,
  -- Count of DMA/memcpy/memset transfer slices on this device.
  transfer_count LONG,
  -- Summed duration of transfer slices on this device.
  transfer_time DURATION,
  -- Summed transfer payload bytes on this device.
  transfer_bytes LONG
)
AS
WITH
  annotated_device_work AS (
    SELECT
      span_id,
      ugpu,
      track_id,
      ts,
      dur,
      arg_set_id,
      is_kernel,
      max(CASE WHEN dur > 0 THEN ts + dur ELSE ts END) OVER (
        PARTITION BY
          span_id,
          ugpu
        ORDER BY ts, id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS prev_max_end,
      (lower(coalesce(name, '')) GLOB '*memcpy*'
      OR lower(coalesce(name, '')) GLOB '*memset*'
      OR lower(coalesce(name, '')) GLOB '*copybuffer*'
      OR coalesce(
        extract_arg(arg_set_id, 'bytes'),
        extract_arg(arg_set_id, 'size')
      ) IS NOT NULL
      OR extract_arg(arg_set_id, 'render_stage_name') = 'MemoryTransfer') AS is_transfer
    FROM _org_pytorch_gpu_events
    WHERE
      is_device_work
  ),
  stats_by_device AS (
    SELECT
      span_id,
      ugpu,
      count(*) AS device_work,
      count(DISTINCT track_id) AS stream_count,
      sum(is_kernel) AS kernel_count,
      coalesce(sum(CASE WHEN is_kernel THEN dur ELSE 0 END), 0) AS kernel_time,
      coalesce(
        sum(
          CASE
            WHEN dur > 0 THEN max(
              0,
              ts + dur - max(ts, coalesce(prev_max_end, ts))
            )
            ELSE 0
          END
        ),
        0
      ) AS busy_time,
      sum(CASE WHEN is_transfer THEN 1 ELSE 0 END) AS transfer_count,
      coalesce(sum(CASE WHEN is_transfer THEN dur ELSE 0 END), 0) AS transfer_time,
      coalesce(
        sum(
          CASE
            WHEN is_transfer THEN coalesce(
              CAST(extract_arg(arg_set_id, 'bytes') AS INT),
              CAST(extract_arg(arg_set_id, 'size') AS INT),
              0
            )
            ELSE 0
          END
        ),
        0
      ) AS transfer_bytes
    FROM annotated_device_work
    GROUP BY
      span_id,
      ugpu
  ),
  with_gpu_meta AS (
    SELECT
      s.*,
      g.name,
      g.vendor,
      coalesce(g.gpu, s.ugpu) AS candidate_index,
      count(*) OVER (PARTITION BY s.span_id, coalesce(g.gpu, s.ugpu)) AS dup_candidate_count
    FROM stats_by_device AS s
    LEFT JOIN gpu AS g ON g.ugpu = s.ugpu
  ),
  span_index_collision AS (
    SELECT span_id, max(dup_candidate_count) > 1 AS has_collision
    FROM with_gpu_meta
    GROUP BY
      span_id
  )
SELECT
  s.span_id,
  s.ugpu AS id,
  CASE WHEN c.has_collision THEN s.ugpu ELSE s.candidate_index END AS device_index,
  s.name,
  s.vendor,
  s.device_work,
  s.stream_count,
  s.kernel_count,
  s.kernel_time,
  coalesce(s.busy_time, 0) AS busy_time,
  coalesce(s.transfer_count, 0) AS transfer_count,
  coalesce(s.transfer_time, 0) AS transfer_time,
  coalesce(s.transfer_bytes, 0) AS transfer_bytes
FROM with_gpu_meta AS s
JOIN span_index_collision AS c ON c.span_id = s.span_id
ORDER BY
  s.span_id,
  device_index,
  s.ugpu;

-- Device counter utilization, HBM/LLC traffic, and peak memory per device.
CREATE PERFETTO TABLE org_pytorch_accelerator_utilization(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Unique GPU/accelerator ID (ugpu).
  ugpu LONG,
  -- Time-weighted compute utilization percentage (0..100).
  utilization_pct DOUBLE,
  -- Time-weighted memory/HBM bandwidth utilization percentage (0..100).
  memory_utilization_pct DOUBLE,
  -- Summed HBM bytes transferred during active device window.
  hbm_bytes DOUBLE,
  -- Summed LLC bytes transferred during active device window.
  llc_bytes DOUBLE,
  -- Time-weighted LLC read hit rate percentage (0..100).
  llc_read_hit_rate_pct DOUBLE,
  -- Peak device memory bytes sampled from hardware counter tracks.
  peak_memory_bytes DOUBLE
)
AS
WITH
  dev_bounds AS MATERIALIZED (
    SELECT
      g.span_id,
      g.ugpu,
      min(g.ts) AS dev_start,
      max(g.ts + g.dur) AS dev_end,
      sp.ts AS span_ts,
      st.device_end
    FROM _org_pytorch_gpu_events AS g
    JOIN org_pytorch_spans AS sp ON sp.span_id = g.span_id
    JOIN org_pytorch_span_stats AS st ON st.span_id = g.span_id
    WHERE
      g.is_device_work
      AND g.dur > 0
    GROUP BY
      g.span_id,
      g.ugpu
  ),
  target_tracks AS MATERIALIZED (
    SELECT
      t.id AS track_id,
      coalesce(extract_arg(t.dimension_arg_set_id, 'ugpu'), 0) AS ugpu,
      lower(t.name) AS name
    FROM track AS t
    WHERE
      lower(t.name) IN (
        'utilization',
        'gpu utilization',
        'memory utilization',
        'mem__throughput.avg.pct_of_peak_sustained_elapsed',
        'hbm__throughput.avg.pct_of_peak_sustained_elapsed',
        'hbm__bytes.sum',
        'llc__bytes.sum',
        'llc__read_hit_rate.pct',
        'gpu memory'
      )
  ),
  global_bounds AS MATERIALIZED (
    SELECT
      min(min(dev_start), min(span_ts)) - 200000000 AS min_ts,
      max(max(dev_end), max(device_end)) + 200000000 AS max_ts,
      (SELECT min(track_id) FROM target_tracks) AS min_track_id,
      (SELECT max(track_id) FROM target_tracks) AS max_track_id
    FROM dev_bounds
    WHERE
      EXISTS (SELECT 1 FROM target_tracks LIMIT 1)
    HAVING
      min_ts IS NOT NULL
  ),
  matched_counters AS MATERIALIZED (
    SELECT tt.track_id, tt.ugpu, tt.name, c.ts, c.value
    FROM global_bounds AS gb
    CROSS JOIN counter AS c
      ON c.ts >= gb.min_ts
      AND c.ts <= gb.max_ts
      AND c.track_id >= gb.min_track_id
      AND c.track_id <= gb.max_track_id
    JOIN target_tracks AS tt ON tt.track_id = +c.track_id
    UNION ALL
    -- The sample in effect at min_ts: a counter written only when it changes
    -- can hold a value from long before the span.
    SELECT tt.track_id, tt.ugpu, tt.name, max(c.ts) AS ts, c.value
    FROM global_bounds AS gb
    CROSS JOIN counter AS c
      ON c.ts < gb.min_ts
      AND c.track_id >= gb.min_track_id
      AND c.track_id <= gb.max_track_id
    JOIN target_tracks AS tt ON tt.track_id = +c.track_id
    GROUP BY
      tt.track_id
  ),
  counter_intervals AS MATERIALIZED (
    SELECT
      ugpu,
      name,
      ts AS start_ts,
      lead(ts) OVER (PARTITION BY track_id ORDER BY ts) AS end_ts,
      value
    FROM matched_counters
  ),
  active_samples AS (
    SELECT
      d.span_id,
      u.ugpu,
      u.value,
      min(coalesce(u.end_ts, d.dev_end + 200000000), d.dev_end + 200000000)
      - max(u.start_ts, d.dev_start) AS weight
    FROM counter_intervals AS u
    JOIN dev_bounds AS d ON d.ugpu = u.ugpu
    WHERE
      u.name IN ('utilization', 'gpu utilization')
      AND coalesce(u.end_ts, d.dev_end + 200000000) > d.dev_start
      AND u.start_ts <= d.dev_end + 200000000
      AND u.value > 0
  ),
  fallback_samples AS (
    SELECT
      d.span_id,
      u.ugpu,
      u.value,
      min(coalesce(u.end_ts, d.device_end), d.device_end)
      - max(u.start_ts, d.span_ts) AS weight
    FROM counter_intervals AS u
    JOIN dev_bounds AS d ON d.ugpu = u.ugpu
    WHERE
      u.name IN ('utilization', 'gpu utilization')
      AND coalesce(u.end_ts, d.device_end) > d.span_ts
      AND u.start_ts < d.device_end
      AND min(coalesce(u.end_ts, d.device_end), d.device_end)
      > max(u.start_ts, d.span_ts)
  ),
  mem_active_samples AS (
    SELECT
      d.span_id,
      u.ugpu,
      u.value,
      min(coalesce(u.end_ts, d.dev_end + 200000000), d.dev_end + 200000000)
      - max(u.start_ts, d.dev_start) AS weight
    FROM counter_intervals AS u
    JOIN dev_bounds AS d ON d.ugpu = u.ugpu
    WHERE
      u.name IN (
        'memory utilization',
        'mem__throughput.avg.pct_of_peak_sustained_elapsed',
        'hbm__throughput.avg.pct_of_peak_sustained_elapsed'
      )
      AND coalesce(u.end_ts, d.dev_end + 200000000) > d.dev_start
      AND u.start_ts <= d.dev_end + 200000000
      AND u.value > 0
  ),
  mem_fallback_samples AS (
    SELECT
      d.span_id,
      u.ugpu,
      u.value,
      min(coalesce(u.end_ts, d.device_end), d.device_end)
      - max(u.start_ts, d.span_ts) AS weight
    FROM counter_intervals AS u
    JOIN dev_bounds AS d ON d.ugpu = u.ugpu
    WHERE
      u.name IN (
        'memory utilization',
        'mem__throughput.avg.pct_of_peak_sustained_elapsed',
        'hbm__throughput.avg.pct_of_peak_sustained_elapsed'
      )
      AND coalesce(u.end_ts, d.device_end) > d.span_ts
      AND u.start_ts < d.device_end
      AND min(coalesce(u.end_ts, d.device_end), d.device_end)
      > max(u.start_ts, d.span_ts)
  ),
  llc_hit_samples AS (
    SELECT
      d.span_id,
      u.ugpu,
      u.value,
      min(coalesce(u.end_ts, d.dev_end + 200000000), d.dev_end + 200000000)
      - max(u.start_ts, d.dev_start) AS weight
    FROM counter_intervals AS u
    JOIN dev_bounds AS d ON d.ugpu = u.ugpu
    WHERE
      u.name = 'llc__read_hit_rate.pct'
      AND coalesce(u.end_ts, d.dev_end + 200000000) > d.dev_start
      AND u.start_ts <= d.dev_end + 200000000
      AND u.value > 0
  )
SELECT
  d.span_id,
  d.ugpu,
  coalesce(
    (
      SELECT sum(a.value * a.weight) * 1.0 / nullif(sum(a.weight), 0)
      FROM active_samples AS a
      WHERE
        a.span_id = d.span_id
        AND a.ugpu = d.ugpu
    ),
    (
      SELECT sum(f.value * f.weight) * 1.0 / nullif(sum(f.weight), 0)
      FROM fallback_samples AS f
      WHERE
        f.span_id = d.span_id
        AND f.ugpu = d.ugpu
    )
  ) AS utilization_pct,
  coalesce(
    (
      SELECT sum(ma.value * ma.weight) * 1.0 / nullif(sum(ma.weight), 0)
      FROM mem_active_samples AS ma
      WHERE
        ma.span_id = d.span_id
        AND ma.ugpu = d.ugpu
    ),
    (
      SELECT sum(mf.value * mf.weight) * 1.0 / nullif(sum(mf.weight), 0)
      FROM mem_fallback_samples AS mf
      WHERE
        mf.span_id = d.span_id
        AND mf.ugpu = d.ugpu
    )
  ) AS memory_utilization_pct,
  (
    SELECT sum(u.value)
    FROM counter_intervals AS u
    WHERE
      u.ugpu = d.ugpu
      AND u.name = 'hbm__bytes.sum'
      AND u.start_ts >= d.dev_start
      AND u.start_ts <= d.dev_end
      AND u.value > 0
  ) AS hbm_bytes,
  (
    SELECT sum(u.value)
    FROM counter_intervals AS u
    WHERE
      u.ugpu = d.ugpu
      AND u.name = 'llc__bytes.sum'
      AND u.start_ts >= d.dev_start
      AND u.start_ts <= d.dev_end
      AND u.value > 0
  ) AS llc_bytes,
  (
    SELECT sum(lh.value * lh.weight) * 1.0 / nullif(sum(lh.weight), 0)
    FROM llc_hit_samples AS lh
    WHERE
      lh.span_id = d.span_id
      AND lh.ugpu = d.ugpu
  ) AS llc_read_hit_rate_pct,
  (
    SELECT max(u.value)
    FROM counter_intervals AS u
    WHERE
      u.ugpu = d.ugpu
      AND u.name = 'gpu memory'
      AND coalesce(u.end_ts, d.dev_end + 200000000) > d.dev_start - 200000000
      AND u.start_ts <= d.dev_end + 200000000
      AND u.value > 0
  ) AS peak_memory_bytes
FROM dev_bounds AS d
ORDER BY
  d.span_id,
  d.ugpu;

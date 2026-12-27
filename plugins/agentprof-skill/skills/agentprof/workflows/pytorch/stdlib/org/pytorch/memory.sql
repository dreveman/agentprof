-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- PyTorch "[memory]" instant events, peak allocated/reserved bytes per device,
-- and downsampled allocation timeline points per profiler span.

-- Raw "[memory]" instant events per profiler span.
CREATE PERFETTO TABLE _org_pytorch_raw_memory AS
SELECT
  m.span_id,
  m.id,
  m.ts,
  m.parent_id,
  CAST(extract_arg(m.arg_set_id, 'debug.Device Type') AS INT) AS device_type,
  CAST(extract_arg(m.arg_set_id, 'debug.Device Id') AS INT) AS device_id,
  coalesce(CAST(extract_arg(m.arg_set_id, 'debug.Bytes') AS INT), 0) AS delta_bytes,
  coalesce(CAST(extract_arg(m.arg_set_id, 'debug.Total Allocated') AS INT), 0) AS allocated_bytes,
  coalesce(CAST(extract_arg(m.arg_set_id, 'debug.Total Reserved') AS INT), 0) AS reserved_bytes
FROM _org_pytorch_cpu_slices AS m
WHERE
  m.category = 'cpu_instant_event'
  AND m.name = '[memory]'
  AND extract_arg(m.arg_set_id, 'debug.Device Type') IS NOT NULL
  AND extract_arg(m.arg_set_id, 'debug.Device Id') IS NOT NULL;

-- Peak allocated and reserved tensor memory per (span_id, device_type, device_id).
CREATE PERFETTO TABLE org_pytorch_memory_summary(
  -- Grouped profiler span ID.
  span_id LONG,
  -- PyTorch device type (0 = CPU, non-zero = accelerator).
  device_type LONG,
  -- Device index.
  device_id LONG,
  -- Number of "[memory]" events recorded.
  events LONG,
  -- Peak Total Allocated bytes.
  peak_allocated LONG,
  -- Peak Total Reserved bytes.
  peak_reserved LONG
)
AS
SELECT
  span_id,
  device_type,
  device_id,
  count(*) AS events,
  max(allocated_bytes) AS peak_allocated,
  max(reserved_bytes) AS peak_reserved
FROM _org_pytorch_raw_memory
GROUP BY
  span_id,
  device_type,
  device_id
ORDER BY
  span_id,
  device_type,
  device_id;

-- Downsampled "[memory]" allocation timeline preserving peaks, top deltas,
-- and uniform stride samples per device.
CREATE PERFETTO TABLE org_pytorch_memory_timeline(
  -- Grouped profiler span ID.
  span_id LONG,
  -- "[memory]" slice ID.
  id LONG,
  -- Event timestamp.
  ts TIMESTAMP,
  -- PyTorch device type.
  device_type LONG,
  -- Device index.
  device_id LONG,
  -- Allocation/free delta bytes.
  delta_bytes LONG,
  -- Total allocated bytes after this event.
  allocated_bytes LONG,
  -- Total reserved bytes after this event.
  reserved_bytes LONG,
  -- Enclosing operator name, if any.
  operator STRING
)
AS
WITH
  numbered AS (
    SELECT
      r.*,
      row_number() OVER (
        PARTITION BY
          span_id,
          device_type,
          device_id
        ORDER BY ts, id
      ) AS rn,
      count(*) OVER (PARTITION BY span_id, device_type, device_id) AS total_rows,
      row_number() OVER (
        PARTITION BY
          span_id,
          device_type,
          device_id
        ORDER BY abs(delta_bytes) DESC, ts, id
      ) AS delta_rank,
      row_number() OVER (
        PARTITION BY
          span_id,
          device_type,
          device_id
        ORDER BY allocated_bytes DESC, ts, id
      ) AS peak_rank
    FROM _org_pytorch_raw_memory AS r
  )
SELECT
  n.span_id,
  n.id,
  n.ts,
  n.device_type,
  n.device_id,
  n.delta_bytes,
  n.allocated_bytes,
  n.reserved_bytes,
  p.name AS operator
FROM numbered AS n
LEFT JOIN slice AS p ON p.id = n.parent_id
WHERE
  n.rn = 1
  OR n.rn = n.total_rows
  OR n.peak_rank = 1
  OR n.delta_rank <= 25
  OR (n.rn % max(1, n.total_rows / 120)) = 0
ORDER BY
  n.span_id,
  n.device_type,
  n.device_id,
  n.ts,
  n.id;

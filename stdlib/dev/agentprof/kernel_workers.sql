-- SPDX-License-Identifier: Apache-2.0

-- How a kernel divided its operations between its workers, the cores of the GPU:
-- SMs, CUs or whatever the hardware has. Separate from
-- dev.agentprof.inference_stages, because there can be many thousands of events per
-- step. A recording often has only some of the workers.
INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;

-- Slices of single workers: they have a position in a launch, but not `work_ns`,
-- which the operations of whole kernels have. A table of their own, because joining
-- them directly is much slower.
CREATE PERFETTO TABLE _dev_agentprof_kernel_worker_events AS
SELECT
  s.id,
  s.ts,
  s.dur,
  s.track_id,
  extract_arg(s.arg_set_id, 'debug.launch') AS launch,
  a.int_value AS position
FROM args AS a
JOIN slice AS s USING (arg_set_id)
WHERE
  a.key = 'debug.operation'
  AND s.dur >= 0
  AND extract_arg(s.arg_set_id, 'debug.work_ns') IS NULL;

CREATE PERFETTO TABLE _dev_agentprof_kernel_worker_tracks AS
SELECT
  id AS track_id,
  name AS worker,
  extract_arg(dimension_arg_set_id, 'gpu_domain') AS worker_index,
  extract_arg(dimension_arg_set_id, 'upid') AS upid
FROM track
WHERE
  id IN (SELECT DISTINCT track_id FROM _dev_agentprof_kernel_worker_events);

-- One row per worker and operation. In the trace, a worker is a track, and its
-- slices have the `launch` and `operation` of dev_agentprof_kernel_operations. After
-- an operation the worker waits until it starts the next one. That has two causes:
-- until the last worker is done, the operation was divided unevenly. From then on it
-- is the handoff: telling all workers, and work that the kernel didn't record. The
-- end of an operation covers all workers, also those that the trace doesn't have.
CREATE PERFETTO TABLE dev_agentprof_kernel_worker_operations AS
WITH
  matched AS (
    SELECT
      o.step_id,
      o.kernel_id,
      o.slice_id AS operation_id,
      e.id AS slice_id,
      w.worker,
      w.worker_index,
      o.stage,
      o.op,
      o.layer_id,
      o.position,
      e.ts,
      e.dur AS work_ns,
      e.ts + e.dur AS end_ts,
      o.ts + o.dur AS all_end_ts,
      lead(e.ts) OVER (PARTITION BY o.kernel_id, e.track_id ORDER BY e.position) AS next_ts
    FROM _dev_agentprof_kernel_worker_events AS e
    JOIN _dev_agentprof_kernel_worker_tracks AS w USING (track_id)
    JOIN dev_agentprof_kernel_operations AS o
      ON o.upid = w.upid
      AND o.launch = e.launch
      AND o.position = e.position
      -- Another recorder of the process can have the same launch number.
      AND e.ts >= o.ts - 1000000
      AND e.ts <= o.ts + o.dur + 1000000
  ),
  waits AS (
    SELECT *, max(coalesce(next_ts, all_end_ts) - end_ts, 0) AS wait_ns
    FROM matched
  )
SELECT
  step_id,
  kernel_id,
  operation_id,
  slice_id,
  worker,
  worker_index,
  stage,
  op,
  layer_id,
  position,
  ts,
  work_ns,
  min(wait_ns, max(all_end_ts - end_ts, 0)) AS uneven_wait_ns,
  wait_ns - min(wait_ns, max(all_end_ts - end_ts, 0)) AS handoff_wait_ns
FROM waits;

-- What each worker did in each operation of a step, added up over the layers.
CREATE PERFETTO VIEW dev_agentprof_kernel_operation_workers AS
WITH
  ranked AS (
    SELECT
      *,
      row_number() OVER (
        PARTITION BY
          step_id,
          stage,
          op,
          worker
        ORDER BY work_ns DESC, position
      ) AS work_rank
    FROM dev_agentprof_kernel_worker_operations
  )
SELECT
  step_id,
  stage,
  op,
  worker,
  worker_index,
  min(position) AS first_position,
  count(*) AS operations,
  sum(work_ns) AS work_ns,
  sum(uneven_wait_ns) AS uneven_wait_ns,
  sum(handoff_wait_ns) AS handoff_wait_ns,
  max(CASE WHEN work_rank = 1 THEN slice_id END) AS longest_slice_id
FROM ranked
GROUP BY
  step_id,
  stage,
  op,
  worker;

-- Why workers waited after each operation of a step: averages over the recorded
-- workers, and the least and the most work of one of them. Workers don't wait for
-- each other after every operation, so what one operation divided unevenly can show
-- up as waiting after a later one.
CREATE PERFETTO VIEW dev_agentprof_kernel_operation_waits AS
WITH
  ranked AS (
    SELECT
      *,
      row_number() OVER (
        PARTITION BY
          step_id,
          stage,
          op
        ORDER BY work_ns DESC, worker_index
      ) AS work_rank
    FROM dev_agentprof_kernel_operation_workers
  ),
  recorded AS (
    SELECT
      step_id,
      stage,
      op,
      min(first_position) AS first_position,
      count(*) AS recorded_workers,
      cast_int!(avg(work_ns)) AS work_ns,
      min(work_ns) AS min_work_ns,
      max(work_ns) AS max_work_ns,
      cast_int!(avg(uneven_wait_ns)) AS uneven_wait_ns,
      cast_int!(avg(handoff_wait_ns)) AS handoff_wait_ns,
      max(CASE WHEN work_rank = 1 THEN worker END) AS busiest_worker
    FROM ranked
    GROUP BY
      step_id,
      stage,
      op
  )
SELECT
  r.step_id,
  r.stage,
  r.op,
  r.recorded_workers,
  s.workers,
  s.effective_workers,
  r.work_ns,
  r.min_work_ns,
  r.max_work_ns,
  r.busiest_worker,
  r.uneven_wait_ns,
  r.handoff_wait_ns,
  r.first_position
FROM recorded AS r
JOIN dev_agentprof_kernel_operation_summary AS s
  ON s.step_id = r.step_id
  AND s.stage IS r.stage
  AND s.op IS r.op;

-- Work and waiting of each worker in a step.
CREATE PERFETTO VIEW dev_agentprof_kernel_workers AS
SELECT
  step_id,
  worker,
  worker_index,
  count(*) AS operations,
  sum(work_ns) AS work_ns,
  sum(uneven_wait_ns) AS uneven_wait_ns,
  sum(handoff_wait_ns) AS handoff_wait_ns
FROM dev_agentprof_kernel_worker_operations
GROUP BY
  step_id,
  worker;

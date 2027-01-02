-- SPDX-License-Identifier: Apache-2.0

-- SGLang step evidence. Do not join request membership into work tables: a
-- batch with N requests still has only one set of CPU scopes and GPU slices.
INCLUDE PERFETTO MODULE dev.agentprof.inference;

-- One row per physical step slice, not per request. The parent module only
-- resolves unambiguous forward IDs. Keep metadata and CPU process scope.
CREATE PERFETTO TABLE dev_agentprof_stage_steps AS
SELECT
  s.id AS step_id,
  m.file_id,
  m.forward_id,
  t.upid,
  tt.utid,
  extract_arg(s.arg_set_id, 'debug.mode') AS mode,
  json_extract(m.payload, '$.bs') AS batch_size,
  json_extract(m.payload, '$.graph_key') AS graph_key,
  s.ts,
  s.dur
FROM _dev_agentprof_sglang_steps m
JOIN slice s ON s.id = m.step_id
JOIN thread_track tt ON tt.id = s.track_id
JOIN thread t USING (utid)
WHERE
  s.dur >= 0;

-- Sampling can occur *after* the step on the same thread. Expose detached
-- scopes with NULL step_id instead of assigning them to the nearest step.
CREATE PERFETTO TABLE _dev_agentprof_stage_annotations AS
SELECT
  s.id,
  s.name,
  s.ts,
  s.dur,
  s.depth,
  nullif(extract_arg(s.arg_set_id, 'debug.stage'), '') AS stage,
  extract_arg(s.arg_set_id, 'debug.op') AS op,
  extract_arg(s.arg_set_id, 'debug.layer_id') AS layer_id,
  extract_arg(s.arg_set_id, 'debug.graph_key') AS graph_key,
  extract_arg(s.arg_set_id, 'debug.segment') AS segment,
  (
    SELECT a.id
    FROM ancestor_slice(s.id) a
    WHERE
      a.name = 'sglang.step'
      AND a.category = 'user_annotation'
    ORDER BY
      a.depth DESC
    LIMIT 1
  ) AS step_id,
  (
    SELECT a.id
    FROM ancestor_slice(s.id) a
    WHERE
      a.name IN ('sglang.stage', 'sglang.op', 'sglang.graph_replay')
      AND a.category = 'user_annotation'
    ORDER BY
      a.depth DESC
    LIMIT 1
  ) AS scope_parent
FROM slice s
WHERE
  s.category = 'user_annotation'
  AND s.dur >= 0
  AND s.name IN ('sglang.stage', 'sglang.op', 'sglang.graph_replay');

-- Charge each annotated CPU interval once. An op can carry a stage itself
-- without an enclosing stage. Preserve op-only scopes as unattributed.
CREATE PERFETTO TABLE dev_agentprof_stage_scopes AS
WITH
  nested AS (
    SELECT scope_parent, sum(dur) AS child_ns
    FROM _dev_agentprof_stage_annotations
    WHERE
      scope_parent IS NOT NULL
    GROUP BY
      scope_parent
  )
SELECT
  a.id,
  a.step_id,
  a.name,
  a.ts,
  a.dur,
  a.depth,
  coalesce(a.stage, p.stage) AS stage,
  a.op,
  coalesce(a.layer_id, p.layer_id) AS layer_id,
  a.graph_key,
  a.segment,
  a.dur - coalesce(n.child_ns, 0) AS cpu_self_ns
FROM _dev_agentprof_stage_annotations a
LEFT JOIN _dev_agentprof_stage_annotations p
  ON p.id = a.scope_parent
  AND p.step_id IS a.step_id
LEFT JOIN nested n ON n.scope_parent = a.id;

-- Resolve the innermost CPU annotation at submission, not at GPU execution.
-- The parent module follows actual flows from same-thread runtime launches.
-- Reject cross-process links and contradictory Kineto submission identities;
-- kineto.external_id is not a launch correlation ID.
CREATE PERFETTO TABLE _dev_agentprof_stage_launches AS
WITH
  launches AS (
    SELECT DISTINCT step_id, launch_id FROM dev_agentprof_inference_kernels
  ),
  -- Scopes of one step and depth don't overlap, so of those that started before a
  -- launch, only the last can contain it. Comparing every launch with every scope
  -- is slow.
  scopes AS (
    SELECT
      id,
      step_id,
      depth,
      ts,
      ts + dur AS end_ts,
      row_number() OVER (ORDER BY step_id, depth, ts) AS position
    FROM dev_agentprof_stage_scopes
    WHERE
      step_id IS NOT NULL
      AND dur > 0
  ),
  starts AS (
    SELECT step_id, depth, ts, position, NULL AS launch_id, NULL AS end_ts
    FROM scopes
    UNION ALL
    SELECT l.step_id, d.depth, r.ts, NULL, l.launch_id, r.ts + r.dur
    FROM launches l
    JOIN slice r ON r.id = l.launch_id
    JOIN (SELECT DISTINCT step_id, depth FROM scopes) d USING (step_id)
  ),
  preceding AS (
    SELECT
      launch_id,
      end_ts,
      max(position) OVER (
        PARTITION BY
          step_id,
          depth
        ORDER BY ts, launch_id IS NOT NULL
        ROWS UNBOUNDED PRECEDING
      ) AS position,
      ts
    FROM starts
  ),
  innermost AS (
    SELECT p.launch_id, s.step_id, s.id AS scope_id, max(s.depth) AS depth
    FROM preceding p
    JOIN scopes s USING (position)
    WHERE
      p.launch_id IS NOT NULL
      AND p.ts < s.end_ts
      AND p.end_ts <= s.end_ts
    GROUP BY
      p.launch_id
  ),
  candidates AS (
    SELECT
      i.step_id,
      i.launch_id,
      i.scope_id,
      extract_arg(r.arg_set_id, 'kineto.correlation_id') AS correlation_id,
      extract_arg(
        r.arg_set_id,
        'gpu_correlation.render_stage_submission_event_ids[0]'
      ) AS submission_id
    FROM innermost i
    JOIN slice r ON r.id = i.launch_id
  )
SELECT
  step_id,
  launch_id,
  scope_id,
  submission_id IS NULL
  OR correlation_id IS submission_id AS verified
FROM candidates;

-- Map inventory only. idx is the driver's graph enumeration position and
-- gpu_idx is the position after filtering non-GPU entries. Neither identifies a
-- replayed kernel; node_id does, and older recordings don't have it. Do not
-- multiply counts by the number of replays.
CREATE PERFETTO TABLE dev_agentprof_graph_nodes AS
SELECT
  m.trace_id AS file_id,
  g.key AS graph_key,
  json_extract(n.value, '$.seg') AS segment,
  json_extract(n.value, '$.idx') AS idx,
  json_extract(n.value, '$.gpu_idx') AS gpu_idx,
  json_extract(n.value, '$.node') AS node_id,
  json_extract(n.value, '$.type') AS node_type,
  json_extract(n.value, '$.stage') AS stage,
  json_extract(n.value, '$.op') AS op,
  json_extract(n.value, '$.layer') AS layer_id
FROM metadata m, json_each(
  CASE WHEN json_valid(m.str_value) THEN m.str_value END
) g, json_each(CASE WHEN g.type = 'array' THEN g.value END) n
WHERE
  m.name = 'trace_attribute.sglang_graph_map'
  AND n.type = 'object';

-- Operations inside a kernel that runs many of them, such as a whole decode step.
-- The kernel divides each between its workers, the cores of the GPU: SMs, CUs or
-- whatever the hardware has. It records them on the GPU, and its recorder adds them
-- to the trace as slices with these arguments: `stage`, `op`, `layer_id`, `launch`
-- (its number), `operation` (the position in the launch), `workers`, `work_ns` and
-- `max_work_ns` (the average and the most a worker spent on it), `wait_ns` (what a
-- worker then waited on average) and `last_worker` (the one that was done last).
-- Recorders can leave out all but `stage`, `op` and `work_ns`. The launch belongs to
-- the only kernel of its process that covers it. CPU and GPU clocks are matched with
-- an error of a few microseconds.
CREATE PERFETTO TABLE dev_agentprof_kernel_operations AS
WITH
  operations AS MATERIALIZED (
    SELECT
      s.id,
      s.ts,
      s.dur,
      s.track_id,
      extract_arg(t.dimension_arg_set_id, 'upid') AS upid,
      extract_arg(s.arg_set_id, 'debug.launch') AS launch,
      extract_arg(s.arg_set_id, 'debug.stage') AS stage,
      extract_arg(s.arg_set_id, 'debug.op') AS op,
      extract_arg(s.arg_set_id, 'debug.layer_id') AS layer_id,
      a.int_value AS work_ns,
      coalesce(extract_arg(s.arg_set_id, 'debug.wait_ns'), 0) AS wait_ns,
      extract_arg(s.arg_set_id, 'debug.operation') AS position,
      extract_arg(s.arg_set_id, 'debug.workers') AS workers,
      extract_arg(s.arg_set_id, 'debug.max_work_ns') AS max_work_ns,
      extract_arg(s.arg_set_id, 'debug.last_worker') AS last_worker
    FROM args AS a
    JOIN slice AS s USING (arg_set_id)
    JOIN track AS t ON t.id = s.track_id
    WHERE
      a.key = 'debug.work_ns'
      AND s.dur >= 0
  ),
  launches AS (
    SELECT track_id, launch, upid, min(ts) AS ts, max(ts + dur) AS end_ts
    FROM operations
    GROUP BY
      track_id,
      launch
  ),
  -- Most kernels are too short to cover a launch. Comparing them all is slow.
  long_kernels AS MATERIALIZED (
    SELECT step_id, kernel_id, ts, dur
    FROM dev_agentprof_inference_kernels
    WHERE
      dur >= (SELECT min(end_ts - ts) FROM launches) - 20000
  ),
  matches AS (
    SELECT
      l.track_id,
      l.launch,
      k.step_id,
      k.kernel_id,
      count(*) OVER (PARTITION BY l.track_id, l.launch) AS kernels,
      count(*) OVER (PARTITION BY k.kernel_id) AS launches
    FROM launches AS l
    JOIN long_kernels AS k
      ON k.ts <= l.ts + 10000
      AND k.ts + k.dur >= l.end_ts - 10000
    JOIN gpu_slice AS g ON g.id = k.kernel_id AND g.upid = l.upid
  )
SELECT
  m.step_id,
  m.kernel_id,
  o.id AS slice_id,
  o.stage,
  o.op,
  o.layer_id,
  o.ts,
  o.dur,
  o.work_ns,
  o.wait_ns,
  o.upid,
  o.launch,
  o.position,
  o.workers,
  o.max_work_ns,
  o.last_worker
FROM matches AS m
JOIN operations AS o ON o.track_id = m.track_id AND o.launch IS m.launch
WHERE
  m.kernels = 1
  AND m.launches = 1;

-- The operations of each step added up. `effective_workers` is how many workers
-- would do the same work in the same time if it was divided evenly: all of them for
-- an even operation, and 1 if a single worker does everything.
CREATE PERFETTO VIEW dev_agentprof_kernel_operation_summary AS
SELECT
  step_id,
  stage,
  op,
  count(*) AS operations,
  sum(work_ns) AS work_ns,
  sum(wait_ns) AS wait_ns,
  max(wait_ns) AS max_wait_ns,
  max(workers) AS workers,
  round(1.0 * sum(work_ns * workers) / nullif(sum(max_work_ns), 0), 1) AS effective_workers
FROM dev_agentprof_kernel_operations
GROUP BY
  step_id,
  stage,
  op;

-- One row per linked GPU kernel. One launch replays a whole graph, so a replayed
-- kernel has the stage that its graph node was captured in. The low 32 bits of
-- Kineto's graph node ID are the node's number in its graph, and a graph has one
-- segment unless it is breakable.
CREATE PERFETTO TABLE dev_agentprof_stage_kernels AS
WITH
  evidence AS (
    SELECT
      s.file_id,
      k.step_id,
      k.kernel_id,
      k.launch_id,
      k.ts,
      k.dur,
      CASE WHEN g.upid = s.upid AND l.verified THEN l.scope_id END AS scope_id,
      CASE
        WHEN g.upid IS NOT s.upid
        OR g.upid IS NULL THEN 'unverified_process'
        WHEN l.scope_id IS NOT NULL
        AND NOT l.verified THEN 'unverified_correlation'
      END AS rejected,
      nullif(extract_arg(g.arg_set_id, 'graph id'), 0) AS graph_id,
      nullif(extract_arg(g.arg_set_id, 'graph node id'), 0) AS graph_node_id
    FROM dev_agentprof_inference_kernels k
    JOIN dev_agentprof_stage_steps s USING (step_id)
    JOIN gpu_slice g ON g.id = k.kernel_id
    LEFT JOIN _dev_agentprof_stage_launches l
      ON l.launch_id = k.launch_id
      AND l.step_id = k.step_id
  )
SELECT
  e.step_id,
  e.kernel_id,
  e.launch_id,
  e.ts,
  e.dur,
  e.scope_id,
  e.graph_id,
  e.graph_node_id,
  coalesce(a.stage, n.stage) AS stage,
  coalesce(a.op, n.op) AS op,
  coalesce(a.layer_id, n.layer_id) AS layer_id,
  CASE
    WHEN e.rejected IS NOT NULL THEN e.rejected
    WHEN e.kernel_id IN (SELECT kernel_id FROM dev_agentprof_kernel_operations) THEN 'in_kernel_events'
    WHEN n.node_id IS NULL
    AND (e.graph_id IS NOT NULL
    OR e.graph_node_id IS NOT NULL
    OR (e.scope_id IS NOT NULL AND a.id IS NULL)) THEN 'unresolved_graph_node'
    WHEN e.scope_id IS NULL
    OR (n.node_id IS NOT NULL AND n.stage IS NULL) THEN 'missing_stage_scope'
    WHEN coalesce(a.stage, n.stage) IS NULL THEN 'missing_stage_label'
    WHEN coalesce(a.op, n.op) IS NULL THEN 'missing_operation_label'
  END AS attribution_gap
FROM evidence e
LEFT JOIN dev_agentprof_stage_scopes a
  ON a.id = e.scope_id
  AND a.name != 'sglang.graph_replay'
  AND e.graph_id IS NULL
  AND e.graph_node_id IS NULL
LEFT JOIN dev_agentprof_stage_scopes r
  ON r.id = e.scope_id
  AND r.name = 'sglang.graph_replay'
LEFT JOIN dev_agentprof_graph_nodes n
  ON n.file_id = e.file_id
  AND n.graph_key = r.graph_key
  AND coalesce(n.segment, 0) = coalesce(r.segment, 0)
  AND n.node_id = (e.graph_node_id & 4294967295);

-- Replay identity is local to a particular step, CPU replay and launch.
CREATE PERFETTO VIEW dev_agentprof_stage_replays AS
SELECT
  s.file_id,
  s.upid,
  s.step_id,
  a.id AS replay_id,
  k.launch_id,
  a.graph_key,
  k.graph_id,
  count(*) AS gpu_slices,
  count(DISTINCT k.graph_node_id) AS distinct_nodes,
  sum(CASE WHEN k.dur >= 0 THEN k.dur END) AS summed_gpu_ns
FROM dev_agentprof_stage_kernels k
JOIN dev_agentprof_stage_steps s USING (step_id)
JOIN dev_agentprof_stage_scopes a
  ON a.id = k.scope_id
  AND a.name = 'sglang.graph_replay'
GROUP BY
  s.step_id,
  a.id,
  k.launch_id,
  k.graph_id;

-- What the graphs that each step replayed are defined to contain. These are nodes
-- of the definition, not kernels that ran, and have no durations.
CREATE PERFETTO VIEW dev_agentprof_replay_nodes AS
SELECT
  r.step_id,
  r.file_id,
  r.graph_key,
  n.node_type,
  n.stage,
  count(*) AS graph_nodes
FROM (
  -- A step can replay a graph more than once.
  SELECT DISTINCT step_id, file_id, graph_key FROM dev_agentprof_stage_replays
) AS r
JOIN dev_agentprof_graph_nodes AS n USING (file_id, graph_key)
GROUP BY
  r.step_id,
  r.file_id,
  r.graph_key,
  n.node_type,
  n.stage;

-- GPU work of each step. A kernel is one row, unless it recorded its operations.
-- Then it is split into the average time a worker spent on each operation, the
-- `waiting` after it, and the rest of the kernel, so that the parts add up to the
-- duration of the kernel. Only the rest counts as a kernel.
CREATE PERFETTO VIEW _dev_agentprof_stage_gpu_work AS
WITH
  recorded AS (
    SELECT kernel_id, sum(work_ns + wait_ns) AS recorded_ns
    FROM dev_agentprof_kernel_operations
    GROUP BY
      kernel_id
  )
SELECT
  k.step_id,
  k.kernel_id,
  k.launch_id,
  k.kernel_id AS event_id,
  CASE WHEN r.kernel_id IS NULL THEN k.stage END AS stage,
  CASE WHEN r.kernel_id IS NULL THEN k.op END AS op,
  CASE WHEN r.kernel_id IS NULL THEN k.layer_id END AS layer_id,
  k.ts,
  CASE WHEN k.dur >= 0 THEN max(k.dur - coalesce(r.recorded_ns, 0), 0) END AS gpu_ns,
  1 AS kernels,
  k.attribution_gap
FROM dev_agentprof_stage_kernels AS k
LEFT JOIN recorded AS r USING (kernel_id)
UNION ALL
SELECT
  o.step_id,
  o.kernel_id,
  k.launch_id,
  o.slice_id,
  CASE WHEN w.waits THEN 'waiting' ELSE o.stage END,
  CASE WHEN w.waits THEN 'after ' || o.op ELSE o.op END,
  o.layer_id,
  o.ts,
  CASE WHEN w.waits THEN o.wait_ns ELSE o.work_ns END,
  0,
  NULL
FROM dev_agentprof_kernel_operations AS o
JOIN dev_agentprof_stage_kernels AS k USING (step_id, kernel_id)
CROSS JOIN (
  SELECT FALSE AS waits
  UNION ALL
  SELECT TRUE
) AS w
WHERE
  NOT w.waits
  OR o.wait_ns > 0;

-- GPU durations are summed work (streams may overlap), never elapsed time.
-- CPU self time covers explicit annotations only, not gaps between them.
CREATE PERFETTO VIEW dev_agentprof_stage_work AS
SELECT
  step_id,
  stage,
  op,
  layer_id,
  ts,
  cpu_self_ns,
  NULL AS gpu_ns,
  NULL AS kernel_id
FROM dev_agentprof_stage_scopes
WHERE
  step_id IS NOT NULL
UNION ALL
SELECT step_id, stage, op, layer_id, ts, NULL, gpu_ns, kernel_id
FROM _dev_agentprof_stage_gpu_work
UNION ALL
SELECT step_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM dev_agentprof_stage_steps;

-- A kernel that recorded its operations counts in every stage it ran.
CREATE PERFETTO VIEW dev_agentprof_step_stages AS
SELECT
  step_id,
  coalesce(stage, 'Unattributed') AS stage,
  min(ts) AS first_ts,
  sum(cpu_self_ns) AS cpu_annotation_ns,
  count(DISTINCT kernel_id) AS kernel_count,
  sum(gpu_ns) AS summed_gpu_ns
FROM dev_agentprof_stage_work
GROUP BY
  step_id,
  stage;

-- Everything recorded about one step: annotated CPU time per stage and
-- operation, and each linked GPU kernel or its recorded operations. `event_id` is the
-- slice of the kernel or operation. Each source keeps its own grain: CPU intervals
-- are never joined to individual kernels. A step without unattributed work has an
-- empty Unattributed row.
CREATE PERFETTO VIEW dev_agentprof_step_evidence AS
SELECT
  step_id,
  coalesce(stage, 'Unattributed') AS stage,
  op,
  NULL AS layer_id,
  sum(cpu_self_ns) AS cpu_ns,
  NULL AS gpu_ns,
  0 AS kernels,
  NULL AS kernel_id,
  NULL AS launch_id,
  NULL AS event_id,
  NULL AS kernel_name,
  min(ts) AS ts,
  CASE
    WHEN name = 'sglang.graph_replay' THEN 'graph_launch'
    WHEN stage IS NULL THEN 'missing_stage_label'
  END AS gap
FROM dev_agentprof_stage_scopes
WHERE
  step_id IS NOT NULL
GROUP BY
  step_id,
  stage,
  op,
  gap
UNION ALL
SELECT
  k.step_id,
  coalesce(k.stage, 'Unattributed'),
  k.op,
  k.layer_id,
  NULL,
  k.gpu_ns,
  k.kernels,
  k.kernel_id,
  k.launch_id,
  k.event_id,
  i.kernel_name,
  k.ts,
  CASE WHEN k.stage IS NULL THEN k.attribution_gap END
FROM _dev_agentprof_stage_gpu_work AS k
JOIN dev_agentprof_inference_kernels AS i USING (step_id, kernel_id)
UNION ALL
SELECT
  s.step_id,
  'Unattributed',
  NULL,
  NULL,
  NULL,
  NULL,
  0,
  NULL,
  NULL,
  NULL,
  NULL,
  NULL,
  NULL
FROM _dev_agentprof_sglang_steps AS s
WHERE
  s.step_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM dev_agentprof_stage_work AS w
    WHERE
      w.step_id = s.step_id
      AND w.stage IS NULL
      AND (w.kernel_id IS NOT NULL OR w.cpu_self_ns IS NOT NULL)
  );

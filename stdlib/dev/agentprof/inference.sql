-- SPDX-License-Identifier: Apache-2.0

-- Optional bridge from assistant messages to SGLang/Kineto. File IDs scope
-- server-local IDs; they are not the distributed trace IDs on model calls.
INCLUDE PERFETTO MODULE dev.agentprof.models;

CREATE PERFETTO TABLE _dev_agentprof_sglang_metadata AS
SELECT trace_id AS file_id, machine_id, name, str_value
FROM metadata
WHERE
  name IN ('trace_attribute.sglang_requests', 'trace_attribute.sglang_steps')
  AND json_valid(str_value)
  AND json_type(str_value) = 'array';

-- One server request per recorded entry, including requests without a harness.
CREATE PERFETTO TABLE dev_agentprof_inference_requests AS
SELECT
  m.file_id,
  m.machine_id,
  nullif(json_extract(j.value, '$.rid'), '') AS rid,
  nullif(json_extract(j.value, '$.request_id'), '') AS request_id,
  nullif(json_extract(j.value, '$.response_id'), '') AS response_id,
  json_extract(j.value, '$.prompt_tokens') AS prompt_tokens,
  json_extract(j.value, '$.completion_tokens') AS completion_tokens
FROM _dev_agentprof_sglang_metadata AS m, json_each(m.str_value) AS j
WHERE
  m.name = 'trace_attribute.sglang_requests'
  AND j.type = 'object';

-- Retain every message, but expose a drill-down key only for an unambiguous
-- match. A second populated identifier must agree. Never match by proximity.
CREATE PERFETTO TABLE dev_agentprof_inference_calls AS
WITH
  candidates AS (
    SELECT
      m.id,
      r.file_id,
      r.rid,
      CASE
        WHEN m.request_id = r.request_id THEN 'request_id'
        ELSE 'response_id'
      END AS matched_by,
      count(*) OVER (PARTITION BY r.file_id, r.rid) AS callers
    FROM dev_agentprof_messages AS m
    JOIN dev_agentprof_inference_requests AS r
      ON (m.request_id = r.request_id OR m.response_id = r.response_id)
    WHERE
      r.rid IS NOT NULL
      AND (nullif(m.request_id, '') IS NULL
      OR r.request_id IS NULL
      OR m.request_id = r.request_id)
      AND (nullif(m.response_id, '') IS NULL
      OR r.response_id IS NULL
      OR m.response_id = r.response_id)
  ),
  resolved AS (
    SELECT
      id,
      CASE WHEN count(*) = 1 AND max(callers) = 1 THEN min(file_id) END AS file_id,
      CASE WHEN count(*) = 1 AND max(callers) = 1 THEN min(rid) END AS rid,
      CASE
        WHEN count(*) = 1
        AND max(callers) = 1 THEN min(matched_by)
        ELSE 'ambiguous'
      END AS match_status
    FROM candidates
    GROUP BY
      id
  )
SELECT
  m.id AS message_id,
  m.capture_id,
  m.session,
  m.model,
  m.request_id,
  m.response_id,
  c.file_id,
  c.rid,
  coalesce(c.match_status, 'unmatched') AS match_status
FROM dev_agentprof_messages AS m
LEFT JOIN resolved AS c ON c.id = m.id;

-- Only bind a forward ID when it identifies a unique step on this machine
-- in both the metadata and the CPU trace. Track descriptor IDs are not file IDs.
CREATE PERFETTO TABLE _dev_agentprof_sglang_steps AS
WITH
  records AS (
    SELECT
      m.file_id,
      m.machine_id,
      j.value AS payload,
      json_extract(j.value, '$.forward_id') AS forward_id
    FROM _dev_agentprof_sglang_metadata AS m, json_each(m.str_value) AS j
    WHERE
      m.name = 'trace_attribute.sglang_steps'
      AND j.type = 'object'
  ),
  scoped AS (
    SELECT *, count(*) OVER (PARTITION BY machine_id, forward_id) AS copies
    FROM records
  ),
  cpu AS (
    SELECT
      min(s.id) AS step_id,
      t.machine_id,
      extract_arg(s.arg_set_id, 'debug.forward_id') AS forward_id
    FROM slice AS s
    JOIN thread_track AS t ON t.id = s.track_id
    WHERE
      s.name = 'sglang.step'
    GROUP BY
      t.machine_id,
      forward_id
    HAVING
      count(*) = 1
  )
SELECT r.file_id, r.forward_id, r.payload, cpu.step_id
FROM scoped AS r
LEFT JOIN cpu
  ON r.copies = 1
  AND cpu.machine_id = r.machine_id
  AND cpu.forward_id = r.forward_id
WHERE
  r.forward_id IS NOT NULL;

-- One row per request in the batch, not one independently timed step per request.
CREATE PERFETTO TABLE dev_agentprof_inference_steps AS
SELECT
  s.file_id,
  json_extract(j.value, '$.rid') AS rid,
  s.forward_id,
  s.step_id,
  json_extract(s.payload, '$.stage') AS stage,
  json_extract(s.payload, '$.bs') AS batch_size,
  json_extract(s.payload, '$.graph_key') AS graph_key,
  json_extract(j.value, '$.n_q') AS query_tokens,
  json_extract(j.value, '$.n_kv') AS kv_tokens
FROM _dev_agentprof_sglang_steps AS s, json_each(s.payload, '$.reqs') AS j
WHERE
  j.type = 'object'
  AND nullif(json_extract(j.value, '$.rid'), '') IS NOT NULL;

-- Step-level evidence, not exclusive per-request time. Use host containment
-- on the same thread and an explicit launch flow, never GPU time overlap:
-- asynchronous kernels can outlive the CPU step that submitted them.
CREATE PERFETTO TABLE dev_agentprof_inference_kernels AS
SELECT
  s.id AS step_id,
  launch.id AS launch_id,
  k.id AS kernel_id,
  k.name AS kernel_name,
  k.ts,
  k.dur
FROM _dev_agentprof_sglang_steps AS step
JOIN slice AS s ON s.id = step.step_id
JOIN thread_track AS st ON st.id = s.track_id
JOIN thread_track AS lt ON lt.utid = st.utid
JOIN slice AS launch
  ON launch.track_id = lt.id
  AND launch.ts >= s.ts
  AND launch.ts < s.ts + s.dur
  AND launch.dur >= 0
  AND launch.ts + launch.dur <= s.ts + s.dur
JOIN flow AS f ON f.slice_out = launch.id
JOIN gpu_slice AS k ON k.id = f.slice_in
WHERE
  launch.category IN ('cuda_runtime', 'cuda_driver', 'hip_runtime')
  AND k.render_stage_category = 2
GROUP BY
  k.id
HAVING
  count(DISTINCT s.id) = 1
  AND count(DISTINCT launch.id) = 1;

-- Recorded steps of each response with its server request. A response without a
-- recorded step keeps one row, with a NULL forward_id.
CREATE PERFETTO VIEW dev_agentprof_message_steps AS
SELECT
  c.message_id,
  c.match_status,
  r.prompt_tokens,
  r.completion_tokens,
  s.forward_id,
  s.stage,
  s.batch_size,
  s.query_tokens,
  s.kv_tokens,
  s.step_id
FROM dev_agentprof_inference_calls AS c
LEFT JOIN dev_agentprof_inference_requests AS r USING (file_id, rid)
LEFT JOIN dev_agentprof_inference_steps AS s USING (file_id, rid);

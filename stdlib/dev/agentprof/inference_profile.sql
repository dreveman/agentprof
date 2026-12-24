-- SPDX-License-Identifier: Apache-2.0

-- Recorded inference steps of each agent profile with their stage totals.
-- Separate from dev.agentprof.inference_links, because resolving stages is much
-- slower than finding the links. Needs the org.pytorch package.
INCLUDE PERFETTO MODULE dev.agentprof.inference_links;

INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;

-- One row per step and stage. Requests are collapsed before stage totals are
-- joined: a step shared by several requests must not count its kernels more
-- than once. Token counts are NULL for such a step, because they belong to one
-- request.
CREATE PERFETTO VIEW dev_agentprof_profile_steps AS
WITH
  steps AS (
    SELECT
      root_capture_id,
      span_id,
      step_id,
      forward_id,
      stage,
      batch_size,
      ts,
      group_concat(DISTINCT message_id) AS message_ids,
      CASE WHEN count(DISTINCT rid) = 1 THEN max(query_tokens) END AS query_tokens,
      CASE WHEN count(DISTINCT rid) = 1 THEN max(kv_tokens) END AS kv_tokens
    FROM dev_agentprof_linked_steps
    GROUP BY
      root_capture_id,
      span_id,
      step_id,
      forward_id,
      stage,
      batch_size,
      ts
  )
SELECT s.*, b.stage AS component, b.summed_gpu_ns
FROM steps AS s
LEFT JOIN dev_agentprof_step_stages AS b USING (step_id);

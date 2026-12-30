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
      count(DISTINCT rid) AS linked_requests,
      CASE WHEN count(DISTINCT rid) = 1 THEN max(query_tokens) END AS query_tokens,
      CASE WHEN count(DISTINCT rid) = 1 THEN max(kv_tokens) END AS kv_tokens,
      CASE WHEN count(DISTINCT rid) = 1 THEN max(prior_kv_tokens) END AS prior_kv_tokens,
      max(batch_reqs) AS batch_reqs,
      max(batch_query_tokens) AS batch_query_tokens,
      max(batch_kv_tokens) AS batch_kv_tokens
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
SELECT s.*, b.stage AS component, b.first_ts, b.summed_gpu_ns
FROM steps AS s
LEFT JOIN dev_agentprof_step_stages AS b USING (step_id);

-- One row per recorded step of each profile, with its duration on the CPU and all
-- of its GPU work.
CREATE PERFETTO VIEW dev_agentprof_profile_step_totals AS
SELECT
  p.root_capture_id,
  p.span_id,
  p.step_id,
  p.forward_id,
  p.stage,
  p.batch_size,
  p.linked_requests,
  p.query_tokens,
  p.kv_tokens,
  p.prior_kv_tokens,
  p.batch_reqs,
  p.batch_query_tokens,
  p.batch_kv_tokens,
  p.message_ids,
  p.ts,
  s.dur AS step_ns,
  sum(p.summed_gpu_ns) AS summed_gpu_ns
FROM dev_agentprof_profile_steps AS p
JOIN dev_agentprof_stage_steps AS s USING (step_id)
GROUP BY
  p.root_capture_id,
  p.span_id,
  p.step_id;

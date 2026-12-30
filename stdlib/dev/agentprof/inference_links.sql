-- SPDX-License-Identifier: Apache-2.0

-- Links agent profiles to the PyTorch Profiler spans that recorded their
-- inference. Needs the org.pytorch package. A span belongs to a profile only
-- through an identified request and a unique step slice. Traces recorded
-- together and time overlap alone are not evidence.
INCLUDE PERFETTO MODULE dev.agentprof.inference;

INCLUDE PERFETTO MODULE dev.agentprof.sessions;

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- One row per matched response and recorded step, with the profile and the
-- profiler span they belong to. Subagents count toward their root profile.
CREATE PERFETTO TABLE dev_agentprof_linked_steps AS
SELECT
  p.root_capture_id,
  cpu.span_id,
  c.message_id,
  c.model,
  s.rid,
  s.step_id,
  s.forward_id,
  s.stage,
  s.batch_size,
  s.query_tokens,
  s.kv_tokens,
  s.prior_kv_tokens,
  s.batch_reqs,
  s.batch_query_tokens,
  s.batch_kv_tokens,
  cpu.ts
FROM dev_agentprof_inference_calls AS c
JOIN _dev_agentprof_profile_captures AS p USING (capture_id)
JOIN dev_agentprof_inference_steps AS s USING (file_id, rid)
JOIN _org_pytorch_cpu_slices AS cpu ON cpu.id = s.step_id;

-- Profiler spans of each profile. Response and step counts cover the whole
-- profile, not only this span.
CREATE PERFETTO VIEW dev_agentprof_linked_spans AS
WITH
  linked AS (
    SELECT root_capture_id, span_id, group_concat(DISTINCT model) AS models
    FROM dev_agentprof_linked_steps
    GROUP BY
      root_capture_id,
      span_id
  ),
  totals AS (
    SELECT
      root_capture_id,
      count(DISTINCT message_id) AS matched_responses,
      count(DISTINCT step_id) AS recorded_steps
    FROM dev_agentprof_linked_steps
    GROUP BY
      root_capture_id
  )
SELECT
  l.root_capture_id,
  l.span_id,
  l.models,
  t.matched_responses,
  t.recorded_steps,
  s.device_work AS accelerator
FROM linked AS l
JOIN totals AS t USING (root_capture_id)
JOIN org_pytorch_span_stats AS s USING (span_id);

-- Recorded steps, usage, KV cache attribution, and profiler spans of each
-- response with an unambiguous server request.
CREATE PERFETTO TABLE dev_agentprof_message_inference AS
SELECT
  c.message_id,
  count(DISTINCT s.forward_id) AS recorded_steps,
  count(DISTINCT CASE WHEN s.stage = 'EXTEND' THEN s.forward_id END) AS prefill_steps,
  count(DISTINCT CASE WHEN s.stage = 'DECODE' THEN s.forward_id END) AS decode_steps,
  r.prompt_tokens,
  r.completion_tokens,
  r.exported_cached_tokens,
  CASE
    WHEN r.exported_cached_tokens IS NOT NULL THEN r.exported_cached_tokens
    WHEN r.prompt_tokens IS NOT NULL
    AND m.prompt_tokens = r.prompt_tokens
    AND m.cache_read_tokens IS NOT NULL
    AND m.cache_read_tokens >= 0
    AND m.cache_read_tokens <= r.prompt_tokens
    AND cc.capture_id IS NOT NULL THEN m.cache_read_tokens
  END AS kv_cached_tokens,
  CASE
    WHEN r.exported_cached_tokens IS NOT NULL THEN 'sglang_request'
    WHEN r.prompt_tokens IS NOT NULL
    AND m.prompt_tokens = r.prompt_tokens
    AND m.cache_read_tokens IS NOT NULL
    AND m.cache_read_tokens >= 0
    AND m.cache_read_tokens <= r.prompt_tokens
    AND cc.capture_id IS NOT NULL THEN 'response_usage'
    ELSE 'prior_kv_only'
  END AS kv_cache_source,
  group_concat(DISTINCT cpu.span_id) AS span_ids
FROM dev_agentprof_inference_calls AS c
LEFT JOIN dev_agentprof_messages AS m ON m.id = c.message_id
LEFT JOIN _dev_agentprof_inference_cache_captures AS cc
  ON cc.capture_id = c.capture_id
LEFT JOIN dev_agentprof_inference_requests AS r USING (file_id, rid)
LEFT JOIN dev_agentprof_inference_steps AS s USING (file_id, rid)
LEFT JOIN _org_pytorch_cpu_slices AS cpu ON cpu.id = s.step_id
WHERE
  c.rid IS NOT NULL
GROUP BY
  c.message_id,
  r.prompt_tokens,
  r.completion_tokens,
  r.exported_cached_tokens,
  m.prompt_tokens,
  m.cache_read_tokens,
  cc.capture_id;

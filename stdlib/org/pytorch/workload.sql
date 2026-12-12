-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Workload benchmark metrics from the "PyTorch Workload -> Spans -> PyTorch Workload"
-- track correlated to each Profile or Workload span in org_pytorch_spans.

-- Workload benchmark metrics matched to each Profile or Workload span.
CREATE PERFETTO TABLE org_pytorch_workload_metrics(
  -- Grouped profiler or workload span ID.
  span_id LONG,
  -- PyTorch Workload slice ID.
  id LONG,
  -- Workload slice start timestamp.
  ts TIMESTAMP,
  -- Workload slice duration.
  dur DURATION,
  -- Workload slice name ("PyTorch Workload").
  name STRING,
  -- Track name ("Spans").
  track_name STRING,
  -- Resolved 0-based span index.
  span_index LONG,
  -- Inference/training engine ("sglang", "vllm", etc.).
  engine STRING,
  -- Workload configuration label (e.g. "bs=16, isl=1024, osl=1024").
  label STRING,
  -- Latency measurement basis description.
  latency_basis STRING,
  -- Timestamp correlation basis description.
  timestamp_basis STRING,
  -- Metric basis description.
  metric_basis STRING,
  -- Output generation throughput (tokens/s).
  output_token_throughput DOUBLE,
  -- Input prefill throughput (tokens/s).
  input_token_throughput DOUBLE,
  -- Total token throughput (tokens/s).
  total_token_throughput DOUBLE,
  -- Last decode batch token throughput (tokens/s).
  last_generation_token_throughput DOUBLE,
  -- Tensor parallel degree / accelerator count.
  tp_size LONG,
  -- Configured batch size (bs).
  batch_size LONG,
  -- Max concurrent requests (C).
  max_concurrency LONG,
  -- Completed request throughput (requests/s).
  request_throughput DOUBLE,
  -- Training sample throughput (samples/s).
  samples_per_second DOUBLE,
  -- Benchmark duration in seconds.
  duration_s DOUBLE,
  -- Number of successful requests.
  successful_requests DOUBLE,
  -- Total input prompt tokens.
  input_tokens DOUBLE,
  -- Total generated output tokens.
  output_tokens DOUBLE,
  -- Mean time to first token (ms).
  mean_ttft_ms DOUBLE,
  -- Median time to first token (ms).
  median_ttft_ms DOUBLE,
  -- Standard deviation of time to first token (ms).
  std_ttft_ms DOUBLE,
  -- P90 time to first token (ms).
  p90_ttft_ms DOUBLE,
  -- P95 time to first token (ms).
  p95_ttft_ms DOUBLE,
  -- P99 time to first token (ms).
  p99_ttft_ms DOUBLE,
  -- Mean inter-token latency (ms).
  mean_ttit_ms DOUBLE,
  -- Median inter-token latency (ms).
  median_ttit_ms DOUBLE,
  -- Standard deviation of inter-token latency (ms).
  std_ttit_ms DOUBLE,
  -- P90 inter-token latency (ms).
  p90_ttit_ms DOUBLE,
  -- P95 inter-token latency (ms).
  p95_ttit_ms DOUBLE,
  -- P99 inter-token latency (ms).
  p99_ttit_ms DOUBLE,
  -- Max inter-token latency (ms).
  max_ttit_ms DOUBLE,
  -- Mean end-to-end request latency (ms).
  mean_e2e_latency_ms DOUBLE,
  -- Median end-to-end request latency (ms).
  median_e2e_latency_ms DOUBLE,
  -- Standard deviation of end-to-end request latency (ms).
  std_e2e_latency_ms DOUBLE,
  -- P90 end-to-end request latency (ms).
  p90_e2e_latency_ms DOUBLE,
  -- P95 end-to-end request latency (ms).
  p95_e2e_latency_ms DOUBLE,
  -- P99 end-to-end request latency (ms).
  p99_e2e_latency_ms DOUBLE
)
AS
WITH
  matched AS (
    SELECT
      sp.span_id,
      w.*,
      coalesce(w.explicit_index, w.ordinal_index) AS resolved_index,
      row_number() OVER (
        PARTITION BY
          sp.span_id
        ORDER BY
          CASE WHEN w.explicit_index = sp.span_index THEN 0 ELSE 1 END,
          w.ts,
          w.id
      ) AS match_rank
    FROM org_pytorch_spans AS sp
    JOIN _org_pytorch_workload_slices AS w
      ON (sp.upid = 0
      AND sp.name = 'Workload'
      AND w.id = sp.span_id
      AND w.machine_id = sp.machine_id)
      OR (sp.upid > 0
      AND sp.name != 'Workload'
      AND w.machine_id = sp.machine_id
      AND coalesce(w.explicit_index, w.ordinal_index) = sp.span_index)
  )
SELECT
  span_id,
  id,
  ts,
  dur,
  name,
  track_name,
  resolved_index AS span_index,
  CAST(extract_arg(arg_set_id, 'debug.engine') AS TEXT) AS engine,
  CAST(extract_arg(arg_set_id, 'debug.label') AS TEXT) AS label,
  CAST(extract_arg(arg_set_id, 'debug.latency_basis') AS TEXT) AS latency_basis,
  CAST(extract_arg(arg_set_id, 'debug.timestamp_basis') AS TEXT) AS timestamp_basis,
  CAST(extract_arg(arg_set_id, 'debug.metric_basis') AS TEXT) AS metric_basis,
  CAST(extract_arg(arg_set_id, 'debug.output_token_throughput') AS REAL) AS output_token_throughput,
  CAST(coalesce(
    extract_arg(arg_set_id, 'debug.input_tokens_per_second'),
    extract_arg(arg_set_id, 'debug.input_token_throughput')
  ) AS REAL) AS input_token_throughput,
  CAST(extract_arg(arg_set_id, 'debug.total_token_throughput') AS REAL) AS total_token_throughput,
  CAST(extract_arg(arg_set_id, 'debug.last_generation_tokens_per_second') AS REAL) AS last_generation_token_throughput,
  CAST(extract_arg(arg_set_id, 'debug.tp_size') AS INT) AS tp_size,
  CAST(extract_arg(arg_set_id, 'debug.batch_size') AS INT) AS batch_size,
  CAST(extract_arg(arg_set_id, 'debug.max_concurrency') AS INT) AS max_concurrency,
  CAST(extract_arg(arg_set_id, 'debug.request_throughput') AS REAL) AS request_throughput,
  CAST(extract_arg(arg_set_id, 'debug.samples_per_second') AS REAL) AS samples_per_second,
  CAST(extract_arg(arg_set_id, 'debug.duration_s') AS REAL) AS duration_s,
  CAST(extract_arg(arg_set_id, 'debug.successful_requests') AS REAL) AS successful_requests,
  CAST(extract_arg(arg_set_id, 'debug.input_tokens') AS REAL) AS input_tokens,
  CAST(extract_arg(arg_set_id, 'debug.output_tokens') AS REAL) AS output_tokens,
  CAST(extract_arg(arg_set_id, 'debug.mean_ttft_ms') AS REAL) AS mean_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.median_ttft_ms') AS REAL) AS median_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.std_ttft_ms') AS REAL) AS std_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.p90_ttft_ms') AS REAL) AS p90_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.p95_ttft_ms') AS REAL) AS p95_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.p99_ttft_ms') AS REAL) AS p99_ttft_ms,
  CAST(extract_arg(arg_set_id, 'debug.mean_ttit_ms') AS REAL) AS mean_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.median_ttit_ms') AS REAL) AS median_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.std_ttit_ms') AS REAL) AS std_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.p90_ttit_ms') AS REAL) AS p90_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.p95_ttit_ms') AS REAL) AS p95_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.p99_ttit_ms') AS REAL) AS p99_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.max_ttit_ms') AS REAL) AS max_ttit_ms,
  CAST(extract_arg(arg_set_id, 'debug.mean_e2e_latency_ms') AS REAL) AS mean_e2e_latency_ms,
  CAST(extract_arg(arg_set_id, 'debug.median_e2e_latency_ms') AS REAL) AS median_e2e_latency_ms,
  CAST(extract_arg(arg_set_id, 'debug.std_e2e_latency_ms') AS REAL) AS std_e2e_latency_ms,
  CAST(extract_arg(arg_set_id, 'debug.p90_e2e_latency_ms') AS REAL) AS p90_e2e_latency_ms,
  CAST(extract_arg(arg_set_id, 'debug.p95_e2e_latency_ms') AS REAL) AS p95_e2e_latency_ms,
  CAST(extract_arg(arg_set_id, 'debug.p99_e2e_latency_ms') AS REAL) AS p99_e2e_latency_ms
FROM matched
WHERE
  match_rank = 1;

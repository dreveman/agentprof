---
requires: [query]
---
# Compare PyTorch Profiler or Workload spans

Use this workflow to compare two `Profile` or `Workload` spans (or baseline vs.
candidate configurations, kernels, or ranks in the same trace/archive) using the
same polarity rules as the PyTorch Profiler view's **Set as baseline** feature.

## 1. Compare span, workload, and accelerator tables across spans

Load `org.pytorch.spans`, `org.pytorch.workload`, and `org.pytorch.accelerators`:

```sql
INCLUDE PERFETTO MODULE org.pytorch.spans;
INCLUDE PERFETTO MODULE org.pytorch.workload;
INCLUDE PERFETTO MODULE org.pytorch.accelerators;
SELECT * FROM org_pytorch_spans ORDER BY ts, span_id;
SELECT * FROM org_pytorch_span_stats ORDER BY span_id;
SELECT * FROM org_pytorch_workload_metrics ORDER BY span_id;
SELECT * FROM org_pytorch_accelerator_devices ORDER BY span_id, device_index, id;
```

Match the rows of all queries by `span_id`. A span without a row in
`org_pytorch_workload_metrics` has no benchmark results.

Polarity rules when computing deltas against a baseline span, rank, or kernel:

- **Higher is better**: `output_token_throughput`,
  `last_generation_token_throughput`, `total_token_throughput`,
  `input_token_throughput`, `request_throughput`, `samples_per_second`,
  `utilization_pct`, `memory_utilization_pct`, queue occupancy (`busy_time /
  dur`), and per-rank `device_busy_time`.
- **Lower is better**: `dur`, `duration_s`, step interval duration, per-rank
  `step_time` and collective kernel time, per-kernel `total` / `min_duration` /
  `max_duration`, and all `ttft_ms`, `ttit_ms`, and `e2e_latency_ms`
  percentiles.
- **Neutral**: `successful_requests`, `input_tokens`, `output_tokens`,
  `kernel_count`, `operator_calls`, `transfer_count`, and launch configuration
  parameters.
- Treat relative differences within +/- 1% as neutral noise ("about the same").
- For per-kernel comparisons across spans, load `org.pytorch.kernels` and query
  `org_pytorch_kernels` (whose total-duration column is `total`);
  `org_pytorch_spans` and `org_pytorch_span_stats` use `dur` / `kernel_time`,
  not `total`.

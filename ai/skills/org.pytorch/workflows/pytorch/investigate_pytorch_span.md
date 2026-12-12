---
requires: [query]
---
# Investigate a PyTorch Profiler span

Use this workflow as the entry point for analyzing any PyTorch Profiler
(`kineto`) or `PyTorch Workload` (`workload.pftrace`) trace, optionally merged
with a device hardware counter trace (`gpu_counters.pftrace`).

If the trace is not already loaded, follow
[querying.md]($SKILL_ROOT/infra-references/querying.md) first and start the warm
session with the `org.pytorch` PerfettoSQL package registered:

```bash
trace_processor server unix --name SESSION --daemonize \
  --add-sql-package $SKILL_ROOT/workflows/pytorch/stdlib/org/pytorch@org.pytorch \
  TRACE_FILE
```

*(If your `trace_processor` build already embeds `org.pytorch.*`, omit
`--add-sql-package`; to test local module edits on an embedded binary, pass
`--dev --override-sql-package`.)* Use the trace session identifier in place of
`SESSION` below.

## 1. Inventory captured profiler spans and summary statistics

Load `org.pytorch.spans` and `org.pytorch.steps` to inspect the captured
recording spans, rank counts, slice/kernel totals, collection coverage counts,
and `ProfilerStep#N` markers (mirrors the **Summary — What happened in this
recording?** card and **Steps** tab in the PyTorch Profiler view):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.spans;
  INCLUDE PERFETTO MODULE org.pytorch.steps;
  SELECT s.*, st.*
  FROM org_pytorch_spans AS s
  JOIN org_pytorch_span_stats AS st USING (span_id)
  ORDER BY s.ts, s.span_id;
  SELECT * FROM org_pytorch_step_markers ORDER BY span_id, ts, id;
"
```

Inspect each row:

- `span_id` is the canonical grouped span ID across concurrent rank processes
  on the same `machine_id`. `name` is `'Profile'` for spans with a `PyTorch
  Profiler` capture and `'Workload'` for spans with only a `PyTorch Workload`
  benchmark capture (`upid = 0`).
- `rank_count` reports how many rank processes were grouped into the span;
  compare against `org_pytorch_distributed_info` (`world_size`) to see if all
  ranks are loaded.
- Collection coverage flags on `org_pytorch_span_stats`: `input_calls > 0`
  (`Input metadata`), `python_calls > 0` (`Python call context`), and rows in
  `org_pytorch_memory_summary` (`Tensor memory events`).
- Consecutive `ProfilerStep#N` markers on a single step lane (`lane_count = 1`)
  bound full step intervals (`next.ts - ts` where
  `next.step_number = step_number + 1`).

To inspect multi-file trace archive members (`.tar`/`.zip` bundles), per-span
processes, and recorded `distributedInfo` metadata payloads:

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.spans;
  SELECT * FROM org_pytorch_trace_files;
  SELECT * FROM org_pytorch_span_processes ORDER BY span_id, upid;
  SELECT * FROM org_pytorch_distributed_info;
"
```

If no rows are returned from `org_pytorch_spans`, the trace contains no
`PyTorch Profiler` or `PyTorch Workload` recording spans; fall back to general
GPU or CPU Perfetto workflows.

## 2. Inspect workload throughput and latency percentiles

Load `org.pytorch.workload` to query `org_pytorch_workload_metrics` matched from
the `PyTorch Workload -> Spans -> PyTorch Workload` track (mirrors the
**Workload** tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.workload;
  SELECT * FROM org_pytorch_workload_metrics ORDER BY span_id;
"
```

Polarity rules for interpreting changes across spans:

- **Higher is better**: `output_token_throughput`, `total_token_throughput`,
  `input_token_throughput`, `request_throughput`,
  `last_generation_token_throughput`, `samples_per_second`.
- **Lower is better**: `duration_s`, and all `ttft_ms`, `ttit_ms`, and
  `e2e_latency_ms` percentiles (`mean`, `median`, `std`, `p90`, `p95`, `p99`,
  `max`).
- **Neutral (workload shape)**: `successful_requests`, `input_tokens`,
  `output_tokens` (and total tokens `input_tokens + output_tokens`).

## 3. Drill into the dominant bottleneck

- Device utilization, queue occupancy, HBM bandwidth, kernel hotspots, or
  CUDA/HIP graph replays:
  [accelerators and kernels]($SKILL_ROOT/workflows/pytorch/analyze_accelerators_and_kernels.md).
- Annotated model regions (`## forward ##`, `## backward ##`), CPU `aten::`
  operators, the GPU kernel time each operator launches, and recording/sample
  waterfalls:
  [operators and functions]($SKILL_ROOT/workflows/pytorch/analyze_operators_and_functions.md).
- Multi-rank load imbalance, collective vs. compute kernel time, and stragglers:
  [ranks and stragglers]($SKILL_ROOT/workflows/pytorch/analyze_ranks_and_stragglers.md).
- Tensor memory peaks/allocations and operator input shapes/strides:
  [memory and tensors]($SKILL_ROOT/workflows/pytorch/analyze_memory_and_tensors.md).
- Side-by-side baseline vs. candidate span, rank, or kernel comparison:
  [compare spans]($SKILL_ROOT/workflows/pytorch/compare_pytorch_spans.md).

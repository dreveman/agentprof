---
requires: [query]
---
# Analyze PyTorch annotated functions, CPU operators and the GPU kernels they launch

Use this workflow to attribute CPU self/inclusive time and GPU kernel time to
annotated regions (`user_annotation`) and PyTorch operators (`cpu_op`). Start
with [investigate a PyTorch Profiler span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md).

## 1. Inspect aggregated annotated function regions and recording timeline

Load `org.pytorch.operators` to inspect aggregated timing (`count`, `total`,
`total / count` mean, `min_duration`, `p50_duration`, `p90_duration`,
`p95_duration`, `p99_duration`, `max_duration`) for each annotated function
region, the aggregated CPU operators and GPU kernels nested inside each
function, and the span-level recording waterfall (mirrors the **Functions** tab
and **Recording timeline** on the Summary tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.operators;
  SELECT * FROM org_pytorch_functions ORDER BY span_id, total DESC, name;
  SELECT * FROM org_pytorch_function_operators ORDER BY span_id, function_name, self DESC LIMIT 30;
  SELECT * FROM org_pytorch_function_kernels ORDER BY span_id, function_name, total DESC LIMIT 30;
  SELECT *
  FROM org_pytorch_recording_waterfall(
    (SELECT span_id FROM org_pytorch_spans LIMIT 1)
  );
"
```

## 2. Inspect aggregated CPU operators and their launched GPU kernels

Query `org_pytorch_operators` and `org_pytorch_operator_kernels` to inspect
aggregated CPU self/inclusive time, call duration percentiles (`min_duration`,
`p50_duration`, `p90_duration`, `p95_duration`, `p99_duration`, `max_duration`),
and attributed GPU kernel time per operator (mirrors the **Operators** tab and
the **What operators were used the most?** summary card):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.operators;
  SELECT * FROM org_pytorch_operators ORDER BY span_id, self DESC, name LIMIT 30;
  SELECT * FROM org_pytorch_operator_kernels ORDER BY span_id, total DESC, name LIMIT 30;
"
```

Distinguish CPU-bound operators (high `self`, no rows in
`org_pytorch_operator_kernels`) from GPU-heavy dispatchers (low `self`, high
`total` in `org_pytorch_operator_kernels`).

`org_pytorch_operator_kernels` has only the kernels that an operator launched.
When a workload replays CUDA or HIP graphs (`cudaGraphLaunch` /
`hipGraphLaunch`) outside an enclosing `cpu_op`, those replayed kernels are not
attributed to an operator. Before naming the operator that launches the most GPU
time, check how much of the kernel time operators launched:

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT
    k.span_id,
    sum(k.dur) AS kernel_time,
    sum(
      iif(
        EXISTS (
          SELECT 1 FROM ancestor_slice(f.slice_out) AS a WHERE a.category = 'cpu_op'
        ),
        k.dur,
        0
      )
    ) AS operator_kernel_time
  FROM org_pytorch_kernel_instances AS k
  LEFT JOIN flow AS f
    ON f.slice_in = k.id
  GROUP BY k.span_id;
"
```

When `operator_kernel_time` is well below `kernel_time`, report the rest by the
annotated function that launched it (`org_pytorch_function_kernels` in section
1) and, for CUDA/HIP graph replays, by graph. `org_pytorch_cuda_graph_kernels`
has one row for each replayed kernel, with its `dur`:

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT span_id, graph_id, count(*) AS kernels, sum(dur) AS kernel_time
  FROM org_pytorch_cuda_graph_kernels
  GROUP BY span_id, graph_id
  ORDER BY kernel_time DESC;
"
```

A kernel is in `org_pytorch_operator_kernels` once for each operator around its
launch (`aten::linear` and the `aten::mm` it calls), so do not add up its
`total` over operators.

## 3. Drill into individual call instances and per-call waterfalls

Once you identify a hotspot or high-tail-latency function or operator in the
aggregate tables above, drill into its individual call instances via
`org_pytorch_function_instances` or `org_pytorch_operator_instances`, and
inspect a specific call instance's nested execution waterfall via
`org_pytorch_sample_waterfall(is_operator, id, include_autograd, ts, dur)`
(mirrors expanding **Call instances** and clicking a call row `#k` in the UI):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.operators;
  SELECT * FROM org_pytorch_function_instances ORDER BY dur DESC, ts LIMIT 50;
  SELECT * FROM org_pytorch_operator_instances ORDER BY dur DESC, ts LIMIT 50;
  SELECT *
  FROM org_pytorch_sample_waterfall(
    0,
    (SELECT id FROM org_pytorch_function_instances ORDER BY dur DESC LIMIT 1),
    0,
    (SELECT ts FROM org_pytorch_function_instances ORDER BY dur DESC LIMIT 1),
    (SELECT dur FROM org_pytorch_function_instances ORDER BY dur DESC LIMIT 1)
  )
  LIMIT 50;
"
```

A long function can hold thousands of operators: `total_events` is the number of
host rows, so page with `LIMIT` and `OFFSET` instead of reading them all.

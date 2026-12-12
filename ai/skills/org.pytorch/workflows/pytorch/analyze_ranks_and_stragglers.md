---
requires: [query]
---
# Analyze PyTorch distributed ranks and stragglers

Use this workflow when a profiler span groups multiple distributed ranks
(`rank_count > 1` in `org_pytorch_spans`) to detect stragglers and compare
compute vs. collective communication time across ranks. Start with
[investigate a PyTorch Profiler span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md).

## 1. Compare per-rank step time, active bounds, and device activity

Load `org.pytorch.ranks` and `org.pytorch.spans` (mirrors the **Is any of the
ranks a straggler?** card on the Summary tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.spans;
  INCLUDE PERFETTO MODULE org.pytorch.ranks;
  SELECT
    p.span_id,
    p.upid,
    p.pid,
    p.process_label,
    c.operator_calls,
    c.step_count,
    c.step_time,
    c.cpu_start,
    c.cpu_end
  FROM org_pytorch_span_processes AS p
  LEFT JOIN org_pytorch_rank_cpu_stats AS c
    ON c.span_id = p.span_id AND c.upid = p.upid
  ORDER BY p.span_id, p.upid;
"
```

- `process_label` is the rank that Kineto recorded for the process
  (`rank #N`): name each rank by it, not by its `pid`. An archive of per-rank
  traces loads as one trace, with one process for each rank.
- Compare per-rank mean step duration (`step_time / step_count`, or
  `cpu_end - cpu_start` when `step_count = 0`); a spread >= 5% between the
  slowest and fastest rank flags the slowest rank as a `straggler`.
- Cross-reference each rank's device (`device_index = rank` in
  `org_pytorch_accelerator_devices` and `org_pytorch_kernels`) to separate
  collective communication kernels (`nccl`, `rccl`, `cross_device_reduce`,
  `allreduce`, `allgather`, `reducescatter`, `broadcast`, `alltoall`,
  `ep_dispatch`, `ep_combine`) from compute kernels: the true straggler has high
  compute kernel time and low collective wait time, whereas fast ranks waiting
  at collective barriers have elevated collective kernel time.

Load `org.pytorch.accelerators` and `org.pytorch.kernels` to split the kernel
time of each rank's device:

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.accelerators;
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT
    span_id,
    device_index,
    sum(iif(is_collective, total, 0)) AS collective_kernel_time,
    sum(iif(is_collective, 0, total)) AS compute_kernel_time
  FROM (
    SELECT
      d.span_id,
      d.device_index,
      k.total,
      lower(replace(k.name, '_', '')) GLOB '*nccl*'
      OR lower(replace(k.name, '_', '')) GLOB '*rccl*'
      OR lower(replace(k.name, '_', '')) GLOB '*crossdevicereduce*'
      OR lower(replace(k.name, '_', '')) GLOB '*allreduce*'
      OR lower(replace(k.name, '_', '')) GLOB '*allgather*'
      OR lower(replace(k.name, '_', '')) GLOB '*reducescatter*'
      OR lower(replace(k.name, '_', '')) GLOB '*broadcast*'
      OR lower(replace(k.name, '_', '')) GLOB '*alltoall*'
      OR lower(replace(k.name, '_', '')) GLOB '*epdispatch*'
      OR lower(replace(k.name, '_', '')) GLOB '*epcombine*' AS is_collective
    FROM org_pytorch_accelerator_devices AS d
    JOIN org_pytorch_kernels AS k
      ON k.span_id = d.span_id AND k.ugpu = d.id
  )
  GROUP BY span_id, device_index
  ORDER BY span_id, device_index;
"
```

## 2. Inspect per-rank step/phase intervals and 48-bin device activity

To inspect per-rank step and phase (`## forward ##`, `## backward ##`,
`## optimizer ##`) intervals or 48-bin device activity windows (`busy_permille /
10.0` % busy per bin):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.ranks;
  SELECT * FROM org_pytorch_rank_step_spans ORDER BY span_id, upid, ts LIMIT 100;
  SELECT * FROM org_pytorch_rank_activity_bins ORDER BY span_id, ugpu, bin LIMIT 200;
"
```

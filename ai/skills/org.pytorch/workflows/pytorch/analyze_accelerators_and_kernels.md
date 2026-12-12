---
requires: [query]
---
# Analyze PyTorch accelerators and GPU kernels

Use this workflow to inspect device busy/empty time, queue occupancy, hardware
counter utilization (compute, memory, HBM/LLC bandwidth), top GPU kernels, and
CUDA/HIP graph replays. Start with
[investigate a PyTorch Profiler span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md)
to identify the target `span_id`.

## 1. Check accelerator utilization and memory bandwidth

Load `org.pytorch.accelerators` (mirrors the **How well was this workload
accelerated?** summary card and the per-device cards on the **Accelerator** tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.accelerators;
  SELECT
    d.*,
    u.utilization_pct,
    u.memory_utilization_pct,
    u.hbm_bytes,
    u.llc_bytes,
    u.llc_read_hit_rate_pct,
    u.peak_memory_bytes
  FROM org_pytorch_accelerator_devices AS d
  LEFT JOIN org_pytorch_accelerator_utilization AS u
    ON u.span_id = d.span_id AND u.ugpu = d.id
  ORDER BY d.span_id, d.device_index, d.id;
"
```

Key metrics and polarities:

- `busy_time`: unioned duration where at least one stream on the device was
  executing work; queue occupancy is `busy_time * 100.0 / span.dur` (**higher is
  better**), and command-buffer empty time is `max(0, span.dur - busy_time)`.
- `utilization_pct` (**higher is better**): time-weighted compute utilization
  from hardware counter tracks during the active device window.
- `memory_utilization_pct` and `hbm_bytes` (**higher is better**): sustained
  HBM/memory activity over the active kernel window (`hbm_bytes / kernel_time`
  yields sustained HBM bandwidth in GB/s; when `hbm_bytes` is absent,
  `transfer_bytes / transfer_time` yields DMA transfer bandwidth in GB/s).
- `transfer_count`, `transfer_bytes`, and `transfer_time`: DMA/memcpy/memset
  activity.

## 2. Inspect aggregated GPU kernels and CUDA/HIP graphs

Load `org.pytorch.kernels` to inspect aggregated kernel statistics (`count`,
`total`, `total / count` mean, `min_duration`, `p50_duration`, `p90_duration`,
`p95_duration`, `p99_duration`, `max_duration`) across launches of each kernel
(mirrors expanding **Device kernels** and **Execution & Timing** on the
Accelerator tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT
    span_id,
    ugpu,
    name,
    count,
    total,
    total / max(1, count) AS mean_duration,
    min_duration,
    p50_duration,
    p90_duration,
    p95_duration,
    p99_duration,
    max_duration
  FROM org_pytorch_kernels
  ORDER BY span_id, ugpu, total DESC, name
  LIMIT 30;
"
```

## 3. Drill into individual kernel launch instances and per-launch metrics

Once you identify a hotspot kernel or tail-latency outlier (`p99_duration >>
p50_duration`) in `org_pytorch_kernels`, drill into its individual launch
instances via `org_pytorch_kernel_instances` and inspect a specific launch
instance's **Occupancy**, **Launch Statistics** (`grid_size`, `workgroup_size`,
`registers_per_thread`, `shared_mem_*`), and hardware counters via
`org_pytorch_kernel_instance_metrics(slice_id)` (mirrors expanding **Launch
instances** and clicking a launch row `#k` in the UI):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT * FROM org_pytorch_kernel_instances ORDER BY dur DESC, ts LIMIT 50;
  SELECT * FROM org_pytorch_kernel_instance_metrics((SELECT id FROM org_pytorch_kernel_instances ORDER BY dur DESC LIMIT 1));
"
```

## 4. Inspect CUDA or HIP graph replays

When graph launches (`cudaGraphLaunch` or `hipGraphLaunch`) are present in
`org.pytorch.kernels` (mirrors the **CUDA graphs** / **HIP graphs** section on
the Accelerator tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.kernels;
  SELECT * FROM org_pytorch_cuda_graph_kernels ORDER BY span_id, ugpu, graph_id, ts LIMIT 100;
  SELECT * FROM org_pytorch_cuda_graph_edges LIMIT 100;
"
```

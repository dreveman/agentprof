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

```sql
INCLUDE PERFETTO MODULE org.pytorch.accelerators;
SELECT * FROM org_pytorch_accelerator_devices ORDER BY span_id, device_index, id;
SELECT * FROM org_pytorch_accelerator_utilization ORDER BY span_id, ugpu;
```

The first query has one row for each device. The second adds hardware counters:
its `ugpu` is the device `id`, and a device without a row has no counters.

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
`total`, `mean_duration`, `min_duration`, `p50_duration`, `p90_duration`,
`p95_duration`, `p99_duration`, `max_duration`) across launches of each kernel
(mirrors expanding **Device kernels** and **Execution & Timing** on the
Accelerator tab):

```sql
INCLUDE PERFETTO MODULE org.pytorch.kernels;
SELECT
  span_id,
  ugpu,
  name,
  is_collective,
  count,
  total,
  mean_duration,
  min_duration,
  p50_duration,
  p90_duration,
  p95_duration,
  p99_duration,
  max_duration
FROM org_pytorch_kernels
ORDER BY span_id, ugpu, total DESC, name
LIMIT 30;
```

`is_collective` is 1 for kernels that move data between devices, such as NCCL. Their
duration includes waiting for other ranks.

## 3. Drill into individual kernel launch instances and per-launch metrics

Once you identify a hotspot kernel or tail-latency outlier (`p99_duration >>
p50_duration`) in `org_pytorch_kernels`, drill into its individual launch
instances via `org_pytorch_kernel_instances` and inspect a specific launch
instance's **Occupancy**, **Launch Statistics** (`grid_size`, `workgroup_size`,
`registers_per_thread`, `shared_mem_*`), and hardware counters via
`org_pytorch_kernel_instance_metrics(slice_id)` (mirrors expanding **Launch
instances** and clicking a launch row `#k` in the UI):

```sql
INCLUDE PERFETTO MODULE org.pytorch.kernels;
SELECT * FROM org_pytorch_kernel_instances ORDER BY dur DESC, ts LIMIT 50;
SELECT * FROM org_pytorch_kernel_instance_metrics((SELECT id FROM org_pytorch_kernel_instances ORDER BY dur DESC LIMIT 1));
```

To compare how the heaviest kernels were launched, and what the hardware counters
showed, without choosing an instance first, read both for the sample launch of each
kernel (mirrors **Launch Statistics** of an expanded kernel):

```sql
INCLUDE PERFETTO MODULE org.pytorch.kernels;
SELECT ugpu, name, key, value
FROM org_pytorch_kernel_launch_args
WHERE name IN (SELECT name FROM org_pytorch_kernels ORDER BY total DESC LIMIT 5)
ORDER BY span_id, ugpu, name, key
LIMIT 300;
SELECT * FROM org_pytorch_kernel_counters ORDER BY span_id, ugpu, name, counter_name LIMIT 300;
```

`org_pytorch_kernel_counters` needs a counter sample while the kernel ran. No rows
means none was recorded, or that the kernels are shorter than the time between
samples. A counter is for the whole device, not only for this kernel.

## 4. Inspect CUDA or HIP graph replays

When graph launches (`cudaGraphLaunch` or `hipGraphLaunch`) are present in
`org.pytorch.kernels` (mirrors the **CUDA graphs** / **HIP graphs** section on
the Accelerator tab):

```sql
INCLUDE PERFETTO MODULE org.pytorch.kernels;
SELECT * FROM org_pytorch_cuda_graphs ORDER BY kernel_time DESC LIMIT 100;
SELECT * FROM org_pytorch_cuda_graph_kernels ORDER BY span_id, ugpu, graph_id, ts LIMIT 100;
SELECT * FROM org_pytorch_cuda_graph_edges LIMIT 100;
```

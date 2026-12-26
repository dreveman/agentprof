---
requires: [query]
---
# Analyze PyTorch distributed ranks and stragglers

Use this workflow when a profiler span groups multiple distributed ranks
(`rank_count > 1` in `org_pytorch_spans`) to detect stragglers and compare
compute vs. collective communication time across ranks. Start with
[investigate a PyTorch Profiler span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md).

## 1. Compare per-rank step time, active bounds, and device activity

Load `org.pytorch.ranks` (mirrors the **Is any of the ranks a straggler?** card on
the Summary tab). It has one row for each rank, with its process, steps and device:

```sql
INCLUDE PERFETTO MODULE org.pytorch.ranks;
SELECT * FROM org_pytorch_rank_summary ORDER BY span_id, rank;
```

- `rank` is the rank that Kineto recorded for the process: name each rank by it,
  not by its `pid`. When `rank_recorded` is 0 it is only the position of the
  process in the span. An archive of per-rank traces loads as one trace, with one
  process for each rank.
- Compare the mean step duration of each rank (`step_time / step_count`, or
  `active_end - active_start` when `step_count = 0`); a spread >= 5% between the
  slowest and fastest rank flags the slowest rank as a `straggler`.
- `collective_kernel_time` is spent in kernels that move data between devices,
  which includes waiting for other ranks; `compute_kernel_time` is the rest. The
  true straggler has high compute and low collective time, whereas fast ranks
  waiting at collective barriers have high collective time. To see which kernels
  these are, filter `org_pytorch_kernels` (`org.pytorch.kernels`) by the rank's
  `ugpu` and by `is_collective`.

## 2. Inspect per-rank step/phase intervals and 48-bin device activity

To inspect per-rank step and phase (`## forward ##`, `## backward ##`,
`## optimizer ##`) intervals or 48-bin device activity windows (`busy_permille /
10.0` % busy per bin):

```sql
INCLUDE PERFETTO MODULE org.pytorch.ranks;
SELECT * FROM org_pytorch_rank_step_spans ORDER BY span_id, upid, ts LIMIT 100;
SELECT * FROM org_pytorch_rank_activity_bins ORDER BY span_id, ugpu, bin LIMIT 200;
```

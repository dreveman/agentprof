---
type: regex
flags: i
pattern: '\b(27[.,]9\d*|28[.,]0)\s*(ms|milli)|\b(9[5-9]|100)([.,]\d+)?\s*%|GPU work[^.]{0,60}\b28\s*(ms|milli)|\b28\s*(ms|milli\w*) of (GPU|kernel)'
---
GPU work in a decode step, or its share of the time per token. The report already has the
time per token, so a bare 28 ms is no evidence. Kernels and stages give slightly
different sums.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.1f ms', SUM(summed_gpu_ns) / 1e6 / COUNT(*)) FROM dev_agentprof_profile_step_totals WHERE stage = 'DECODE';
```

---
type: regex
flags: i
pattern: '\b2[6-9]([.,]\d+)?\s*(ms|milli)|\b4[0-4]([.,]\d+)?\s*%'
---
GPU work in a decode step, or its share of the step. Kernels and stages give slightly
different sums.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.0f ms', SUM(summed_gpu_ns) / 1e6 / COUNT(*)) FROM dev_agentprof_profile_step_totals WHERE stage = 'DECODE';
```

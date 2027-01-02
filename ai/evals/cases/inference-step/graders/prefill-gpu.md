---
type: regex
flags: i
pattern: '3[89]([.,]\d+)?\s*(ms|milli)'
---
GPU work of the prefill step.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.1f ms', avg(summed_gpu_ns) / 1e6) FROM dev_agentprof_profile_step_totals WHERE stage = 'EXTEND';
```

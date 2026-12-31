---
type: regex
flags: i
pattern: '5[4-7]([.,]\d+)?\s*(ms|milli)'
---
Mean GPU work of a prefill step. It varies from 30 to 138 ms with the length of the input.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.1f ms', avg(summed_gpu_ns) / 1e6) FROM dev_agentprof_profile_step_totals WHERE stage = 'EXTEND';
```

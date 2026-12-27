---
type: regex
flags: i
pattern: '2[78]([.,]\d+)?\s*(ms|milli)'
---
Mean GPU work of a decode step. Without memory copies it is 27 ms, which is fine too.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.1f ms', avg(summed_gpu_ns) / 1e6) FROM dev_agentprof_profile_step_totals WHERE stage = 'DECODE';
```

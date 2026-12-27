---
type: regex
flags: i
pattern: '6[5-7]([.,]\d+)?\s*(ms|milli)'
---
How long a decode step takes. Without this, the last question has no evidence.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT printf('%.1f ms', avg(step_ns) / 1e6) FROM dev_agentprof_profile_step_totals WHERE stage = 'DECODE';
```

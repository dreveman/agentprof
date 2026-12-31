---
type: regex
flags: i
pattern: '10[23]([.,]\d+)?\s*(s|sec)|1[.,]7\s*min|1\s*min(utes?)?,?\s*(and\s*)?4[23]'
---
Duration of the slower run.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.1f s', max(duration_ms) / 1e3) FROM dev_agentprof_session_details;
```

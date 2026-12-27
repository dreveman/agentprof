---
type: regex
flags: i
pattern: '21[56]([.,]\d+)?\s*(s|sec)|3[.,]6\s*min|3\s*min(utes?)?,?\s*(and\s*)?3[56]'
---
Duration of the slower run.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.1f s', max(duration_ms) / 1e3) FROM dev_agentprof_session_details;
```

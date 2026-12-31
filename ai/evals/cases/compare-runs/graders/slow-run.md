---
type: regex
flags: i
pattern: '109[.,]9\d*\s*(s|sec)|11[01]([.,]\d+)?\s*(s|sec)|1[.,]8\d*\s*min|1\s*min(utes?)?,?\s*(and\s*)?(49|5[01])'
---
Duration of the slower run.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.1f s', max(duration_ms) / 1e3) FROM dev_agentprof_session_details;
```

---
type: regex
flags: i
pattern: '5[01]([.,]\d+)?\s*(s|sec)'
---
Duration of the reviewer, the longest subagent.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.0f s', duration_ms / 1e3) FROM dev_agentprof_session_details WHERE is_subagent ORDER BY duration_ms DESC LIMIT 1;
```

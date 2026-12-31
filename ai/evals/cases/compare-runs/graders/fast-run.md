---
type: regex
flags: i
pattern: '8[.,][89]\d*\s*(s|sec)|10[.,][23]\d*\s*(s|sec)|\b[89]\s*(s|sec)'
---
Duration of the faster run.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.1f s', min(duration_ms) / 1e3) FROM dev_agentprof_session_details;
```

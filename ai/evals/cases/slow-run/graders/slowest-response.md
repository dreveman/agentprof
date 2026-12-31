---
type: regex
flags: i
pattern: '28[.,][23]\d*\s*(s|sec)|28[,.]?23\d'
---
Duration of the slowest response.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT printf('%.1f s', duration_ms / 1e3) FROM dev_agentprof_responses ORDER BY duration_ms DESC LIMIT 1;
```

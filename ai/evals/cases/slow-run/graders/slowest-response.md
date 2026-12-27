---
type: regex
flags: i
pattern: '41[.,][34]\d*\s*(s|sec)|41[,.]?36\d'
---
Duration of the slowest response.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT printf('%.1f s', duration_ms / 1e3) FROM dev_agentprof_responses ORDER BY duration_ms DESC LIMIT 1;
```

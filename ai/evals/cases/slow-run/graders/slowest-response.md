---
type: regex
flags: i
pattern: '(20[.,]9\d*|21)\s*(s|sec)|20[,.]?91\d'
---
Duration of the slowest response.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT printf('%.1f s', duration_ms / 1e3) FROM dev_agentprof_responses ORDER BY duration_ms DESC LIMIT 1;
```

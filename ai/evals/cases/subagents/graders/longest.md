---
type: regex
flags: i
pattern: '137([.,]\d+)?\s*(s|sec)|2\s*min(utes?)?,?\s*(and\s*)?17'
---
Duration of the reviewer, the longest subagent.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.0f s', duration_ms / 1e3) FROM dev_agentprof_session_details WHERE is_subagent ORDER BY duration_ms DESC LIMIT 1;
```

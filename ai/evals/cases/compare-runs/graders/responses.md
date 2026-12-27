---
type: regex
flags: i
pattern: '\b30\b'
---
Model responses of the slower run. The faster one has 4.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT max(responses) FROM dev_agentprof_session_details;
```

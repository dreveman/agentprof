---
type: regex
flags: i
pattern: '\b15\b'
---
Model responses of the slower run. The faster one has 3.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT max(responses) FROM dev_agentprof_session_details;
```

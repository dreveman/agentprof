---
type: regex
flags: i
pattern: '13[.,]\d+\s*(s|sec)|\b13\s*(s|sec)'
---
Implementation and tests overlapped. The implementation started last and ended first, so its duration is the overlap.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT printf('%.1f s', duration_ms / 1e3) FROM dev_agentprof_session_details WHERE role GLOB '*implementation';
```

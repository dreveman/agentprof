---
type: regex
flags: i
pattern: '7[45]([.,]\d+)?\s*(s|sec)|74[,.]?84\d|(98|99)([.,]\d+)?\s*%'
---
Almost all of the time went to model responses. Seconds or a share are both fine.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.activity;
SELECT printf('%.1f s', models_only_ms / 1e3) FROM dev_agentprof_activity_summary;
```

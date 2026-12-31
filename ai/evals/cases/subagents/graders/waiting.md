---
type: regex
flags: i
pattern: '5[89]([.,]\d+)?\s*(s|sec)|(69|70)([.,]\d+)?\s*%'
---
The main agent waited for its subagents most of the time.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT printf('%.0f s', work_ms / 1e3) FROM dev_agentprof_profile_tools WHERE tool = 'wait_subagents';
```

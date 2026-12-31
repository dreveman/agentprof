---
type: regex
flags: i
pattern: '8[67]([.,]\d+)?\s*(s|sec)|(1[.,]4[45]|1\s*min(utes?)?,?\s*(and\s*)?2[67])|(72|73)([.,]\d+)?\s*%'
---
The main agent waited for its subagents most of the time.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT printf('%.0f s', work_ms / 1e3) FROM dev_agentprof_profile_tools WHERE tool = 'wait_subagents';
```

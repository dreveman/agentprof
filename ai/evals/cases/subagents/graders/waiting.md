---
type: regex
flags: i
pattern: '228([.,]\d+)?\s*(s|sec)|(3[.,]8|3\s*min(utes?)?,?\s*(and\s*)?48)|(79|80)([.,]\d+)?\s*%'
---
The main agent waited for its subagents most of the time.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT printf('%.0f s', work_ms / 1e3) FROM dev_agentprof_profile_tools WHERE tool = 'wait_subagents';
```

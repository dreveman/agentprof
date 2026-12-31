---
type: regex
flags: i
pattern: '62[23]([.,]\d+)?\s*(ms|milli)|0[.,]62[23]?\d*\s*(CPU[- ])?(s|sec)|377([.,]\d+)?\s*(ms|milli)'
---
CPU time of the agent and the programs it started, or 377 ms for the programs alone.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT printf('%.0f ms', harness_cpu_ms + child_cpu_ms) FROM dev_agentprof_system_profile_summary;
```

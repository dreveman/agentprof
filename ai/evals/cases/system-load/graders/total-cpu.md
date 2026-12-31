---
type: regex
flags: i
pattern: '1[,.]?74[56]([.,]\d+)?\s*(ms|milli)|1[.,]7[45]\d*\s*(CPU[- ])?(s|sec)|63[67]([.,]\d+)?\s*(ms|milli)'
---
CPU time of the agent and the programs it started, or 637 ms for the programs alone.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT printf('%.0f ms', harness_cpu_ms + child_cpu_ms) FROM dev_agentprof_system_profile_summary;
```

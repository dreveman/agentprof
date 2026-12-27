---
type: regex
flags: i
pattern: '93[56]([.,]\d+)?\s*(ms|milli)|0[.,]9[34]?\d*\s*(CPU[- ])?(s|sec)|380([.,]\d+)?\s*(ms|milli)'
---
CPU time of the agent and the programs it started, or 380 ms for the programs alone.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT printf('%.0f ms', harness_cpu_ms + child_cpu_ms) FROM dev_agentprof_system_profile_summary;
```

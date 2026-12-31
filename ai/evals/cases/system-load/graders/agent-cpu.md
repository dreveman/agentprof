---
type: regex
flags: i
pattern: '1[,.]?10[89]([.,]\d+)?\s*(ms|milli|\|)|1[.,]1[01]\d*\s*(s|sec)|662([.,]\d+)?\s*(ms|milli)'
---
CPU time of the agent process. 662.4 ms of it are in the main thread, so an answer that
lists the threads is fine too. In a table, the unit can be in the header.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT printf('%.0f ms', harness_cpu_ms) FROM dev_agentprof_system_profile_summary;
```

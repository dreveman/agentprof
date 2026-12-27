---
type: regex
flags: i
pattern: '55[67]([.,]\d+)?\s*(ms|milli|\|)|0[.,]5[56]\d*\s*(s|sec)|49[23]([.,]\d+)?\s*(ms|milli)'
---
CPU time of the agent process. 493 ms of it are in the main thread, so an answer that
lists the threads is fine too. In a table, the unit can be in the header.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT printf('%.0f ms', harness_cpu_ms) FROM dev_agentprof_system_profile_summary;
```

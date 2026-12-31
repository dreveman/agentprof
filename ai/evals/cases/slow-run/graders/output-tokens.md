---
type: regex
flags: i
pattern: '\b653\b'
---
Output tokens of that response: the evidence for why it was slow.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT output_tokens FROM dev_agentprof_responses ORDER BY duration_ms DESC LIMIT 1;
```

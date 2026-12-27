---
type: regex
flags: i
pattern: 'dense[_ -]?ffn|feed[- ]?forward|\bffn\b|\bmlp\b'
---
The part of the model with the most GPU work, in both kinds of step.

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT component FROM dev_agentprof_profile_steps GROUP BY component ORDER BY sum(summed_gpu_ns) DESC LIMIT 1;
```

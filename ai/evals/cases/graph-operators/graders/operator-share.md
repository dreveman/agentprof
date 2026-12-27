---
type: regex
flags: i
pattern: '0[.,]1[56]\d*\s*(ms|milli)|16[01]([.,]\d+)?\s*(us|µs|μs|micro)|0[.,]2\d*\s*%|99[.,][78]\d*\s*%'
---
Operators launched only 0.2% of the GPU time.

```sql
INCLUDE PERFETTO MODULE org.pytorch.operators;
SELECT printf('%.1f%%', 100.0 * operator_kernel_time / kernel_time) FROM org_pytorch_operator_kernel_coverage;
```

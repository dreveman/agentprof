---
type: regex
flags: i
pattern: '70[.,][89]\d*\s*(ms|milli)|70[,.]?8\d\d|99[.,][78]\d*\s*%'
---
Kernel time of the replayed CUDA graph.

```sql
INCLUDE PERFETTO MODULE org.pytorch.kernels;
SELECT printf('%.1f ms', kernel_time / 1e6) FROM org_pytorch_cuda_graphs;
```

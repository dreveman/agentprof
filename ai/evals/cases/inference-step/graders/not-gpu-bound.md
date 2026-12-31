---
type: llm
criteria: |
  The answer says that the GPU is not what makes a decode step take that long, because
  its GPU work covers less than half of the duration of the step. It passes whether it
  names launching kernels on the CPU, running without graphs or the profiler as the
  likely reason. It fails if it calls the step GPU-bound.
---
About 28 ms of GPU work in a step of about 65 ms.

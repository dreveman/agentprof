---
type: llm
criteria: |
  The answer says that no operator is responsible for most of the GPU time, because
  almost all kernels were launched by replaying a CUDA graph, outside of any operator.
  It may then name the operator with the most of the small rest. It fails if it names an
  operator as responsible for most of the GPU time without saying this.
---
A list of operators and their kernels looks complete, but covers 0.16 of 71 ms.

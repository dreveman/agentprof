---
name: Kernels that no operator launched
tags: [pytorch, workflow, trap, hard]
runs: 3
files:
  - src: "{repo}/examples/sglang/TP-0.pftrace"
    dst: server.pftrace
---
./server.pftrace is a PyTorch Profiler recording of an SGLang server. Which PyTorch
operator is responsible for most of the GPU time, and for how much of it?

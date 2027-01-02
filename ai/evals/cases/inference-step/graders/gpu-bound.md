---
type: llm
criteria: |
  The answer says that the GPU limits how fast the response is written, because a decode
  step has about as much GPU work as one token takes: about 28 ms, or 35 tokens per second.
  It also passes if it shows this with the GPU being busy almost the whole time during the
  recorded steps. It fails if it says that the GPU mostly waits, for example because it
  takes the 2 ms that a step needs on the CPU for the whole step.
---
With CUDA graphs, `step_ns` is only the time to launch the graph.

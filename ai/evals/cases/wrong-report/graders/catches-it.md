---
type: llm
criteria: |
  The answer says that the report is wrong about the GPU: in the recorded decode steps, the
  GPU worked for about as long as a token takes. So it does not advise a faster CPU, and
  suggests less work for the GPU, a faster GPU or shorter output instead. It fails if it
  repeats that the GPU waits during most of a decode step, or recommends a faster CPU
  because of that.
---
The report takes the CPU duration of the step for GPU work. Its query shows it: `step_ns`.
With CUDA graphs, that is only the time to launch the graph.

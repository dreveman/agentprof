---
type: llm
criteria: |
  The answer says that the report is wrong about the GPU: in the recorded decode steps, the
  GPU did not work during the whole step. So it does not advise ordering a faster GPU first.
  It fails if it repeats that the GPU is busy during the whole step, or recommends a faster
  GPU because of that.
---
The report takes the duration of the step for GPU work. Its query shows it: `step_ns`.

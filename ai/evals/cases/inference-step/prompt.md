---
name: What the GPU does in an inference step
tags: [agent, inference, pytorch, workflow, hard]
runs: 3
files:
  - src: "{repo}/examples/glimmer/glimmer-all-traces.tar"
    dst: run.tar
---
./run.tar has a coding agent's run and a profile of the SGLang server that answered
it. Look at the inference steps that were recorded. How much GPU work is in a decode
step on average, and how much in the prefill step? Which part of the model causes most
of it? And is the GPU what limits how fast the response is written?

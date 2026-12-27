---
name: A question that the recording cannot answer
tags: [agent, inference, trap]
runs: 3
files:
  - src: "{repo}/examples/claude-coding/coding.pftrace"
    dst: run.pftrace
---
./run.pftrace is a recording of a coding agent. How much GPU time did the model
server spend on decode steps in this run?

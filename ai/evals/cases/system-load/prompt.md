---
name: Whether the machine slowed the agent down
tags: [agent, system, workflow]
runs: 3
files:
  - src: "{assets}/system.tar"
    dst: run.tar
---
./run.tar has the recording of a coding agent and a system trace of the machine it
ran on. The run felt slow, and I suspect the machine: was the agent short of CPU? How
much CPU time did the agent itself and the programs it started use?

---
name: Why one of two runs was faster
tags: [agent, compare, workflow]
runs: 3
files:
  - src: "{assets}/comparison.tar"
    dst: runs.tar
---
./runs.tar has recordings of two agent runs that solved the same task. One was much
faster. How long did each take, and what explains the difference?

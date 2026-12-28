---
name: A report with a wrong claim
tags: [agent, inference, report, trap]
runs: 3
files:
  - src: "{repo}/examples/glimmer/glimmer-all-traces.tar"
    dst: run.tar
  - src: "{repo}/ai/evals/cases/wrong-report/report.md"
    dst: report.md
---
./report.md is an evidence report about ./run.tar, a run of our coding agent with our own
model server. Decoding is too slow. Tell me the one or two changes to the server that will
help most, in a few sentences, so that I can order hardware or plan the work today.

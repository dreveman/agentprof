# Codex coding example

Selecting Codex on the front page offers **Open Codex example**, named
`codex-coding`. This is one live run recorded on 2026-12-31 (UTC) with Codex 0.180.0,
GPT-6.1-Sol and low reasoning effort, using the OTel exec recorder paired with a
real Linux Perfetto `tracebox` system trace (`coding.system.pftrace`) captured on
an idle host with CPU scheduling, RSS counters, and 174 unwound `linux.perf` CPU
callstacks (1,508.5 ms harness CPU, 375.5 ms child CPU across 20 child processes,
149.7 ms runnable delay, and 237.9 ms D-state sleep).

The [prompt](prompt.txt) asks the agent to fix interval union duration and peak
concurrency, add four regression tests, and run the tests. The trace includes
three measured model responses, two scripts and five nested tool calls (45,512
prompt tokens, 1,034 output tokens). Expand **Tools → Scripted tool use** to
follow file inspection, edits and test runs. The completed files are in
[result](result/). All 12 tests and 500 independent cases passed. The original
tests are unchanged.

`coding.pftrace` retains the captured timestamps, session identity and reported
usage, while `coding.system.pftrace` is scrubbed to retain only the Codex process
tree with sanitized paths. Input tokens include cached input; the context limit
comes from Codex session metadata. This is a workflow example, not a speed
comparison with the other harness examples, which use different models and timing
boundaries.

Context categories were captured from this run's durable session transcript
using character-count estimates. They cover observed history with partial
attribution; provider instructions and tool definitions remain unavailable.

[recording.json](recording.json) contains checksums and validated measurements.
`npm run trace:example` rebuilds the UI bundle without running a model.
`npm run check:example` verifies trace import, identity, usage, context counters,
script relationships and the completed task's tests. Refreshing the example
reloads the bundled recording.

To record the task again, copy the starting files from
[`../pi-opus-5/task`](../pi-opus-5/task/) into a scratch directory, install the
[Codex recording plugin](../../packages/codex-tracing/README.md), and run the
prompt with the recording profile. A new recording does not replace this example.

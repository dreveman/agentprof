# Claude Code coding example

Selecting Claude Code on the front page offers **Open Claude Code example**,
named `claude-code-coding`. This is the standalone Claude Code session from the
existing [Pi codemode comparison](../harness-comparison/README.md), recorded on
2026-12-31 (UTC) with Claude Code 2.1.358 and Haiku 5.5, with thinking disabled.

The [prompt](prompt.txt) asks the agent to fix interval union duration and peak
concurrency, add four regression tests, and run the tests. The trace shows the
initial failing tests, file edits, and successful verification: four measured
responses, seven tool calls, 44,583 prompt tokens, 2,466 output tokens, and
$0.0033 recorded USD cost. The completed files are in [result](result/).
All 12 tests and 500 independent cases passed. The original tests are unchanged.

`coding.pftrace` is the direct recording from the native Claude Code plugin,
with no path redactions required (recorded in an isolated scratch workspace).
Context composition comes from native breakdowns, with partial item attribution
from session messages. Model request durations use the native LLM hooks;
`prompt_tokens` and `cost_usd` are recorded directly alongside uncached input
and cache read/write counts.

Distributed result files have Apache-2.0 headers; original captured source hashes
are retained in the manifest.

[recording.json](recording.json) contains checksums and validated measurements.
`npm run trace:example` rebuilds the UI bundle without running a model.
`npm run check:example` verifies trace import, identity, usage, context counters,
tool arguments and the completed task's tests. Refreshing the example reloads
the bundled recording.

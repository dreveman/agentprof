# Antigravity coding example

Selecting Antigravity on the front page offers **Open Antigravity example**,
named `antigravity-coding`. This is one live run recorded on 2027-01-01 (UTC)
with Google Antigravity 1.6.7 and `gemini-4-neon-low` using the native
recording plugin, paired with a real Linux Perfetto `tracebox` system trace
(`coding.system.pftrace`) captured on an idle host with CPU scheduling, RSS
counters, and 35 unwound `linux.perf` CPU callstacks (408.0 ms harness CPU,
1,639.8 ms child CPU across 46 child processes, 218.0 ms runnable delay, and
42.6 ms D-state sleep).

The [prompt](prompt.txt) is the same bounded interval task as the Claude Code,
Codex, and Muse Code examples: fix interval union duration and peak
concurrency, add four regression tests, and run the tests. The trace completes
in 4 measured model responses and 6 tool calls (62,170 prompt tokens including
40,868 cached tokens, and 2,325 output tokens), passing all 12 tests and 500
independent frozen-input cases. The completed files are in [result](result/),
and the original tests are unchanged.

The plugin captured lifecycle hook timings (`PreInvocation`/`PostInvocation`,
`PreToolUse`/`PostToolUse`), process identity, and monotonic clocks during the
run, then joined them with the Antigravity session transcript on exit.
`coding.pftrace` retains the captured timestamps, session identity, and
reported usage, while `coding.system.pftrace` is scrubbed to retain only the
Antigravity process tree with sanitized paths.

Context categories were estimated from the session transcript with partial item
attribution. Category estimates remain independent of reported model usage.

[recording.json](recording.json) pins both traces, the prompt, and resulting
source files by SHA-256. `npm run trace:example` rebuilds the UI bundle without
running a model, and `npm run check:example` verifies trace import, identity,
usage, context counters, system trace health, and the completed task's tests.

To record the task again, copy the starting files from
[`../pi-opus-5/task`](../pi-opus-5/task/) into a scratch directory, install the
[Antigravity recording plugin](../../packages/agy-tracing/README.md), and run
the prompt. A new recording does not replace this example.

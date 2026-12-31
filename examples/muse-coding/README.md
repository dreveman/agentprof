# Muse Code coding example

A live Muse Code 1.5.5-R11585.1 run recorded on 2026-12-31 (UTC) using
`muse-ember-1.1` with low effort and the native recording plugin, paired with a
real Linux Perfetto `tracebox` system trace (`coding.system.pftrace`) captured
on an idle host with CPU scheduling, RSS counters, and 232 unwound `linux.perf`
CPU callstacks (1,683.2 ms harness CPU, 696.2 ms child CPU across 23 child
processes, and 343.7 ms runnable delay).
The prompt is the same bounded interval task as the Claude Code and Codex examples.
The run completes in 5 responses and 6 tool calls (196,973 prompt tokens, 1,590
output tokens), passing all 12 tests and 500 independent frozen-input cases.

The recording includes the main session. One background reminder session
has no retained log in this Muse build; its
usage is unknown and the UI reports that gap. Do not use this trace as a complete
cost comparison between harnesses.

The plugin captured process identity, clocks, start time and model settings during
the run. The native journal was exported by the plugin when the process exited,
retaining the recorded boundaries and measured durations.
Only workspace and home path strings were sanitized, and the companion system
trace was scrubbed to retain only the Muse process tree. The recording manifest
pins both traces, the prompt and resulting source files by SHA-256.

Context composition was captured from native request-lane byte
counts, with partial item attribution from the journal. The estimates use
bytes/4; reported model usage is independent. The breakdown preserves measured timings and usage; unavailable reminder
sessions are not assigned estimated usage.

# Direct and codemode: CI failure audit

Two real Pi sessions audit the same 192 failed tests from a **synthetic CI API
replay**, using the identical [prompt](prompt.txt). Each makes 196 CI requests
to list failures and retrieve their histories, then classifies failures by
owner and reports the five slowest new failures. Both [answers](answers.json)
match the independent [expected result](expected.json).

Recorded sequentially on an idle host on 2026-12-31 with Pi 1.12.0 and
`anthropic/claude-opus-5-6` at high effort under one shared Linux Perfetto
`tracebox` system trace (`codemode.system.pftrace` with CPU scheduling, RSS
counters, and `linux.perf` CPU callstacks). This offline fixture preserves both
sessions with native context composition and per-response 4-way USD cost
breakdowns.

| Measurement | Direct tools | Codemode |
| --- | ---: | ---: |
| Wall time, including process startup/exit | 111.4 s | 10.3 s |
| Recorded window | 109.9 s | 8.9 s |
| Output tokens | 16,177 | 1,101 |
| Prompt tokens | 691,707 | 7,242 |
| Cost (USD) | $0.8811 | $0.0447 |
| Peak request tokens | 87,309 | 4,414 |
| Responses | 15 | 2 |
| CI requests | 196 | 196 |
| Bash calls | 1 | 0 |
| Scripts | 0 | 1 |
| CPU perf callstack samples | 193 | 100 |

Both variants have the same CI tools and bash for local calculations, with up
to 16 requests in flight. Codemode exposes those tools through JavaScript
scripts with persistent state. Tool results are complete and no artificial
delays or failures are injected. Both answers are correct. Provider latency
and cache state were not controlled.

The trace bytes are unchanged from the original recordings. They include the
prompt, original tool arguments, JavaScript source and line counts, usage,
model metadata, and all 196 script-to-tool flow chains. Neither capture has
dropped events, lane overflows, incomplete operations, or import errors. The
scripted session has the generic `codemode` session label.

[recording.json](recording.json) records session identities, checksums, and
counts verified against the original Pi event streams. `tool-arguments.json`
retains the actual call inputs for offline checks; it does not infer intent or
modify the recordings. [snapshot.json](snapshot.json) contains the replay data.
Raw conversations and scratch files are excluded from the repository.

Input counters preserve the provider's uncached input usage: 32 tokens for the
direct session and 8 for codemode. Total prompt tokens, cache-read/write usage,
and 4-way USD costs are retained directly on response annotations.

`npm run trace:example` merges these sessions into the offline fixture
`artifacts/examples/agentprof-codemode-example.pftrace`. The UI now features
the [Pi and Claude Code comparison](../harness-comparison/README.md).
To record another comparison with your Pi credentials:

```sh
npm run trace:record-codemode -- --cases 192 --rounds 3
```

The runner checks every answer and request log, saves results under
`artifacts/experiments/`, and leaves the reviewed bundle for explicit updates.
Other extensions, skills, context files, prompt templates, and themes are
disabled. With `--no-extensions`, it explicitly adds `-e builtin:codemode`.

# Pi and Claude Code: bounded coding task

The UI's **Open Pi vs Claude Code example**, named `pi-vs-claude-code`, contains
two sessions recorded on 2026-12-31 (UTC): one with Pi codemode only and one
with Claude Code.
Both use the same [prompt](prompt.txt), starting files and
`anthropic/claude-haiku-5-5` model, with thinking off.

The task fixes an interval-summary function and adds four regression tests.
Both sessions passed all 12 tests and an independent 500-case oracle
for union duration, concurrency and input non-mutation.

The bundled example is one TAR archive containing two recordings,
`pi-codemode.pftrace` and `claude-code.pftrace` — one file per capture,
loaded through a single buffer. The UI loads both
members together through Perfetto's multi-file import, so the two
sessions appear in one view with their original clocks preserved, while each
recording stays a separate file with its own capture, session, and checksum
(see `recording.json`).

| Measurement | Pi codemode only | Claude Code |
| --- | ---: | ---: |
| Recorded window | 6.9 s | 12.1 s |
| Responses | 3 | 4 |
| Prompt tokens | 14,466 | 44,583 |
| Output tokens | 1,463 | 2,466 |
| Cost (USD) | $0.0016 | $0.0033 |
| Scripts | 2 | 0 |
| Underlying tool calls | 6 | 7 |

The Pi session has the `codemode` label and includes a full 4-way USD cost
breakdown (input, cache write, cache read, output). In **Tools → Scripted tool
use**, expand its two scripts to follow six nested calls into the timeline. Both
sessions include context composition captured during their runs.

## Measurement boundaries

Pi response spans begin after response headers; Claude Code's native LLM hooks
record whole requests. Response-only tokens/s and model-busy values use different
boundaries. Include Pi's request spans when comparing full model exchange time.
Context composition uses Pi's outgoing messages and Claude's native breakdown,
with partial item attribution. Reported totals are independent of these estimates.
Input counters retain uncached usage; cache reads and writes are separate
response annotations.

## Record another batch

Recorded with Pi 1.12.0 and Claude Code 2.1.358. Use authenticated CLIs to run:

```sh
python3 tools/experiments/harness-comparison/run.py --cases coding --rounds 3 \
  --variants pi-codemode claude-code --output artifacts/experiments/my-comparison
node_modules/.bin/bun tools/experiments/harness-comparison/analyse.ts artifacts/experiments/my-comparison
```

See the [experiment documentation](../../tools/experiments/harness-comparison/README.md)
for validation. A new batch does not replace this reviewed example. Raw
conversations, credentials and scratch workspaces are excluded from the repo.

`npm run trace:example` rebuilds the UI bundle without calling a model.
`npm run check:example` validates source checksums, session identity, usage,
context composition, nested tools, flows and import health.

Open Claude Code's tools compared with Pi's, next to the timeline:
`https://ui.agentprof.dev/#!/?agentprof_example=comparison&example_state=compare-tools`

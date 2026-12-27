# Pi and Claude Code: bounded coding task

The UI's **Open Pi vs Claude Code example**, named `pi-vs-claude-code`, contains
two sessions recorded on 2026-10-08 (UTC): one with Pi codemode only and one
with Claude Code.
Both use the same [prompt](prompt.txt), starting files and
`anthropic/claude-haiku-4-5-20251001` model, with thinking off.

The task fixes an interval-summary function and adds four regression tests.
Both sessions passed all 12 tests and an independent 500-case oracle
for union duration, concurrency and input non-mutation.

The bundled example is one TAR archive containing two recordings,
`pi-codemode.pftrace` and `claude-code.pftrace` — one file per capture,
loaded through a single buffer. The UI loads both
members together through Perfetto's multi-file import, so the two
sessions appear in one view with their original clocks and the gap
between them preserved, while each recording stays a separate file with
its own capture, session, and checksum (see `recording.json`). The TAR
was produced by splitting the previously bundled single merged file by
capture root in a one-off migration (the merged file is retained in git history): packet bytes are
preserved except for per-file sequence-id renumbering, clock snapshots
are duplicated into both members, and the split is verified by reloading
the members together and comparing sessions, usage, and tool counts
against the merged recording.

This bundled recording predates the classification step now in the
experiment runner: the current prompt in `run.py` additionally requires
classifying eight fixed interval cases and writing `classification.json`,
with Pi classifying them through the GPT-6 Luna decision model
(`openai/gpt-6-luna`) in codemode while Claude Code classifies them with
its chat model, both using the same Haiku 4.5 main model (Pi by its
catalog alias `claude-haiku-4-5`). Before replacing this bundle with a
new batch, verify that paths in tool arguments are sanitized and that
every trace passes `npm run check:example`.

| Measurement | Pi codemode only | Claude Code |
| --- | ---: | ---: |
| Elapsed time | 16.9 s | 23.3 s |
| Recorded window | 16.4 s | 22.2 s |
| Responses | 6 | 9 |
| Output tokens | 1,637 | 2,023 |
| Scripts | 5 | 0 |
| Underlying tool calls | 6 | 9 |

Elapsed time includes CLI startup and shutdown; Claude trace publication may
finish after CLI exit.

Original clocks and timestamps are retained, including the gap between the two
sessions. The aggregate wall window therefore includes that gap;
compare the session rows' recorded windows for each task's elapsed work.

The Pi session has the `codemode` label. In **Tools → Scripted tool use**, expand
one of its five scripts to follow six nested calls into the timeline. Both
sessions include context composition captured during their runs. Local
workspace and home paths were sanitized; measurements, usage and session IDs
are unchanged.

## Measurement boundaries

Pi response spans begin after response headers; Claude Code's native LLM hooks
record whole requests. Response-only tokens/s and model-busy values use different
boundaries. Include Pi's request spans when comparing full model exchange time.
Context composition uses Pi's outgoing messages and Claude's native breakdown,
with partial item attribution. Reported totals are independent of these estimates.
Input counters retain uncached usage; cache reads and writes are separate
response annotations.

## Record another batch

Recorded with Pi 1.0.3 and Claude Code 2.1.289. Use authenticated CLIs to run:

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

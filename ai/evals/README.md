# Skill evals

These check whether the [AI skill](../README.md) helps a coding agent. An agent gets a
question about a recording, once with the skill and once with only `trace_processor`.
Its answers are then graded.

They call a model, so they cost money and only run by hand. CI does not run them. It
only checks that the expected answers still match the recordings
(`tools/evals.test.ts`).

The runner is [Perfetto's](https://github.com/google/perfetto/tree/main/ai/evals), from
the pinned checkout. `run_evals.py` here adds our cases, packages the skill of this
checkout, and passes all options on. Perfetto's README explains how trials, grading and
isolation work.

## Run them

You need [uv](https://docs.astral.sh/uv/) and Claude Code, logged in. To test Codex, you
need both: a Claude model always grades the answers that a pattern can't check. On Linux,
install bubblewrap too. It hides this checkout from the agents.

```bash
python3 tools/perfetto setup
python3 tools/perfetto build-report
export PERFETTO_TRACE_PROCESSOR=/path/to/trace_processor_shell

# One case, once with and once without the skill
ai/evals/run_evals.py run --cases slow-run --runs 1

# All cases, three times each
ai/evals/run_evals.py run --jobs 6

# Another model or agent
ai/evals/run_evals.py run --model haiku
ai/evals/run_evals.py run --agent codex
```

Without `PERFETTO_TRACE_PROCESSOR`, agents get the launcher, which downloads the binary.

All cases, three times each, are 48 trials. In December 2026, the first seven cases (42
trials) cost about $5.40 and took 15 minutes with `sonnet`, and $1 and 12 minutes with
`haiku`. `--budget` limits the
cost of each trial, and `--dry-run` shows what would run.

Results are in `artifacts/evals/<time>/`: `report.md` has the tables, and each trial's
folder has the answer (`final_answer.md`), the grades and the transcript.

## Compare a change

Run the same cases before and after changing the skill, then compare the folders:

```bash
ai/evals/run_evals.py run --conditions skill --out artifacts/evals/before
# Change the skill
ai/evals/run_evals.py run --conditions skill --out artifacts/evals/after
ai/evals/run_evals.py compare artifacts/evals/before artifacts/evals/after
```

- Look at time, cost, SQL errors and **skill invoked**, not only at the score. Good
  models answer most of these questions without the skill too, only slower.
- If **skill invoked** is below 100%, some answers with the skill didn't use it.
- Three runs show large differences only. Use more for small ones.

## Cases

| Case | Question | Recording |
| --- | --- | --- |
| `slow-run` | Where did the time go, without naming a tool | Pi with Muse Glimmer |
| `inference-step` | GPU work in prefill and decode steps | Pi with Muse Glimmer |
| `subagents` | What three subagents did, and when | Pi with Claude Opus 5.6 |
| `compare-runs` | Why one run was faster | Pi with and without Code Mode |
| `system-load` | Was the machine short of CPU | Claude Code with a system trace |
| `graph-operators` | Trap: most kernels have no operator | SGLang with CUDA graphs |
| `not-recorded` | Trap: the recording can't answer this | Claude Code |
| `wrong-report` | Trap: an evidence report with a wrong conclusion | Pi with Muse Glimmer |

A case is a folder in `cases/` with a `prompt.md` and one file per check in `graders/`.
To add one:

1. Ask what a user would ask, about a recording in `examples/`. List recordings that
   belong together in `archives.json` to pass them as one TAR.
2. Prefer `regex` graders, with one fact each. Put the SQL query that returns the
   expected answer in the grader. `tools/evals.test.ts` runs it.
3. Use an `llm` grader for causes and conclusions. Say what is required, and what is
   fine but not required.
4. Run the case, and read every failed answer before believing the grade. Often the
   answer is right and the grader too strict. After fixing it, run
   `ai/evals/run_evals.py grade <folder>` to grade the same answers again.

Don't add private recordings: agents send what they read to the model provider.

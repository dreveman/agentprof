# Pi code-review cost optimization (`gpt-6-sol`)

An end-to-end real-world optimization case study: starting from an out-of-the-box Pi session reviewing commit `46e3d5a` with `openai/gpt-6-sol` (`medium` effort), an autonomous optimizer agent (`pi` + `claude-opus-5-6`, `medium` effort, using the `agentprof` AI analysis skill) profiled each run, iterated on Pi settings and custom extensions over 8 iterations, and produced a verifiable Evidence Report.

## Results

| Metric | Vanilla Pi (`00-vanilla`) | Optimized Winner (`08`) | Repeat Check |
| --- | ---: | ---: | ---: |
| **Recorded cost** | `$0.1553` | **`$0.0383` (−75.3%)** | `$0.0407` (−73.8%) |
| **Standard-tier equivalent** | `$0.1553` | **`$0.0766` (−50.7%)** | `$0.0813` (−47.6%) |
| **Model responses / tool calls** | 12 / 13 | **1 / 0** | 1 / 0 |
| **Prompt tokens** | 249,272 | **29,888 (−88.0%)** | 29,888 |
| **Output tokens** | 1,777 | 1,685 | 2,155 |
| **Wall time** | 21.6 s | **13.9 s** | 20.1 s |
| **Baseline findings preserved** | 5 / 5 | **5 / 5 (+2 new)** | **5 / 5 (+3 new)** |

## Files in this example

- `00-vanilla.pftrace` & `08-lossless-full-coverage.pftrace` — real Pi traces of the baseline and winning configurations (only the commit author email in `git show` output was sanitized to `author@example.com`).
- `extensions/review-pack.ts` — the winning Pi extension authored by the optimizer (`--review-pack`, `--review-one-shot`, `--review-flex`).
- `winner-system-prompt.md` — the winning review checklist system prompt.
- `report/report.html` — self-contained offline Evidence Report generated with `agentprof-report.mjs`, with SQL-backed metrics and live links to `ui.agentprof.dev`.
- `recording.json` — SHA-256 digests and full 10-run iteration metrics (`00-vanilla` through `08-lossless-full-coverage` plus `winner-repeat`).

## Reproducing the winning setup

```sh
pi --model openai/gpt-6-sol --thinking medium \
  --no-tools --no-skills --no-context-files \
  -e examples/pi-review-cost/extensions/review-pack.ts \
  --review-pack --review-one-shot --review-flex \
  --system-prompt "$(cat examples/pi-review-cost/winner-system-prompt.md)" \
  -p "$(cat examples/pi-review-cost/prompt.txt)"
```

Omit `--review-flex` for standard-tier pricing (`-50.7%` vs. vanilla) when latency or availability matters, and omit `--no-tools --review-one-shot` for reviews that need to run tests or inspect unchanged files outside the diff.

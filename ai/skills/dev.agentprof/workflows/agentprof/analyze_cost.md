---
requires: [query]
related:
  - path: capture_an_agent_run.md
    when: Recording a baseline or labeled optimization variant
  - path: compare_agent_runs.md
    when: Comparing before/after variants side by side
  - path: analyze_context_pressure.md
    when: Drilling into context growth, tool schemas, or cache breaks
  - path: create_evidence_report.md
    when: Packaging before/after cost findings into report.html and report.md
---
# Analyze and optimize AgentProf cost

Use when answering “where did the money go?” or running an iterative cost
optimization loop on a coding agent prompt (for example, iterating on Pi
configuration and custom extensions to minimize the USD cost of a prompt while
preserving task correctness). Start from
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md)
to verify capture health before comparing runs.

Recorded USD cost (`cost_usd` and its 4-way split across `cost_input_usd`,
`cost_cache_write_usd`, `cost_cache_read_usd`, and `cost_output_usd`) comes
directly from the harness (for example Pi or Claude Code OTel). Unpriced
recordings keep cost `NULL` rather than fabricating `$0`. Always report
coverage (`cost_samples / responses`) when only some responses are priced.

## 1. Measure the baseline spend and configuration

Load `dev.agentprof.sessions` and `dev.agentprof.captures` to inspect total
profile spend (primary session, subagents, compactions, and nested `model-call`
invocations), per-model spend, and active configuration (mirrors **Summary —
Total cost**, **Where did the money go?**, and **Models**):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
INCLUDE PERFETTO MODULE dev.agentprof.captures;
SELECT
  capture_id,
  session,
  harness,
  provider,
  model,
  effort,
  session_labels,
  responses,
  cost_samples,
  cost_event_count,
  cost_usd,
  cost_input_usd,
  cost_cache_write_usd,
  cost_cache_read_usd,
  cost_output_usd,
  auxiliary_cost_usd,
  prompt_tokens,
  cache_read_tokens,
  output_tokens
FROM dev_agentprof_root_sessions
ORDER BY cost_usd DESC, capture_id
LIMIT 100;
SELECT
  root_capture_id,
  provider,
  model,
  responses,
  cost_samples,
  prompt_tokens,
  cache_read_tokens,
  cache_write_tokens,
  output_tokens,
  cost_usd,
  cost_input_usd,
  cost_cache_write_usd,
  cost_cache_read_usd,
  cost_output_usd
FROM dev_agentprof_profile_models
ORDER BY cost_usd DESC, root_capture_id
LIMIT 100;
SELECT
  capture_id,
  harness,
  provider,
  model,
  effort,
  active_tool_count,
  rate_input_per_mtok,
  rate_output_per_mtok,
  rate_cache_read_per_mtok,
  rate_cache_write_per_mtok
FROM dev_agentprof_configuration
LIMIT 100;
```

Check `auxiliary_cost_usd` (`compaction` + nested `model-call` spend): moving
work into a helper extension or compaction must never look artificially free.
If `cost_usd` is `NULL`, the recording has no harness-reported pricing—stop
before inventing estimates from token counts alone unless the user explicitly
asks for an illustrative rate calculation and label it as estimated.

## 2. Locate the expensive turns and cost events

Load `dev.agentprof.turns` and `dev.agentprof.models` to find which user turns
and individual LLM events dominate spend (mirrors the **Turns** tab):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.turns;
INCLUDE PERFETTO MODULE dev.agentprof.models;
SELECT
  prompt_id,
  capture_id,
  turn_number,
  model_calls AS responses,
  tools,
  cost_usd,
  cost_samples,
  input_tokens,
  output_tokens
FROM dev_agentprof_turns
ORDER BY cost_usd DESC, prompt_id
LIMIT 20;
SELECT
  id,
  capture_id,
  ts,
  kind,
  provider,
  model,
  cost_usd,
  cost_input_usd,
  cost_cache_write_usd,
  cost_cache_read_usd,
  cost_output_usd
FROM dev_agentprof_cost_events
ORDER BY cost_usd DESC, id
LIMIT 50;
```

## 3. Diagnose the dominant cost driver

Match the dominant share of the 4-way split to concrete context and cache
evidence (`dev.agentprof.context`):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.context;
SELECT
  event_id,
  capture_id,
  model,
  prompt_tokens,
  cache_read_tokens,
  cache_write_tokens,
  lost_tokens,
  new_tokens,
  cache_loss_cause,
  cost_usd,
  cost_input_usd,
  cost_cache_write_usd,
  cost_cache_read_usd,
  cost_output_usd
FROM dev_agentprof_context_cache
ORDER BY cost_usd DESC, ts
LIMIT 50;
SELECT
  capture_id,
  baseline_tokens,
  baseline_categories,
  peak_context,
  context_window_tokens,
  context_share
FROM dev_agentprof_context_summary
LIMIT 100;
SELECT
  snapshot_id,
  event_id,
  capture_id,
  category,
  change,
  delta_tokens,
  tokens,
  source_kind,
  tool
FROM dev_agentprof_context_changes
ORDER BY ABS(delta_tokens) DESC, ts, event_id
LIMIT 30;
```

Map the evidence to specific levers:

- **High `cost_cache_write_usd` + large `tools` / `system` share in
  `baseline_categories` (or high `active_tool_count`):** Fixed Turn-1 schema
  overhead is being written to cache on cold starts. Disable unused built-in or
  MCP tools (for example Pi's `--tools` / `--no-extensions`) or trim verbose
  custom tool descriptions and schemas.
- **High `cost_input_usd` or large `lost_tokens` in `dev_agentprof_context_cache`:**
  Prefix caching is breaking mid-session. Check `cache_loss_cause`
  (`compaction`, `idle_gap`, `model_change`, `unexplained`) and eliminate
  dynamic system-prompt churn, mid-run tool-list mutations, or unnecessary
  compactions.
- **High `cost_cache_read_usd` across many turns + large `results` additions in
  `dev_agentprof_context_changes`:** Oversized tool outputs (such as raw file
  or test logs) are re-sent on every subsequent response. Add a custom Pi
  extension (`tool_result` filter/truncation) to trim noisy outputs before they
  enter conversation history, or combine serial inspections into fewer
  round-trips (for example with `codemode` or a targeted compound tool).
- **High `cost_output_usd`:** Check `effort` / thinking settings and verbose
  intermediate narration in `dev_agentprof_responses`; lower reasoning effort
  or tighten output instructions when the task does not benefit from extended
  thinking.
- **High `auxiliary_cost_usd` (`kind IN ('compaction', 'model-call')`):**
  Verify that helper model calls or compactions save more primary-model spend
  than they consume.

## 4. Iterate and verify in Pi (or another harness)

Before launching any model run, follow
[capture an agent run]($SKILL_ROOT/workflows/agentprof/capture_an_agent_run.md)
and confirm task scope, model, and spend with the user. Then iterate
methodically:

1. **Record a labeled baseline:** Capture the prompt in Pi with
   `pi --tracing --tracing-label baseline` (or `PI_TRACING_LABEL=baseline`) and
   verify task correctness with an objective check (tests, oracle, or expected
   output).
2. **Apply one configuration or extension change at a time** (for example
   trimming active tools, adding a `tool_result` truncation extension, tuning
   thinking effort, or batching tool calls) and re-capture with a descriptive
   label (`--tracing-label trimmed-tools`, `--tracing-label compact-results`,
   etc.).
3. **Check correctness first:** Never count a cheaper variant that failed the
   task, skipped required checks, or regressed output quality.
4. **Compare variants together:** Pack the baseline and candidate `.pftrace`
   files into one archive (or load both in Agent Profiler), pin `baseline` via
   **Set as baseline** in the UI, and verify the delta in **Summary**,
   **Where did the money go?**, **Context**, and **Turns**.
5. **Package the evidence:** Follow
   [create an evidence report]($SKILL_ROOT/workflows/agentprof/create_evidence_report.md)
   using `<ap-summary profile="2" baseline="1">`,
   `<ap-cost profile="2" baseline="1">`, `<ap-context profile="2" baseline="1">`,
   and `<ap-value format="cost_usd">` so both humans and agents can verify the
   exact savings and trade-offs.

## 5. Report

State the baseline and candidate capture IDs/labels, task correctness results,
total `cost_usd` and its 4-way split + `auxiliary_cost_usd`, coverage
(`cost_samples / responses`), and which specific change moved which cost
component. For a single run per variant, report observed deltas rather than
claiming statistical significance across prompts. Follow the shared privacy
rules in [investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).

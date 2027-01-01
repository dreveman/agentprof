---
requires: [query]
---
# Compare AgentProf runs

Use for before/after changes and comparisons across harnesses, models or workers
(matching the neutral baseline-comparison rules of **Set as baseline** in the
Agent Profiler UI). Compare captures in the same trace or archive. For separate
traces, load each one and keep them loaded. Start with
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).
Capture IDs are local to each loaded trace.

## 1. Define an honest cohort

Before ranking, establish equivalent tasks, correctness criteria, model/provider,
effort, tool availability, initial context, cache/warm-up state, harness versions,
hardware and capture boundaries. Use recorded metadata and user-supplied labels;
when content is absent, do not infer task equivalence from session IDs or invent
it from timing. A successful tool call is not task correctness.

Keep selected capture IDs and trace aliases explicit. Compare complete matching
windows where possible; partial captures, missing child recordings, dropped events
or incompatible timing semantics require a restricted comparison or no ranking.
When comparing root sessions that spawned workers, keep per-capture metrics
(`dev_agentprof_capture_occupancy`) distinct from root-session rollups
(`dev_agentprof_root_sessions` in `dev.agentprof.sessions`).

## 2. Collect identical scorecards

Run these queries on each loaded trace:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.captures;
INCLUDE PERFETTO MODULE dev.agentprof.activity;
INCLUDE PERFETTO MODULE dev.agentprof.models;
INCLUDE PERFETTO MODULE dev.agentprof.context;
INCLUDE PERFETTO MODULE dev.agentprof.turns;
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT * FROM dev_agentprof_inventory LIMIT 100;
SELECT * FROM dev_agentprof_capture_occupancy LIMIT 100;
SELECT * FROM dev_agentprof_model_cohorts LIMIT 100;
SELECT
  capture_id,
  baseline_tokens,
  baseline_categories,
  peak_context,
  context_window_tokens,
  context_share
FROM dev_agentprof_context_summary
LIMIT 100;
SELECT * FROM dev_agentprof_profile_turn_summary ORDER BY root_capture_id LIMIT 100;
SELECT * FROM dev_agentprof_system_profile_summary ORDER BY root_capture_id LIMIT 100;
SELECT * FROM dev_agentprof_system_process_groups ORDER BY root_capture_id, running_ms DESC LIMIT 100;
```

Compare observed extent, prompt/response/tool counts, measured occupancy and
concurrency, reported token-counter peaks, response usage and measurement sample
counts, recorded USD spend (`cost_usd` and its 4-way split plus `auxiliary_cost_usd`
on `dev_agentprof_root_sessions`; see
[cost analysis]($SKILL_ROOT/workflows/agentprof/analyze_cost.md)), and baseline
(`baseline_tokens` / `baseline_categories` for Turn-1 fixed
harness/skill overhead) versus `peak_context`/window.

For **turn-level comparison**, compare `dev_agentprof_profile_turn_summary`
(`turns`, `root_turns`, `total_turn_ms`, `avg_turn_ms`, `models_only_ms`,
`tools_only_ms`, `overlap_ms`, `unattributed_ms`, `avg_responses_per_turn`,
`avg_tools_per_turn`, and `cost_usd`). When comparing individual turns across
profiles on the same prompt sequence, align root turns by `turn_number` (excluding
subagent captures) and pair with `dev_agentprof_turn_system_activity(root_capture_id, 200)`
when a companion system trace is present.

For **system-resource comparison**, always check `has_system_data` and
`has_thread_state` on `dev_agentprof_system_profile_summary` before comparing
`harness_cpu_ms`, `child_cpu_ms`, `total_cpu_ms`, `runnable_delay_ms`,
`uninterruptible_ms`, `wait_ms`, `child_processes`, `peak_tree_rss_bytes`, and
host counters (`host_cpu_busy_pct`, `host_cpu_iowait_pct`, `min_mem_available_pct`).
Because OS PIDs differ across runs, compare process trees with
`dev_agentprof_system_process_groups` keyed by `process_group_key`
(`relation || ':' || process_name`) and per-tool system impact with
`dev_agentprof_tool_system_summary` keyed by `tool`.

Preserve counter peaks versus response usage and per-provider timing groups.
Codex plugin-only captures cannot enter a measured model-latency ranking. Missing
metrics stay “unavailable”, not zero; context shares are comparable only when
both sessions share the same positive context window.

For repeated equivalent runs, report sample count, median and range per condition;
show per-run values before aggregation. For a single run, report an observed delta,
not a statistically established improvement. Do not combine percentiles from
separate cohorts or present throughput as task quality.

## 3. Check cross-session time alignment only if needed

Duration-only comparisons need no shared timeline. For simultaneous recordings,
clock snapshots map BOOTTIME/monotonic event domains to system CLOCK_REALTIME;
they do not correct machine realtime skew. Verify machine identity/clock coverage
and synchronization assumptions before asserting cross-machine ordering or overlap.
Inventory clock errors are trace-wide; zero errors is not proof of synchronized
hosts. Never join unrelated processes by raw PID/TID alone.

## 4. Report

Provide a comparison table with trace/capture scope, task-equivalence evidence,
configuration differences, coverage and comparable measured metrics. State which
conclusions are supported, which remain confounded and what controlled recording
would discriminate them. Do not automatically launch that recording or call a
model. Follow the shared report/privacy rules.

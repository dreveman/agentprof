---
requires: [query]
---
# Analyze AgentProf tools and delegation

Use for slow tools, scripted calls, parallel work and child-agent relationships.
First check the capture scope with
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).
Filter with `WHERE capture_id IN (...)` when narrowing to specific captures.

## 1. Find the expensive measured operations

Load `dev.agentprof.tools` to inspect aggregated operation work and the slowest /
incomplete calls (mirrors the **Tools** tab and **Summary — Which tools took the
most time?**):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT * FROM dev_agentprof_tool_summary LIMIT 100;
SELECT id, capture_id, ts, tool, duration_ms, incomplete, is_error, call_id
FROM dev_agentprof_tool_executions
ORDER BY incomplete DESC, dur DESC, id
LIMIT 50;
SELECT id, capture_id, ts, script, duration_ms, incomplete, is_error, calls
FROM dev_agentprof_scripts
ORDER BY incomplete DESC, duration_ms DESC, id
LIMIT 50;
```

For a script with many calls, list what it called, in order. This query takes the
script with the most calls:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.tools;
SELECT script_id, id, ts, tool, depth, kind, duration_ms, is_error, incomplete
FROM dev_agentprof_script_calls
WHERE script_id = (SELECT id FROM dev_agentprof_scripts ORDER BY calls DESC, id LIMIT 1)
ORDER BY ts, id
LIMIT 200;
```

Calls that start one after the other could often run in parallel, but only if none
needs the result of an earlier one. For a run with subagents,
`dev_agentprof_profile_tools` adds up each tool over the whole profile.

`dev_agentprof_tool_summary` groups capture, operation kind/name and timing
semantics. It reports calls, incomplete and duration sample counts, summed
completed work, longest completed call, error and outcome counts. NULL outcomes
are not success. `summed_work_ms` is work volume, **not elapsed occupancy** —
use `dev_agentprof_capture_occupancy` (`dev.agentprof.activity`) for
interval-union occupancy, parallel-tool time and peak concurrency.

`dev_agentprof_tool_calls` omits prompts, tool arguments, code and outputs by
default. `dev_agentprof_tool_call_details` adds `output` and `output_truncated`
when the recording kept tool output (`AGENTPROF_TOOL_OUTPUT_CHARS` set); `output`
is NULL otherwise. Separate actual execution from hook/dispatch timing. An incomplete call
has no measured completed duration. Scripts enclose their nested work: do not add
script duration and descendant tool durations as elapsed time. `model-call`
containers may include queueing and wrapper lifecycle work; they are not native
model-response durations. Use `dev_agentprof_model_calls` (and
`dev_agentprof_classifier_summary`) for codemode classifier/image-model calls:
`provider`/`model`, `model_kind`, question and image counts, `stop_reason`,
per-call usage and cost, and — when content capture was on — question
definitions and per-question answers. A call with `start_not_recorded` was first
seen completed: do not report a duration for it; its answers and usage are
still recorded observations.

## 2. Inspect delegation without inventing dependencies

Load `dev.agentprof.sessions` to inspect resolved parent/subagent hierarchy
bounds and recorded child-agent launch spans (mirrors the **Sessions** tab):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT * FROM dev_agentprof_delegation LIMIT 100;
SELECT * FROM dev_agentprof_delegation_flows LIMIT 100;
SELECT
  id,
  capture_id,
  ts,
  name,
  incomplete,
  launch_lifecycle_ms,
  child_session,
  child_role
FROM dev_agentprof_child_launches
LIMIT 100;
```

To compare the agents of a run, such as which one took the time or the tokens:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
SELECT capture_id, root_capture_id, parent_capture_id, role, harness, model,
  duration_ms, turns, responses, tools, incomplete, model_busy_ms, tokens_per_s,
  input_tokens, output_tokens, peak_context, context_share
FROM dev_agentprof_session_details
ORDER BY root_capture_id, capture_id
LIMIT 100;
```

`dev_agentprof_root_sessions` has one row for each whole run. Both also have
`prompt_text`: select it only when the question needs it.

`dev_agentprof_delegation` returns capture/root/parent IDs, subagent status,
harness, retained bounds, `parent_child_extent_overlap_ms`, and — when return
flows are recorded — `return_delivery_ts`, `return_lag_ms`, and `round_trip_ms`.
`dev_agentprof_delegation_flows` lists individual cross-capture `spawn`,
`return`, and `message` flow edges with `lag_ms`. `parent_child_extent_overlap_ms`
is overlap of capture **extents**, not proof of simultaneous productive work or
a causal critical path. Parent links use capture-scoped flows and unambiguous
session/time evidence; unresolved or cyclic evidence is kept as independent
roots rather than forced into a tree. When filtering a parent capture, walk
`dev_agentprof_capture_hierarchy` recursively if you want its descendants too.

`dev_agentprof_child_launches` reports launch event IDs, timestamps, measured
launch lifecycle duration, incomplete flags and child session/role metadata.
Launch duration is not child execution duration. Cross-check
`unavailable_children` in `dev_agentprof_inventory`; a missing child recording is
not evidence that no child ran.

## 3. Report

Name the slow operations and timing semantics, failed/incomplete coverage, serial
versus overlapping measured execution, and resolved/unresolved worker relationships.
Identify a critical path only if recorded dependency edges actually establish it;
overlap or gaps alone do not. Suggestions such as batching or parallelizing are
hypotheses to test on equivalent work, not demonstrated speedups. Follow the
shared report/privacy rules; never dump tool content by default.

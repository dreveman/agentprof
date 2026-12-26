---
requires: [query]
---
# Analyze AgentProf context pressure

Use for context growth, model-window pressure, composition changes and compaction.
First check the capture scope with
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).
Filter with `WHERE capture_id IN (...)` when narrowing to specific captures.

## 1. Establish measurement basis and coverage

Load `dev.agentprof.context` and query `dev_agentprof_context_summary` (mirrors
**Summary — What filled the context?** and the **Context** tab):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.context;
SELECT * FROM dev_agentprof_context_summary LIMIT 100;
```

One row per capture reports its recorded peak/window/share, its baseline
(first) snapshot's ID/timestamp/tokens/categories (`baseline_tokens`,
`baseline_categories`) for Turn-1 fixed overhead, plus the latest snapshot's
ID, timestamp, stage, model, basis, coverage, estimated/reported totals,
configured/effective window, compaction threshold, omitted changes and category
composition. Show the snapshot timestamp: it may be stale relative to the peak.
Do not present latest composition as the composition at peak pressure.

For that, read the largest snapshots. For how the context grew, read its counter:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.context;
SELECT event_id, capture_id, ts, stage, basis, coverage, estimated_tokens, reported_tokens, window_tokens, categories
FROM dev_agentprof_context_snapshots
ORDER BY estimated_tokens DESC, ts
LIMIT 20;
SELECT * FROM dev_agentprof_context_history ORDER BY capture_id, ts LIMIT 500;
```

No snapshots (`snapshots = 0`) means detailed context composition is unavailable.
A recorded context counter peak can still be useful; NULL is not an empty context.
Estimated tokens may be character-based and are not tokenizer-exact.
Provider-reported input usage, estimated retained context and cumulative input
counters are different quantities. Model window/share is usable only when its
window is unambiguous and positive. Do not sum independent child-agent context
windows.

## 2. Explain changes and compaction

Query the largest item-level context deltas in `dev_agentprof_context_changes` and
compaction spans in `dev_agentprof_compactions`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.context;
SELECT
  snapshot_id,
  event_id,
  capture_id,
  ts,
  stage,
  basis,
  baseline,
  category,
  change,
  tokens,
  delta_tokens,
  previous_estimated_tokens,
  estimated_tokens,
  source_kind,
  tool
FROM dev_agentprof_context_changes
ORDER BY ABS(delta_tokens) DESC, ts, event_id
LIMIT 50;
SELECT
  event_id,
  capture_id,
  ts,
  incomplete,
  duration_ms,
  before_tokens,
  after_tokens,
  reclaimed_tokens,
  summary_chars
FROM dev_agentprof_compactions
ORDER BY ts, event_id
LIMIT 100;
SELECT
  event_id,
  capture_id,
  ts,
  skill,
  source,
  estimated_tokens
FROM dev_agentprof_skills
ORDER BY estimated_tokens DESC, ts, event_id
LIMIT 50;
```

The top 50 retained changes report signed deltas, category/change type, basis,
baseline, previous/current estimates and source operation where recorded. Preserve
negative changes and baseline resets. Do not subtract estimates across basis
changes; omitted changes prevent a complete item-level reconciliation. Item labels
and content are excluded from `dev_agentprof_context_changes`.

Compactions report event IDs/timestamps, incomplete status, measured completed
duration, before/after tokens (falling back to adjacent context snapshots when
explicit compaction counts are absent), `reclaimed_tokens`, and `summary_chars`.
NULL or incomplete duration is not zero. Report `reclaimed_tokens` alongside the
compaction's time cost. A smaller context does not by itself prove faster
inference or preserved task quality. `dev_agentprof_skills` attributes recorded
skill injections (`skill`, `source`, `estimated_tokens`) when emitted by the
harness.

## 3. Report

State peak pressure and the window definition, snapshot coverage/basis, largest
supported growth/removal categories, and compaction trade-offs. For latency
correlation, inspect model-response IDs in the same capture; sparse snapshots do
not establish the exact context submitted with every request. Follow shared
report/privacy rules. Do not recover omitted content from harness journals.

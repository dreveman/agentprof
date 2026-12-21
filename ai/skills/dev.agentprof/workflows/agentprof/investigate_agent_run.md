---
requires: [query]
related:
  - path: capture_an_agent_run.md
    when: No recording yet, or install the recording integrations
---
# Investigate an AgentProf run

Use this workflow for “why was the agent slow?” or an unfamiliar AgentProf trace.
It analyzes existing recordings from Pi, Claude Code, Codex and Muse. It does not
launch a harness, call a model, record a session or upload a trace. If there is
no recording yet, capture one first and return here once the artifact is verified.

If the trace is not already loaded, follow
[querying.md]($SKILL_ROOT/infra-references/querying.md) first and start the warm
session with the `dev.agentprof` PerfettoSQL package registered:

```bash
trace_processor server unix --name SESSION --daemonize \
  --add-sql-package $SKILL_ROOT/workflows/agentprof/stdlib/dev/agentprof@dev.agentprof \
  TRACE_FILE
```

*(If your `trace_processor` build already embeds `dev.agentprof.*`, omit
`--add-sql-package`; to test local module edits on an embedded binary, pass
`--dev --override-sql-package`.)* Use the trace session identifier in place of
`SESSION` below.

## 1. Inventory before interpreting

Load `dev.agentprof.captures` and inspect the per-capture coverage and health
inventory (mirrors the **Summary — Is the recording complete?** card in the
Agent Profiler UI):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.captures;
  SELECT * FROM dev_agentprof_inventory LIMIT 100;
"
```

No inventory rows means `dev.agentprof.captures` found no supported AgentProf
events. Stop rather than invent agent metrics; generic Perfetto analysis may
still apply. If more than 100 captures exist, inspect
`SELECT COUNT(*) FROM dev_agentprof_capture_runs` and filter subsequent queries
with `WHERE capture_id IN (...)` using numeric IDs from the inventory (do not
interpolate prompt text into SQL). No prompt text or tool payloads are
materialized by the inventory or summary views.

Inspect:

- `capture_id` identifies a capture in this trace, not a globally stable ID.
  Keep captures separate even when session IDs, native IDs or PIDs repeat.
- `harness/provider/model/effort` are recorded configuration. A capture may
  contain multiple models; model-response rows give their actual identities.
- `measured_responses`, `first_content_samples`, `output_usage_samples`,
  `context_snapshots` and `runtime_metrics` describe observed coverage.
  Missing is not zero; do not infer capabilities solely from the harness name.
- Dropped events, lane overflows, incomplete work and unavailable children reduce
  confidence. NULL diagnostic counters mean not recorded, not “healthy”.
- `trace_clock_errors` is trace-wide, repeated for convenience. Zero reported
  errors does not establish cross-machine clock synchronization.

## 2. Locate the measured time

Load `dev.agentprof.activity` to inspect interval-union occupancy per capture
(mirrors **Summary — What happened in this recording?**, **Where was time
spent?**, and **Was work happening in parallel?**):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.activity;
  SELECT * FROM dev_agentprof_capture_occupancy LIMIT 100;
"
```

One row per capture reports `observed_extent_ms`, model-only and tool-only
occupancy, their overlap, script-only occupancy, unattributed time, tool
concurrency, reported token-counter peaks and context. The window covers retained
capture events plus measured response intervals, not the entire session or trace.
Script/model-call containers are not extra model responses or nested tool work.
Counter token peaks are not interchangeable with response-usage sums.

Occupancy uses interval unions, not summed durations. A large model-only share
means recorded responses dominate the measured activity—not proof of provider
compute time. Gaps are **unattributed**, not inferred thinking, queueing, approval
or waiting. Never extend an incomplete operation to the next prompt or trace end
and call that a measured duration.

If prompt boundaries (`prompts > 0`) are recorded, load `dev.agentprof.turns` for
user-turn attribution (mirrors the **Turns** tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.turns;
  SELECT
    prompt_id,
    capture_id,
    turn_number,
    incomplete,
    (display_end_ts - start_ts) / 1e6 AS observed_extent_ms,
    models_only_ns / 1e6 AS model_only_ms,
    tools_only_ns / 1e6 AS tool_only_ms,
    overlap_ns / 1e6 AS overlap_ms,
    unattributed_ns / 1e6 AS unattributed_ms,
    model_calls AS responses,
    unmatched_requests,
    tools,
    unknown_models,
    unknown_tools,
    input_tokens,
    output_tokens
  FROM dev_agentprof_turns
  ORDER BY display_end_ts - start_ts DESC, prompt_id
  LIMIT 20;
  SELECT * FROM dev_agentprof_turn_unassigned LIMIT 100;
"
```

A turn is one user-prompt interaction, not a native model/tool iteration. The top
20 rows retain recorded completed bounds; incomplete turns show only observed
extent. Unknown durations remain unknown. Attribution uses unique native identity,
explicit capture-scoped flows, ancestry, then unambiguous containment. Ambiguous
work stays unassigned; provider-request rows linked to responses are not counted
twice. Report unknown models/tools and unassigned counts alongside occupancy.

Without prompts, do not manufacture turns from iterations. Analyze recorded
responses and tools instead.

## 3. Drill into the strongest evidence

- Response latency/usage: [model performance]($SKILL_ROOT/workflows/agentprof/analyze_model_performance.md).
- Tool serialization, scripts or workers: [tools and delegation]($SKILL_ROOT/workflows/agentprof/analyze_tools_and_delegation.md).
- Context growth or compaction: [context pressure]($SKILL_ROOT/workflows/agentprof/analyze_context_pressure.md).
- Before/after or harness comparisons: [compare runs]($SKILL_ROOT/workflows/agentprof/compare_agent_runs.md).
- Recorded CPU/memory samples and companion Linux system traces (CPU scheduling, child processes, host stats): [runtime resources]($SKILL_ROOT/workflows/agentprof/correlate_runtime_resources.md).

### Follow a model call into SGLang

For combined harness and SGLang/Kineto recordings, start with all assistant
messages, including ones with no matching server evidence:

```sh
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.turns;
  INCLUDE PERFETTO MODULE dev.agentprof.inference;
  SELECT c.capture_id, t.prompt_id, c.message_id, c.match_status,
         r.completion_tokens, s.stage, s.batch_size,
         count(DISTINCT s.forward_id) AS recorded_steps,
         count(DISTINCT s.step_id) AS located_steps,
         count(DISTINCT k.kernel_id) AS linked_kernels
  FROM dev_agentprof_inference_calls c
  LEFT JOIN dev_agentprof_turn_events t ON t.id = c.message_id
  LEFT JOIN dev_agentprof_inference_requests r USING (file_id, rid)
  LEFT JOIN dev_agentprof_inference_steps s USING (file_id, rid)
  LEFT JOIN dev_agentprof_inference_kernels k USING (step_id)
  GROUP BY c.message_id, s.stage, s.batch_size
  ORDER BY c.message_id, s.stage, s.batch_size LIMIT 100;"
```

`request_id` and `response_id` are exact match methods. Do not infer a link
for `unmatched` or `ambiguous` messages from time overlap. Compare server usage
with captured stages to flag partial coverage; step counts are not token counts.
For a selected message, inspect `s.forward_id`, `s.query_tokens`, `s.kv_tokens`,
`s.graph_key`, and `s.step_id`. A missing step slice prevents GPU attribution.
`k.launch_id` is the host launch inside the step on the same thread; a recorded
flow connects it to `k.kernel_id` on the GPU, possibly after the host step ends.
Use these slice IDs for timeline verification. Batched requests share the same
step and kernels: never charge each request the full duration or sum across
members. Unlinked kernels are not evidence of idle time.

### Inspect one SGLang step

Choose `message_id` and `forward_id` from the request membership above. The
numbers below select the prefill step in the bundled eager Pi/Gemma trace
on the native Trace Processor; slice IDs can differ across imports. The
`EXISTS` check prevents multiple members of a batch from multiplying work.

```sh
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
  SELECT s.file_id, s.upid, s.step_id, s.forward_id, s.mode, s.batch_size,
         b.stage, b.cpu_annotation_ns, b.kernel_count, b.summed_gpu_ns
  FROM dev_agentprof_stage_steps s JOIN dev_agentprof_step_stages b USING (step_id)
  WHERE s.forward_id = 9 AND EXISTS (
    SELECT 1 FROM dev_agentprof_inference_calls c
    JOIN dev_agentprof_inference_steps m USING (file_id, rid)
    WHERE c.message_id = 18101 AND m.step_id = s.step_id
  ) ORDER BY b.summed_gpu_ns DESC;"
```

Report CPU annotation self time separately from **summed GPU work**. The
latter is not accelerator busy time or elapsed time. Keep `Unattributed`;
missing labels are not evidence that a stage was skipped. Group
`dev_agentprof_stage_kernels` by `attribution_gap` to distinguish missing
annotations, unresolved graph nodes, and unverified launch or process links.
A missing operation label does not invalidate the stage. Inspect `op` and
`layer_id` in `dev_agentprof_stage_kernels` and `dev_agentprof_stage_scopes`
for the selected `step_id`. Null step IDs denote detached annotations; do not
attach sampling to a nearby step by timestamp. For replayed work, inspect
`dev_agentprof_stage_replays` by `step_id`, `replay_id` and `launch_id`.

```sh
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
  SELECT n.file_id, n.graph_key, n.node_type, n.stage, count(*) AS graph_nodes
  FROM dev_agentprof_graph_nodes n WHERE EXISTS (
    SELECT 1 FROM dev_agentprof_stage_replays r
    WHERE r.step_id = 30 AND r.file_id = n.file_id AND r.graph_key = n.graph_key
  ) GROUP BY n.file_id, n.graph_key, n.node_type, n.stage;"
```

Replace `30` (the first replay step in the standalone SGLang example) with the selected `step_id`. The eager Pi/Gemma example has no graph replays. These are **graph definition counts**,
not executed kernel counts or timings. The exporter records enumeration indices,
not CUDA graph node identities. Do not match them to GPU slices by index,
timestamp order, or kernel name.

## Reporting and privacy

Save the evidence report following the shared Perfetto router. Include trace and
capture scope, measured numbers, coverage, event IDs/timestamp ranges, validated
SQL and remaining hypotheses. Separate observations from causal claims.

Default reports should contain counts and operational categories, not raw prompts,
commands, arguments or outputs. Metadata-only capture is not anonymization:
identifiers, names and paths may remain. Prefer capture-local numeric IDs in a
shareable report. Do not recover omitted content from transcripts or journals,
and do not upload artifacts without the user's authorization.

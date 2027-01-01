---
requires: [query]
---
# Correlate AgentProf runtime and companion system resources

Use when recorded harness CPU/RSS/JS-heap samples or a companion Linux system
trace (`<base>.system.pftrace`, opened alongside the AgentProf trace or packed
in one TAR) may explain harness CPU saturation, scheduling contention, disk I/O
stalls, subprocess churn, or memory pressure.

First check the capture scope with
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).
Filter with `WHERE capture_id IN (...)` or `WHERE root_capture_id IN (...)` when
narrowing to specific captures.

## 1. Check harness runtime counter coverage

Load `dev.agentprof.runtime` and query `dev_agentprof_runtime_summary`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.runtime;
SELECT * FROM dev_agentprof_runtime_summary LIMIT 100;
```

Rows identify capture and counter-track IDs, metric, explicit unit, sample count,
first/last sample timestamps, minimum/maximum and sampled CPU time. No rows means
these resources were not recorded. Pi commonly records them; do not claim the
other harnesses do solely because they are supported by AgentProf.

RSS and JS heap are byte gauges, not allocations or memory attribution. A terminal
zero gauge ends a counter lifetime, not evidence memory was freed to zero. The
summary's gauge extrema use positive samples. CPU is **microseconds consumed
since the previous sample**, not a utilization percentage or cumulative counter.
Its sum covers sampled intervals only; it is not automatically full-run CPU time.
Closing/baseline samples and incomplete coverage must be called out.

## 2. Align harness samples with the measured phase

Inspect the latest timestamped samples in `dev_agentprof_runtime_samples`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.runtime;
SELECT *
FROM dev_agentprof_runtime_samples
ORDER BY ts DESC, track_id
LIMIT 200;
```

If the slow phase is older than the latest 200 samples, filter
`dev_agentprof_runtime_samples` by `capture_id`, `track_id`, and numeric `ts`
bounds rather than inferring a peak from a truncated window. Locate overlapping
response, tool, or turn IDs via `dev.agentprof.models`, `dev.agentprof.tools`, or
`dev.agentprof.turns` and report sample spacing relative to the phase duration.

CPU samples describe the preceding sampling interval; use their previous sample
timestamp for overlap, not the sample instant as an execution span. Process-level
resource pressure can coincide with a tool/response without identifying its cause.
An external tool process may not be included in the harness's process samples.

## 3. Check companion system-trace coverage and alignment

When a companion `.system.pftrace` file is loaded alongside the AgentProf trace,
load `dev.agentprof.system` and check `dev_agentprof_system_coverage` first:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT * FROM dev_agentprof_system_coverage LIMIT 100;
```

Interpret coverage before reading system numbers:

- `has_system_data = 0` and `unaligned_system_machine = 0`: no companion system
  trace is loaded. Do not infer zero CPU, runnable delay, or I/O wait.
- `unaligned_system_machine = 1`: a system trace is loaded on a different
  `machine_id` than the AgentProf capture (for example an unstamped external
  `perfetto`/`tracebox` file). Report the mismatch rather than treating empty
  process-tree rows as zero CPU.
- `has_process_stats = 1` / `has_sys_stats = 1` with `has_sched = 0`: unprivileged
  capture without kernel ftrace. Process RSS, child process discovery, and host
  CPU/memory stats are valid, while per-thread `running_ms`, `runnable_ms`, and
  `uninterruptible_ms` remain `NULL` (not recorded, never zero).

Do not launch a new system recording without explicit authorization.

## 4. Summarize host pressure, process tree, and hot threads

When `has_system_data = 1`, inspect the profile rollup, host resource counters,
and process-tree breakdown (harness process vs spawned tool subprocesses):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT * FROM dev_agentprof_system_profile_summary LIMIT 100;
SELECT * FROM dev_agentprof_system_host_summary LIMIT 100;
SELECT * FROM dev_agentprof_system_process_groups
ORDER BY root_capture_id, COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC
LIMIT 50;
SELECT
  capture_id,
  pid,
  process_name,
  relation,
  depth,
  thread_count,
  ROUND(running_ms, 2) AS running_ms,
  ROUND(runnable_ms, 2) AS runnable_ms,
  ROUND(uninterruptible_ms, 2) AS uninterruptible_ms,
  peak_rss_bytes,
  perf_samples
FROM dev_agentprof_system_process_summary
ORDER BY COALESCE(running_ms, 0) + COALESCE(uninterruptible_ms, 0) DESC, peak_rss_bytes DESC
LIMIT 50;
```

Use `dev_agentprof_system_process_groups` (keyed by `process_group_key = relation || ':' || process_name`)
when comparing process trees across profiles, since OS PIDs never match across runs.

When `has_thread_state = 1`, inspect per-thread scheduling states and correlate
slow completed tool calls with overlapping process-tree activity:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
SELECT
  capture_id,
  pid,
  process_name,
  relation,
  tid,
  thread_name,
  is_main_thread,
  ROUND(running_ms, 2) AS running_ms,
  ROUND(runnable_ms, 2) AS runnable_ms,
  ROUND(uninterruptible_ms, 2) AS uninterruptible_ms,
  ROUND(io_wait_ms, 2) AS io_wait_ms,
  runnable_count,
  ROUND(max_runnable_ms, 2) AS max_runnable_ms,
  top_blocked_function
FROM dev_agentprof_system_thread_summary
ORDER BY running_ms + runnable_ms + uninterruptible_ms DESC
LIMIT 50;
SELECT
  tool_id,
  capture_id,
  tool,
  ROUND(duration_ms, 2) AS duration_ms,
  concurrent_tools,
  ROUND(harness_running_ms, 2) AS harness_running_ms,
  ROUND(child_running_ms, 2) AS child_running_ms,
  ROUND(runnable_ms, 2) AS runnable_ms,
  ROUND(uninterruptible_ms, 2) AS uninterruptible_ms,
  spawned_children,
  child_processes
FROM dev_agentprof_tool_system_activity
ORDER BY duration_ms DESC, tool_id
LIMIT 40;
```

Check `concurrent_tools`: when `concurrent_tools > 0`, multiple tools overlapped
in time, so the reported process-tree CPU and child counts are shared across the
overlapping window rather than exclusively attributable to one tool call.

Then add up the same numbers for each tool, turn and capture, to see whether a
slow call is an exception or the rule:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.system;
INCLUDE PERFETTO MODULE dev.agentprof.turn_system;
SELECT * FROM dev_agentprof_tool_system_summary ORDER BY root_capture_id, cpu_ms DESC LIMIT 50;
SELECT * FROM dev_agentprof_turn_system_activity(NULL, 50) ORDER BY prompt_id;
SELECT * FROM dev_agentprof_session_system_summary ORDER BY root_capture_id, capture_id LIMIT 100;
```

`concurrent_calls` counts the calls that overlapped another tool: their CPU time is
in both. The arguments of `dev_agentprof_turn_system_activity` are a root capture ID,
or NULL for all profiles, and the largest number of turns, earliest first.

## 5. Classify the bottleneck and report

- **Harness CPU bound**: harness main thread (`relation = 'harness'`,
  `is_main_thread = 1`) has high `running_ms` during streaming, parsing, or
  context tracking. If `has_perf_samples = 1`, inspect callstacks via
  `perf_sample` and `stack_profile_symbol`.
- **CPU contention / starvation**: high `runnable_ms` or `max_runnable_ms`
  alongside elevated `host_cpu_busy_pct` indicates more runnable threads than
  available cores.
- **Disk or filesystem I/O stall**: high `uninterruptible_ms` / `io_wait_ms`,
  `top_blocked_function`, `host_cpu_iowait_pct`, or `major_page_faults`.
- **Subprocess churn or tool memory pressure**: many `child_processes` /
  `spawned_children` or high `peak_rss_bytes` on compiler, search, or test-runner
  subprocesses.
- **External or idle wait**: a slow tool or response overlaps very little
  `running_ms`, `runnable_ms`, and `uninterruptible_ms` across the process tree,
  pointing to network/API latency, locks, or approval waits.

Name the resource peak, scheduling delay, or sampled CPU interval and the
overlapping agent phase, with capture/process/tool/track IDs, timestamp range,
units, coverage flags, and concurrency caveats. Never copy raw command lines from
unrelated host processes into a shared report; system traces are host-wide.
Follow the shared report/privacy rules.

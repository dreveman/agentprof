---
requires: [query]
---
# Analyze the inference behind an agent run

Use when a recording has both an agent and the model server that answered it, for
“why was this response slow?” down to inference steps and GPU kernels. The server
must be SGLang with its PyTorch Profiler trace, opened together with the agent
recording, usually in one TAR. First check the capture scope with
[investigate an agent run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md).

These queries need both SQL packages, `dev.agentprof` and `org.pytorch`. On the
command line, add the `--add-sql-package` flag of each.

## 1. Check which responses were matched

Requests are matched by their recorded `request_id` or `response_id`, never by
time. Load `dev.agentprof.inference_links` (mirrors the **Inference** tab):

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_links;
SELECT * FROM dev_agentprof_linked_spans ORDER BY root_capture_id, span_id;
SELECT message_id, capture_id, model, match_status
FROM dev_agentprof_inference_calls
ORDER BY message_id
LIMIT 100;
SELECT * FROM dev_agentprof_message_inference ORDER BY message_id LIMIT 100;
```

- No rows in `dev_agentprof_linked_spans`: the traces are not linked. Say so, and
  do not connect them because they overlap in time.
- `match_status` is `unmatched` or `ambiguous` when there is no single matching
  request. Report those responses, but leave them out of the analysis.
- `recorded_steps` is how many steps the profiler kept for a response, not how many
  ran. Profilers usually record only the first few, often of one response: compare it
  with the response's `output_tokens` in `dev_agentprof_responses`. The server's
  `completion_tokens` can stop where the profile stopped. Never add up recorded steps
  to explain a whole response.
- `kv_cached_tokens` and `kv_cache_source` attribute confirmed prompt KV cache reuse
  in priority order: `sglang_request` (`exported_cached_tokens` from server metadata,
  ignoring any value larger than `prompt_tokens`), `response_usage` (the agent
  response's `cache_read_tokens` when `prompt_tokens` matches the server and the
  capture reported cache reads), or `prior_kv_only` (`kv_cached_tokens` is `NULL`).
  Never treat `prior_kv_tokens` (`kv_tokens - query_tokens`) as a confirmed cache hit,
  because recording that starts mid-prefill includes earlier chunks in `prior_kv_tokens`.

## 2. Compare steps and stages

`dev_agentprof_profile_step_totals` has one row for each step, with its duration and
all of its GPU work. `dev_agentprof_profile_steps` splits that work by the part of
the model (mirrors **Inference — GPU work by stage**). Both count a step once even
when several requests share it. `dev_agentprof_message_steps` lists the steps of each
response:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
SELECT * FROM dev_agentprof_profile_step_totals ORDER BY ts, step_id LIMIT 200;
SELECT step_id, forward_id, stage, component, summed_gpu_ns
FROM dev_agentprof_profile_steps
ORDER BY ts, step_id, summed_gpu_ns DESC
LIMIT 200;
SELECT * FROM dev_agentprof_message_steps ORDER BY message_id, forward_id LIMIT 100;
```

- `stage` can be `EXTEND` (prefill), `DECODE`, `MIXED`, `VERIFY`, or `DRAFT`.
  Compare each kind only with itself. With speculative decoding, draft and target
  models may reuse `forward_id` values, which can leave `step_id` NULL.
- `step_ns` is how long the step took on the CPU. The GPU can still be working on it
  afterwards. `summed_gpu_ns` is **summed GPU work for the whole batch**, not elapsed
  time: kernels on several streams can overlap. `component` is the part of the model,
  such as `attention`.
- `step_ns` can be much longer than the GPU work. The CPU may be too slow to launch the
  kernels, which running without graphs and recording with a profiler both make
  worse. To show that the GPU really waited, look for gaps between the kernels on the
  timeline.
- `query_tokens` and `kv_tokens` are this request's tokens on a step;
  `batch_query_tokens` and `batch_kv_tokens` sum across **all** `batch_reqs` in the
  batch (including external clients not belonging to this agent, while
  `linked_requests` counts only this profile's requests). `prior_kv_tokens`
  (`kv_tokens - query_tokens`) is populated only on `EXTEND` and `MIXED` steps (NULL
  on `DECODE`, `VERIFY`, and `DRAFT`). A slow response usually has many tokens, not
  slow steps: compare its duration and `output_tokens` in `dev_agentprof_responses`
  (`dev.agentprof.models`) first.
- A batch shares its steps and kernels. Do not charge each request the full
  duration, or add it up across requests.
- A step without `step_id` has no slice, so its GPU work is unknown.

## 3. Inspect one step

Choose a `step_id` from above. These queries take the first step of the first
response:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
SELECT * FROM dev_agentprof_step_stages
WHERE step_id = (
  SELECT step_id FROM dev_agentprof_message_steps
  WHERE step_id IS NOT NULL ORDER BY message_id, forward_id LIMIT 1
)
ORDER BY summed_gpu_ns DESC;
SELECT stage, op, layer_id, kernel_name, gpu_ns, kernel_id, launch_id, gap
FROM dev_agentprof_step_evidence
WHERE kernel_id IS NOT NULL AND step_id = (
  SELECT step_id FROM dev_agentprof_message_steps
  WHERE step_id IS NOT NULL ORDER BY message_id, forward_id LIMIT 1
)
ORDER BY gpu_ns DESC
LIMIT 50;
```

- Here `stage` is the part of the model, called `component` above, and not prefill or
  decode.
- Report `cpu_annotation_ns` separately from GPU work. It is the CPU time of the
  annotations themselves, not of everything in the step.
- Keep `Unattributed`. A missing label does not mean that a stage was skipped. `gap`
  says why: a missing annotation, a graph node that can't be resolved, or a launch
  or process that couldn't be verified.
- `launch_id` is the launch on the CPU inside the step. `kernel_id` is the kernel on
  the GPU, which may run after the step ended on the CPU. Use both to check the
  timeline. Kernels without a link are not evidence of idle time.
- `dev_agentprof_stage_steps` has the mode, batch size and process of a step.
  `dev_agentprof_stage_kernels` and `dev_agentprof_stage_scopes` have the operation
  and layer of each kernel and annotation, and `dev_agentprof_inference_kernels` all
  kernels of a step.

### A kernel that records its own stages

One kernel can run a whole step, and record its operations on the GPU. Above, its time
is then split into the operations, a stage `waiting` and the rest (`gap` is
`in_kernel_events`), which add up to the kernel. The kernel divides each operation
between its workers, the cores of the GPU: SMs on NVIDIA, CUs on AMD. To find what they
wait for:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
SELECT * FROM dev_agentprof_kernel_operation_summary
ORDER BY step_id, wait_ns DESC LIMIT 100;
```

- No rows means that no kernel recorded its stages. Most don't.
- `work_ns` is the time a worker spent on the operation on average, and `wait_ns` the time
  it then waited.
- `effective_workers` of `workers`: how many would do the same work in the same time if it
  was divided evenly. 2.5 of 132 means that a few workers do nearly everything.
- `dev_agentprof_kernel_operations` has every operation with its layer. Its `slice_id`
  is the operation in the timeline, from its first worker's start to its last worker's
  end.

Why they wait, if the recording has events of single workers:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.kernel_workers;
SELECT * FROM dev_agentprof_kernel_operation_waits
ORDER BY step_id, uneven_wait_ns + handoff_wait_ns DESC LIMIT 100;
SELECT * FROM dev_agentprof_kernel_operation_workers
ORDER BY step_id, first_position, work_ns DESC LIMIT 200;
SELECT * FROM dev_agentprof_kernel_workers
ORDER BY step_id, work_ns DESC LIMIT 200;
```

- `uneven_wait_ns` is waiting until the last worker is done. Divide the work of the
  operation better. Workers don't wait after every operation, so the cause can also be
  one of the operations before it.
- `handoff_wait_ns` is what follows until the worker goes on: telling all workers, and
  work that the kernel doesn't record. Hand over less often or faster.
- A recording can have only some of the workers: compare `recorded_workers` with
  `workers`, and say how many you saw. The busiest one may be missing then.
  `effective_workers` always covers all of them, and so does `last_worker` in
  `dev_agentprof_kernel_operations`.
- `dev_agentprof_kernel_worker_operations` has every operation of every worker, with its
  slice in the timeline.

## 4. Check replayed graphs

A step that replays a CUDA graph launches many kernels at once. They have the stage
that their graph node had when the graph was captured, if the recording has the IDs of
the nodes. Otherwise their `gap` is `unresolved_graph_node`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
SELECT * FROM dev_agentprof_stage_replays ORDER BY step_id, replay_id LIMIT 100;
SELECT * FROM dev_agentprof_replay_nodes ORDER BY step_id, graph_key, node_type, stage LIMIT 100;
```

No rows means that no step replayed a graph. `dev_agentprof_replay_nodes` counts what
the graphs are **defined** to contain. These are not kernels that ran and have no
durations: do not match them to GPU slices by index, order or kernel name. Without
node IDs, record again with an SGLang that saves them, or without graphs, and say
that this changes the server's speed.

## 5. Continue on the GPU

Take the `span_id` from `dev_agentprof_linked_spans` and filter with it:

- Is the GPU busy, and with which kernels?
  [Accelerators and kernels]($SKILL_ROOT/workflows/pytorch/analyze_accelerators_and_kernels.md)
- Which operators launch them?
  [Operators and functions]($SKILL_ROOT/workflows/pytorch/analyze_operators_and_functions.md)

## 6. Report

State how many responses were matched, how many of their steps were recorded, and
that profiling slows down a server. Separate waiting for the server, prefill and
decode where the data shows them. A few recorded steps show where step time goes,
not how long the whole response spent there. Follow the shared report/privacy rules
in the entry workflow.

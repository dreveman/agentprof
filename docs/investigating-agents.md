# Exploring & Investigating Traces

Open a recording in [ui.agentprof.dev](https://ui.agentprof.dev/) (or pick one of the bundled examples) to start on **Summary**. From there you can drill down from high-level latency splits all the way into OS threads and GPU kernels.

## Key UI views

| View | What it answers |
| --- | --- |
| **Summary** | Where wall time went (model responses, tools, overlap, scripts), session rollups, context composition, and capture health (dropped events or incomplete spans). |
| **Turns** | Each user prompt expanded into a relative timeline of model responses, tool calls, and companion OS stats. |
| **Tools** | Slowest and failing tool calls, concurrency, spawned OS child processes, and **Scripted tool use** (expanding codemode scripts into their nested tool calls). |
| **Context** | Context size over time against the model’s window, category breakdown (system, tools, conversation, results), and the largest additions linked to the call that produced them. |
| **Sessions** | Primary and subagent session hierarchy, usage rollups, and **baseline pinning** for comparing multiple runs. |
| **Inference** | Appears when a recording links agent requests to SGLang / PyTorch Profiler windows: prefill vs. decode GPU work, per-step breakdowns, operators, tensors, and kernels. |
| **System** | Appears when a companion Linux system trace is loaded: harness vs. child CPU time, runnable delay, D-state I/O wait, process-tree RSS, and hot threads. |
| **Timeline & Query (SQL)** | Full Perfetto timeline with aligned agent, inference, GPU, and OS tracks, plus **Query (SQL)** and built-in `Agent Profiler:` commands (`Ctrl+Shift+P`). |

![Expanded Claude Code turn showing system activity, model responses, and tool calls](images/recorded-turns.png)

## Follow a model response into GPU kernels

Open an agent trace together with an SGLang Kineto trace—or launch the [end-to-end Glimmer example](https://ui.agentprof.dev/#!/agentprof?agentprof_example=glimmer). Requests matched by Request ID link straight into the inference server’s profiling window:

1. In **Turns**, expand a turn and any **Model response** marked with an **SGLang** badge to inspect server prompt/completion tokens and captured steps.
2. Expand a **Prefill (EXTEND)** or **Decode** step, then expand a stage (such as **Dense FFN** or **Attention**) and operation to reach the individual GPU kernels and launch instances.
3. Switch to **Inference → Overview** to compare summed GPU work across prefill and decode steps, or open **Timeline** to line up kernels with CPU launches and GPU power/temperature telemetry.

![Model response expanded into SGLang Prefill #5497, Dense FFN stages, operations, and GPU kernels](images/inference-kernels.png)

> [!NOTE]
> Kernel durations can overlap on the GPU. Summed kernel time per stage shows where GPU work was concentrated—not exclusive end-to-end request latency.

You can query the exact same links in **Query (SQL)** or via `trace_processor`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference;

SELECT s.forward_id, s.stage, s.batch_size, s.step_id,
       k.kernel_name, k.ts, k.dur
FROM dev_agentprof_inference_calls c
JOIN dev_agentprof_inference_steps s USING (file_id, rid)
LEFT JOIN dev_agentprof_inference_kernels k USING (step_id)
ORDER BY s.forward_id, k.ts
LIMIT 100;
```

## Inspect companion system traces

On Linux hosts where Perfetto `tracebox` is available, Agent Profiler records `<base>.system.pftrace` alongside `<base>.pftrace` on a shared `CLOCK_BOOTTIME` clock. Open both files together to correlate model/tool stalls with:

- Harness CPU vs. spawned child-process CPU time
- Runnable scheduling delay and uninterruptible (`D`-state) I/O wait
- Process-tree peak RSS and hot OS threads

## Compare runs & pin a baseline

Open multiple recordings together via **Open recordings** (**At the same time**). Clock snapshots preserve each capture’s wall-time offset while keeping per-session metrics separate.

In the **Sessions** tab, click the bookmark button on any row to pin it as the **baseline**. Every other session row then displays absolute and percentage deltas for recorded window, token totals, tokens/s, context usage, turns, responses, and tool calls.

![Claude Code activity split and context composition](images/agent-overview.png)

## Save the state of the UI

Choose **More options → Save UI state** to download a small state file capturing the current page, open rows, sorting, selected profile and baseline, timeline tracks, zoom, pins, notes, and assistant tabs. Reloading the page preserves your state automatically, and **Open UI state** restores a saved view on the same recording.

To share a recording and its saved UI state via a link, see [Google Drive sharing](google-drive.md#share-a-recording).

## Build custom views with Intelletto

Open the **Intelletto** assistant in the side panel (after configuring an LLM provider in Settings) to generate custom tabs with SQL-backed tables, metric scorecards, and comparison bars over `dev.agentprof.*` modules—with sorting, filtering, and links back to timeline slices.

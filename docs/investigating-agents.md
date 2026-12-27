# Investigating an agent run

Load a supported agent recording to open **Overview**. The Summary tab shows recorded activity,
model responsiveness, tool work, concurrency, and capture health. **Turns** groups
recorded user interactions; expand a turn for a simplified model/tool timeline.
**Tools** and **Sessions** provide detail tables. Select an operation to reveal it
in the timeline; **Open timeline** opens the default workspace, where grouped
agent tracks appear alongside native inference, GPU, and system tracks. The command palette (`Ctrl+Shift+P`) provides the `Agent Profiler:` SQL
queries for additional investigation; **Query (SQL)** in the top bar supports custom queries.

Opening or switching an agent profile prepares the built-in tabs before showing
content. The loading screen names the active phase and shows its elapsed time.
**Profile load timings** remains available below the tabs afterward. The preload
includes the initial page of turns and their timelines, plus linked PyTorch
windows and the initial inference step details when present. Larger result sets
remain paginated; fetching more rows or asking for detailed profiler call
instances still loads that additional data on demand.

A right-pointing chevron marks a collapsed row. Click the label, metrics, or
chevron to expand it in place; click again to collapse. With the chevron
focused, Enter and Space do the same. A straight arrow opens another analysis
view, and a diagonal arrow opens the timeline without toggling the row.

The activity bar shows model-only time, tool-only time, and their overlap, counting
each measured interval once. It excludes unfinished tools and missing message
durations. Uncovered time is not classified as waiting. Combined timing and
concurrency are unavailable when clock conversion errors are reported. Token
sums include reported values only; usage coverage counts expose missing values.
The **Summary** tab groups model responses by provider and model. Singular model wording appears
only for one captured session with one known model; model changes and unknown
metadata use neutral headings. Aggregate charts state their session scope.

Start with **Capture health** to check for dropped events and lane overflows. **Slow tools** shows recorded errors and
incomplete spans; **Turns** retains model-response usage and stream timing details.
The default Perfetto workspace remains available for runtime counters and the
full original track hierarchy.

## Inspect companion system traces

On Linux hosts where Perfetto `tracebox` is available (`PATH`, `AGENTPROF_TRACEBOX`,
or built with `python3 tools/perfetto build-tracebox`), AgentProf automatically
records a companion `<base>.system.pftrace` file alongside `<base>.pftrace` on
`CLOCK_BOOTTIME` with matching `machine_id` (disable with `AGENTPROF_SYSTEM_TRACE=0`,
or record standalone with `bun tools/record-system.ts`). Open both files together
via **Open recordings** (or pack them into one TAR) to unlock:

- **Summary → How did the host and processes perform?** and the **System** tab:
  coverage badges (`Kernel sched`, `Process stats`, `Host stats`, `CPU stacks`),
  harness vs. spawned tool-child CPU time, runnable delay, uninterruptible (`D`-state)
  I/O wait, process-tree RSS, hot threads, tool-level system correlation, and host
  CPU/memory/page-fault metrics.
- **Tools → Spawned tool processes**: descendant OS processes launched during the
  capture window.
- **Timeline**: Perfetto’s host tracks (including scheduling, frequency, and
  memory where recorded) and native process groups. Expand a process to see
  its OS thread-state tracks and memory counters. Use the Tools tab to
  identify which descendant processes were spawned by tool calls.

Agent-only recordings leave the **System** tab and system track groups hidden.

## Inspect turns

A turn is a recorded prompt interaction, not one model response or native
model/tool iteration. Its header shows the distinct recorded model/provider pairs
once, including multiple pairs if responses within the turn use different identities.
Its waterfall keeps operations on a shared relative time
axis; overlapping work is visible rather than summed into elapsed time. Complete
turns use recorded prompt boundaries. Incomplete turns show only observed work,
not the capture end or the time until the next prompt. Unattributed gaps are not
assumed waiting. Recordings without prompt boundaries retain a model-response
fallback; ambiguous/background work remains available in the full timeline.

## Follow a model response into GPU work

Open the harness and SGLang Kineto traces together or choose **More options →
Open end-to-end inference example**. When a request from the selected agent or
one of its subagents links to a PyTorch profiling window, **Inference** appears
alongside **Turns**. Use **Explore inference** in Summary to open its Overview,
or click the accelerator name to go straight to **Inference → Accelerator**.
If several windows are linked, **Profiling window** switches between them.
Loading an unrelated GPU recording does not create an inference link.

- **Overview** compares summed GPU work by stage across recorded prefill and
  decode steps. Each column covers a different number of steps; percentages
  are relative to that column, not end-to-end request latency.
- **Steps** lists the linked batches. Select a response to filter this list
  and its comparison. Shared steps count once. The **Explore inference**
  action inside an expanded model response opens Steps with that filter set.
- **Functions**, **Operators**, **Tensors**, **Accelerator**, and other
  available profiler views cover the whole selected window, including
  concurrent work. They do not inherit the response filter. Opening a
  PyTorch recording on its own retains the standalone profiler.

In **Turns**, expand a turn. A chevron and an **SGLang** badge
show which **Model response** rows have an unambiguous server match and how
many steps were captured. Expand a marked row to see server token counts,
the match method and recorded steps. Unmatched responses link to the timeline.
The capture may cover only part of the request. Expand a **Prefill** or
**Decode** row to see the breakdown directly. The timeline icon next to the
response and the **CPU step** link select their respective trace events.

- **Measured batch work** separates CPU annotation time from summed GPU
  work. Nested CPU scopes count once. GPU durations can overlap. A dash is
  missing evidence, not a measured zero. Expand a stage, then its operations,
  to reach the same kernel table as **Inference → Accelerator**. Kernels are
  aggregated over model layers.
  Launch instances here are scoped to this branch of the selected step.
  **Unattributed** groups linked kernels by reason. Expand a reason to see
  its kernel table. Missing scopes indicate that the runtime launch was not
  enclosed by a recorded stage or operation. A missing operation label alone
  does not discard a known stage. Coverage is the fraction of summed GPU
  work with a stage, not the fraction of the whole request observed.
  In the [Glimmer example](../examples/glimmer/README.md), expand the first
  response and **Prefill (EXTEND) #1817** to inspect stage-level kernel work.
  Open the timeline to see the GPU telemetry recorded alongside that workload.
- **Graph definition** appears for graph replays with a recorded map. It
  counts labeled kernel nodes once per graph definition, not once per replay.
  Its bars show shares of nodes, **not time**. When capture indices cannot
  be matched to CUDA node IDs, inspect timed kernels separately under
  **Unattributed → Unresolved graph node mapping**.

Expand a kernel and its **Launch instances**. When layers were recorded, each
launch names its layer. Sort by **Duration** to find slow ones. The timeline
icon next to a launch number selects the GPU event. Expand the instance and
choose **Open CPU launch in timeline** to inspect its host submission.

For programmatic analysis or **Query (SQL)** in the top bar, use the [coverage query](../ai/skills/dev.agentprof/workflows/agentprof/investigate_agent_run.md#follow-a-model-call-into-sglang)
to find a matched assistant message. Then replace `18101` below with its `message_id`:

```sql
INCLUDE PERFETTO MODULE dev.agentprof.inference;
SELECT s.forward_id, s.stage, s.batch_size, s.step_id, s.graph_key,
       k.launch_id, k.kernel_id, k.kernel_name, k.ts, k.dur
FROM dev_agentprof_inference_calls c
JOIN dev_agentprof_inference_steps s USING (file_id, rid)
LEFT JOIN dev_agentprof_inference_kernels k USING (step_id)
WHERE c.message_id = 18101
ORDER BY s.forward_id, k.ts LIMIT 100;
```

The `step_id`, `launch_id` and `kernel_id` values are Perfetto slice IDs. For
PyTorch analysis, join `kernel_id` to `org_pytorch_kernel_instances.id` after
including `org.pytorch.kernels`. The kernel may run after the CPU step ends.
These are batch-level associations, not measurements of exclusive request cost.
A missing link means insufficient evidence, not zero work. In particular, if
multiple recordings reuse a forward ID on the same machine, the request still
shows its recorded membership but the ambiguous step slice is left unlinked.

## Find where the time went

Start with the run's wall-clock interval. Locate the longest model requests
and tool calls, then inspect the surrounding turn. A slow tool, repeated model
requests, and a long interval without recorded work suggest different next
steps. An empty interval alone does not identify what the agent was waiting on.

## Inspect scripted tool use

**Tools → Scripted tool use** separates script wall time from individual tool
work and lists up to 100 scripts. Expand a script to see its recorded nested
calls and select a call to open it in the timeline. Flow arrows connect the script to each call. Scripts
without recorded child calls remain visible, including scripts that only inspect
persistent state. Script duration is excluded from tool totals and concurrency;
**Scripts only** shows measured time outside nested tools or model responses.

Session subtitles display the harness-provided `session_labels` string list.
The UI shows distinct labels observed in that capture, without adding subagent
labels to its launching session. Missing or empty lists produce no subtitle.
Pi adds `codemode` when that tool is enabled. The built-in **Pi vs Claude Code**
example uses the same model, prompt, and source snapshot. It pairs the fastest
correct Pi codemode attempt from three rounds with Claude Code from that round.
Compare Recorded window, context usage, and token totals together; this is a
selected example, not a general speed benchmark. See the
[example notes](../examples/harness-comparison/README.md) for selection and timing details.

## Follow delegated work

Expand a session in **Sessions** to see its recorded subagent sessions. Their
usage and activity also contribute to the primary session's overview row.
Follow a delegation flow into the timeline to compare start and finish times
and inspect where work overlaps. Check whether the primary agent could continue
or was waiting for a result, when wait events are available.

Overlapping durations must not simply be added to estimate elapsed time.
Parallel activity can occupy more total agent time than the run's wall time.

## Inspect repeated work and usage

Look for repeated tool calls or model requests within a turn. Use recorded
arguments and outcomes to distinguish retries from distinct operations.
Where usage counters exist, inspect them alongside timing and keep missing
values distinct from zero.

## Check whether a change helped

Record comparable runs with the same task, harness settings, and model.
Consider run duration, individual operation durations, failures, and recorded
usage together. Model variability, caches, and external services can affect
results, so a single faster run is not enough to establish an improvement.

The [Pi / Claude Code diagnostic suite](../tools/experiments/harness-comparison/README.md)
separates serial tool loops, parallel scheduling, bounded coding, and read-only
delegation. It checks required work and correctness independently of timing,
retains all attempts, and produces paired traces for the UI. Its report includes
request-to-headers time: response-only metrics currently use different boundaries
in the two capture implementations.

## Build custom tabs with the assistant

Open the Intelletto assistant (side panel) and ask it to add a custom tab:
it can create tabs containing table, metrics-scorecard, or comparison-bar
cards backed by PerfettoSQL over the `dev.agentprof.*` modules — for
example, tool work by session, turn latency by model, or classifier
answers by question. Cards are validated when created, support sorting,
per-column filters, row baselines, and links back to timeline slices,
and can be updated or removed by asking the assistant again. Custom tabs
are per-trace and are not persisted with the recording. The assistant
needs a configured LLM provider in Settings before it can answer.

## Save the state of the UI

**More options → Save UI state** downloads a small file with what you see: the
open page and tab, open rows, sorting, selected profile and baseline, timeline
tracks, zoom, pins and notes, the selected event, and tabs that the assistant
made. To see it again, open the same recording and choose **Open UI state**.

Queries of assistant tabs don't run until you choose **Run query**.

The file doesn't contain the recording, but it can contain names from it, such
as tool, kernel and track names, and the queries of assistant tabs. It works
only with the recording that it was saved from. Reloading the page keeps the
state too.

The [end-to-end example](../examples/glimmer/README.md#saved-ui-states) has
states that a link can open.

To give others a link that opens your own recording like this, [share it with
Google Drive](google-drive.md#share-a-recording).

## Compare captures

Pin a session as the **baseline** (bookmark button on its row in the Sessions
tab) to see every other session's metrics in the Summary and Sessions tables
with the difference versus that baseline underneath: recorded window,
input/output tokens, tokens/s, context, turns, responses, and tool calls. The
baseline bar switches differences between absolute + percent, percent only, and
off, and clears the baseline. Sessions can be completely different tasks, so a
difference only describes the two recordings — it is never evidence that one
run was better, and harness/model/effort are marked as differing rather than
subtracted. Context share is compared only when both sessions recorded the
same context window; otherwise the peak-context token difference is shown.
Missing measurements stay “Not recorded” and get no difference.

**What happened in this profile?** shows aggregate output tokens per second,
the elapsed wall window, measured model-busy time, and peak concurrent model
responses above one row per session.
A row includes its recorded subagent sessions, whether the recordings come from
one file or several loaded files. The table begins with Agent, Model, and
Session. Session excerpts the earliest recorded prompt from that session; selecting
it opens the full prompt in the timeline. When prompt text was not recorded,
it shows an abbreviated session ID instead. Configuration, token totals,
tokens per second, context usage, recorded window, model-busy share, peak
concurrent model responses, turns, tool calls, and incomplete operations appear
together; no comparison mode needs to
be enabled. Tokens per second uses only responses with both reported output
usage and measured duration. Model-busy share uses the session's recorded window
and counts overlapping responses once. The Recorded window sparkline shows when
measured model responses or completed tools were active across that window;
overlapping work counts once. It remains unrecorded without measured intervals.
Peak responses counts overlapping measured model-response spans, including
subagent sessions.
Context usage compares each capture's peak context with its recorded model limit
and is unavailable when that limit changes during a capture.

Use **Open recordings** on the front page or **More options → Open trace files**,
select the recordings, and choose **Open Traces**
on the **At the same time** tab. Automatic clock alignment preserves their wall-time
offsets, including for sequential runs. The table shows each session's
harness icon, provider and model together, effort, reported input/output tokens,
per-session token rate, context usage, and model-busy share. `/tracing start <name>`
supplies a variant label. Capture IDs
separate repeated recordings of the same Pi session; the table does not infer settings
from filenames or identify installed extensions automatically.

The timeline uses native process rows for real OS processes. When an agent maps
one-to-one to a process, its process labels appear on that row. Repeated captures
and agents sharing a process remain generic child groups; an agent without a
process association stays a generic group. Other overview charts aggregate all
loaded captures. The table shows each capture's recorded window separately, so gaps between
independent runs do not inflate these durations.
Cross-machine overlap depends on the machines' wall clocks being synchronized.

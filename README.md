# <img src="third_party/overlays/perfetto/ui/src/assets/agentprof-icon.svg" width="44" height="44" align="absmiddle" alt=""> Agent Profiler

Agent Profiler is a holistic profiling and observability toolkit for agentic
workloads. It’s designed for agents to efficiently investigate complex systems
and produce visual evidence that makes their findings easy for people to
understand and verify.

[Explore the UI](https://ui.agentprof.dev/) · [Getting started](#getting-started) · [AI skill](#ai-analysis-skills) · [Investigation guide](docs/investigating-agents.md) · [Evidence reports](docs/evidence-reports.md) · [Development](CONTRIBUTING.md)

## Where can we save the most time?

This is the kind of investigation we want you to be able to hand to an agent:

> Take a holistic look at the agent workloads in these traces. Rank the best
> opportunities to reduce end-to-end latency. For each one, explain what to
> change, how much time it could save, and what evidence supports that estimate.
>
> Write a static HTML report I can verify. Use the same Perfetto UI widgets
> I’d see in the full UI to show the evidence for each key finding. Include
> deep links to the relevant trace selections so I can explore further.
> Distinguish what you measured from what you inferred.

## From a user prompt to events inside a GPU kernel

Agent Profiler brings agent execution and inference serving together on one
Perfetto timeline. An agent can query the combined recordings to follow a user
prompt through tool calls and model turns, then drill into a single request.
How much context did it use? How long did the server spend processing input
(prefill) and generating tokens (decode)? Which GPU kernels ran during each
stage, and what do the recorded events and counters inside those kernels reveal?

The goal is to find improvements you’d miss by profiling one layer in isolation.
Suppose an agent sends the same long prefix on every turn. The harness can show
repeated input tokens, but not whether the inference server reused cached work.
A GPU profile can show expensive input processing, but not why the agent sent
that input. Together, those observations help you decide whether to trim the
context, improve cache reuse, or optimize a kernel.

### Follow a model response to the GPU

In the [UI](https://ui.agentprof.dev/), choose **Open end-to-end inference
example** on the front page. This [Pi session running Muse Glimmer 1.5 on
SGLang](examples/glimmer/README.md) links five agent responses to five
prefill steps and 10 decode steps. The same archive includes GPU power,
temperature, and utilization tracks, and the prompt, tool output and replies.

Jump straight to [the server steps behind the first
response](https://ui.agentprof.dev/#!/?agentprof_example=glimmer&example_state=first-response-steps)
or [the slowest GPU
kernel](https://ui.agentprof.dev/#!/?agentprof_example=glimmer&example_state=slowest-kernel),
or find them yourself:

On **Summary**, choose **Explore in Turns** next to **SGLang inference**.
Expand the turn and the first **Model response** marked **SGLang · 3 steps**.
Open **Prefill (EXTEND) #1817**, then expand a stage and operation to see the
kernels it launched across all layers.

![Model response expanded to its reply, server tokens, prefill step, stages, operations and GPU kernels](docs/images/inference-kernels.png)

Select **Inference → Overview** to compare how summed GPU kernel time is
distributed across prefill and decode.

![Summed GPU work per stage, compared between five prefill steps and 10 decode steps](docs/images/inference-stages.png)

Kernel durations can overlap. Use **Inference → Accelerator** to inspect
launch instances and **Timeline** to see how they line up with the CPU work
and GPU telemetry before drawing conclusions about request latency.

### More examples of performance evidence

**What happened after the prompt?** Expand a turn in **Turns** to see
how model responses and tool calls fit together on a simplified timeline. When
a [system trace](docs/investigating-agents.md#inspect-companion-system-traces) was recorded alongside the agent,
the turn also shows CPU time, scheduling delay and memory.

![Expanded Claude Code turn showing system activity, and model responses and tool calls on a timeline](docs/images/recorded-turns.png)

**Where did the time go?** In this [Claude Code run](examples/claude-coding/README.md),
model responses alone account for 21.15 of 21.75 seconds of measured activity.
Tool definitions make up 58% of the measured context. That suggests a test:
would sending fewer definitions speed up responses without hurting task quality?

![Claude Code activity split and context composition](docs/images/agent-overview.png)

**Would faster scheduling reduce inference latency?** In this [SGLang
recording](examples/sglang/README.md), GPU kernels overlap with annotated
functions for 69.70 ms of a 74.97 ms window. Before optimizing a long scheduler
call, check whether it delays the next batch or runs alongside GPU work.

![Expanded profile timeline showing SGLang scheduler calls and CUDA graph replays alongside GPU activity](docs/images/pytorch-overview.png)

To explore this separate CUDA graph recording, choose **More options →
Open inference serving example** and expand **Profile timeline** in **Summary**.

## Explore a recording

An agent recording opens on **Summary**. **Turns** follows each prompt through
its model responses and tool calls. **Tools**, **Context** and **Sessions** give
details across the profile, and **System** appears when a system trace is
open too.

When a model request links an agent or one of its subagents to a PyTorch
profiling window, the **Inference** tab brings the engine details into that
agent profile. **Overview** compares prefill and decode GPU work. **Steps**
lets you filter by model response and expand individual batches. **Functions**,
**Operators**, **Tensors**, and **Accelerator** describe the selected window.
See the
[drill-down guide](docs/investigating-agents.md#follow-a-model-response-into-gpu-work)
for the SQL behind the links.

Use the [AI skill](#ai-analysis-skills) to investigate Pi, Claude Code,
Codex, and Muse Code recordings alongside GPU-accelerated inference workloads
such as SGLang. The [PyTorch workflows](ai/skills/org.pytorch/workflows/pytorch/investigate_pytorch_span.md)
cover operators, GPU kernels, and accelerator utilization.

[Open the hosted UI](https://ui.agentprof.dev/) to try a harness example or
load your own recordings. Captured subagent sessions appear within their primary
session. Open multiple files together to align their clocks using recorded
snapshots. For offline use, build the native [iPhone and iPad app](ios/README.md)
and open `.pftrace` recordings from Files, AirDrop, or the Share Sheet.

## AI analysis skills

The `agentprof` skill teaches a coding agent to analyze recordings. It has workflows
for capturing a run, slow runs, model performance, inference, tools and delegation,
context pressure, runtime resources, comparing runs, and PyTorch Profiler traces.
No AgentProf checkout or UI is needed.

Install it in your agent. The recording integrations are separate, except for Pi.

**Claude Code**

```sh
claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof-skill@agentprof
```

**Codex**

```sh
codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof-skill@agentprof
```

**Muse Code**

```sh
muse plugins marketplace add agentprof-skill 'dreveman/agentprof#ai-agents'
muse plugins install agentprof-skill@agentprof-skill
```

**Pi**, with the recorder. This replaces a recorder installed from the main branch:

```sh
pi install git:github.com/dreveman/agentprof@ai-agents
```

**Other agents, or offline:** download `agentprof-ai-skill.zip` from a
[release](https://github.com/dreveman/agentprof/releases), and put its `agentprof/`
folder in your agent's skills directory. To verify the download, compare it with the
`.sha256` file. You can also
[build the skill from source](CONTRIBUTING.md#build-the-ai-release-artifact).

It works next to [Perfetto's own skill](https://github.com/google/perfetto/tree/main/ai/skills),
which covers Android, Linux and other traces. Earlier builds replaced that skill. If
your `perfetto/` folder contains `AGENTPROF_RELEASE.json`, reinstall Perfetto's.

The skill includes Perfetto's Trace Processor launcher, which downloads and verifies a
pinned native binary on first use.

Ask for an **evidence report** to get the findings as one HTML file that opens
offline, with the Agent Profiler's own charts and tables, and as a short text file for
other agents. Every number in them comes from a query on the trace. See [Evidence reports](docs/evidence-reports.md).

It works next to [Perfetto's own skill](https://github.com/google/perfetto/tree/main/ai/skills),
which covers Android, Linux and other traces. Earlier builds replaced that skill: if
your `perfetto/` folder contains `AGENTPROF_RELEASE.json`, reinstall Perfetto's.

Review trace contents before sharing them. The skill does not upload recordings, but
your agent sends what it reads to its model provider.

## Why record a trace instead of only reading a transcript?

A session transcript is useful for understanding what an agent said, requested,
and produced. It is not a substitute for a performance recording. The recording
plugins and extensions observe the running harness and preserve timing,
overlap, runtime measurements, and capture boundaries in a Perfetto artifact.
Some integrations also use transcript-reported usage or context; the two sources
complement each other.

- **Choose the capture range interactively.** Start and stop recording around
  the turn or slow phase you want to investigate, using keyboard bindings and
  recording controls rather than recording the whole session. Pi supports
  `Ctrl+Shift+T`; Claude Code provides a recording strip with focused keyboard
  controls. Start/stop commands are also available. Capture the full operation
  for complete timing; starting or stopping partway through can leave incomplete
  observations.
- **Measure runtime and OS behavior that does not belong in a conversation
  log.** For example, Pi records process CPU time, OS resident memory (RSS), and
  JavaScript heap usage, alongside native process/main-thread tracks where
  available. Correlate these measurements with model responses and tool work to
  investigate resource pressure and concurrency. Measurements vary by harness
  and platform: these are not promises of system-wide CPU profiling or thread
  scheduling data, and a transcript cannot supply missing runtime measurements.
- **Align multiple sessions and harnesses on one timeline.** The integrations
  add machine identity and clock snapshots that map capture clocks to shared
  wall-clock time. Open recordings from Pi, Claude Code, Codex, and Muse Code
  together to compare timing offsets, overlapping work, and delegated activity
  on one timeline. Recordings from different machines can be aligned too;
  accuracy depends on their wall clocks being synchronized.
- **Keep performance evidence while excluding sensitive conversation content.**
  Set `AGENTPROF_CAPTURE_CONTENTS=0` before launching a supported harness to omit
  prompt text, tool-argument values and tool output from new recordings while retaining
  timings, usage counters, and operational metadata. This is useful when you
  need a performance artifact but cannot include the code or conversation being
  investigated. Metadata-only is not anonymization: names, identifiers, and some
  paths can remain. Review artifacts before sharing, and check each harness
  guide for raw-journal and native-export limitations.

See the [Pi extension guide](packages/pi-tracing/README.md),
[Claude Code plugin guide](packages/claude-tracing/README.md), and
[trace data contract](docs/trace-data.md) for controls and measurement boundaries.

## Getting started

Install the tracing extension for your Pi account, together with the
[AI skill](#ai-analysis-skills):

```bash
pi install git:github.com/dreveman/agentprof@ai-agents
pi --tracing
```

Run a task, then exit Pi to finalize the trace and print its path. Use
`Ctrl+Shift+T` to start or stop manually, or use `/tracing start`,
`/tracing stop`, `/tracing status`, and `/tracing categories` for finer control.
To try the extension from a local checkout without installing it, run
`pi -e ./packages/pi-tracing --tracing`. See the
[extension guide](packages/pi-tracing/README.md) for options.
Recordings include prompt text and tool arguments by default. Set
`AGENTPROF_CAPTURE_CONTENTS=0` before launching any supported harness to keep
content out of new recordings; timing, usage, IDs and metadata remain. Pi's
legacy `PI_TRACING_CAPTURE_CONTENTS=0` continues to omit tool arguments,
output and replies only. Tool output is off by default; set `AGENTPROF_TOOL_OUTPUT_CHARS=4096`
to keep the start of each tool result. Pi can also keep the start of each model
reply with `AGENTPROF_RESPONSE_TEXT_CHARS=4096`, likewise off by default.
See each harness guide for raw-journal and native-export limitations.
To record every session a script launches, set `AGENTPROF_AUTO_TRACE=1` and
`AGENTPROF_TRACING_DIR=<folder>` in the environment those harnesses inherit:
each top-level session records start-to-finish into a
`<harness>-<session-id>-<timestamp>-<unique>.pftrace` file in that folder
(child sessions join their parent's trace). `AGENTPROF_AUTO_TRACE=0`
suppresses automatic capture for one launch.

For Claude Code (2.1.289+ with mods enabled, Node.js 16.20.2+), install the
[interactive plugin](packages/claude-tracing/README.md):

```sh
claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof@agentprof
claude
```

Use the recording button above the prompt, `/tracing start` and `/tracing stop`,
or let the agent use `tracing_start`, `tracing_stop` and `tracing_status` tools.
Exit also saves an active recording. Subagents share one trace; reload and
clear/resume preserve recording. The guide covers keyboard controls, automatic
recording, recovery and the optional print-mode OpenTelemetry launcher.

For Codex, install the [recording plugin](packages/codex-tracing/README.md):

```sh
codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof@agentprof
codex
```

The native Codex plugin bundles its hooks and MCP tools; it needs no Agent
Profiler installer, profile, wrapper, native telemetry exporter or fixed TCP
port. Plugin recording is tested on Linux and uses a private Unix socket;
Windows is not supported yet. Review the recording hooks in `/hooks`, then type `tracing start`. Type
`tracing stop` to begin saving, or exit Codex. Stop returns `saving` promptly;
use `tracing status` to confirm publication or see an error. Agent tools can also
start, stop and report recording status. Subagents share the same trace,
with transcript-reported token usage/context and hook-observed tools. Native
model duration, TTFT and nested script spans are unavailable in this mode.

For Muse Code, install the [native recording plugin](packages/muse-tracing/README.md):

```sh
muse plugins marketplace add agentprof dreveman/agentprof
muse plugins install agentprof@agentprof
muse plugins approve agentprof
muse
```

Type `tracing start`, run your task, then type `tracing stop` or exit Muse to
save the file. The agent can also use recording tools. Native session logs
provide response timing, token usage, tool calls and recorded subagent work.

Build and serve the UI (Python 3.11+, Git, and a C/C++ build environment;
Perfetto downloads its pinned build dependencies):

```bash
python3 tools/perfetto build-ui
python3 tools/perfetto dev-server --skip-deps
```

Open `http://localhost:10000` and choose **Open recordings**. Pi, Claude Code, Codex and Muse Code recordings
automatically open **Overview**, with activity, model, tool, concurrency, and
capture-health summaries. The top bar provides **Overview** and **Timeline** navigation.
The **Context** tab breaks down observed context and its largest additions by
session. Estimates and unavailable categories are identified explicitly; see
[context measurements](docs/context-data.md). The bundled examples include
context breakdowns for each harness.
Use the overview tabs for details or **Open timeline** to see agent, inference,
and native Perfetto tracks together in the default workspace. Use
**Query (SQL)** in the top bar for custom analysis or use the
command palette (`Ctrl+Shift+P`) to run the built-in `Agent Profiler:` queries.

Choose **More options → Open workflow example** to explore a real delegated
coding task using Anthropic's `claude-opus-5` with high effort. A primary agent launches
implementation and test workers concurrently, then a reviewer. All four sessions
are included, with parent/child identifiers and individual usage counters. Reloading reopens the bundled
recordings, so you can iterate on the UI without uploading files each time.

The front page offers examples for the selected harness. It starts with Pi and
**Open end-to-end inference example**, a [coding task served by
SGLang](examples/glimmer/README.md) with the prompt, tool output, replies and GPU
kernels in one recording. **Open Claude Code example** shows a
[recorded coding task](examples/claude-coding/README.md),
**Open Codex example** shows a [coding task with scripted tools](examples/codex-coding/README.md),
and **Open Muse Code example** shows a [coding task recorded from Muse Code](examples/muse-coding/README.md).
Each of those three fixes interval calculations and adds regression tests. All examples remain
available from the top bar's **More options** menu. The front page also lists
recordings you opened recently.

With Pi selected, choose **Open Pi vs Claude Code example** to compare the same coding task with
Pi codemode and Claude Code. This showcase pairs the fastest correct Pi codemode
run from three trials with Claude Code from the same round. Both use Haiku 4.5
with thinking off and passed independent correctness checks.
The Pi session has a `codemode` label; **Tools → Scripted tool use** expands
each script into its nested calls. See the
[comparison notes](examples/harness-comparison/README.md) for results,
measurement boundaries and reproduction.

To rebuild the bundle from the checked-in recordings without calling a model:

```bash
npm ci
npm run trace:example
```

This updates `artifacts/examples/agentprof-example.pftrace`,
`artifacts/examples/agentprof-comparison-example.pftrace`,
`artifacts/examples/agentprof-claude-example.pftrace`,
`artifacts/examples/agentprof-codex-example.pftrace`,
`artifacts/examples/agentprof-muse-example.pftrace`,
`artifacts/examples/agentprof-sglang-example.pftrace`,
`artifacts/examples/agentprof-glimmer-example.tar`, and their UI bundles.
The earlier CI audit is retained as an offline fixture at
`artifacts/examples/agentprof-codemode-example.pftrace`.
The original recordings, task, prompt, and provenance are in
[examples/pi-opus-5](examples/pi-opus-5/README.md). Open its `workflow-*.pftrace` files
with **Open recordings** to compare independent file import with the unified example.

To record another real run with your configured Pi credentials:

```bash
npm run trace:record -- --name opus-5-workflow --workflow
```

This invokes Opus 5, creates a scratch workspace under `artifacts/live-pi`, and
copies the single finalized recording (including subagents) there after verifying the task's tests. It does not
replace the reviewed bundled recordings automatically.

`npm run check:example` validates the real recordings and their merged forms,
and also generates a separate synthetic fixture for deterministic edge-case tests.
The real example includes reported token counters, context estimates, runtime
counters, and model/effort metadata. Anthropic reports cached input separately;
input counters preserve its reported input values without adding cache counts.

Recordings can also be opened in the
[upstream Perfetto UI](https://ui.perfetto.dev/) using **Open trace file**.
This provides the generic timeline; Agent Profiler's views are described in
the [investigation guide](docs/investigating-agents.md).

## How it works

```text
                                             ┌─ Agent: agentprof skill + SQL
Harness integration → Perfetto trace on disk ┤
                                             └─ Human: Agent Profiler UI
```

The harness integrations record events and available measurements. Perfetto
supplies the trace format, query engine, and timeline foundation. Agent Profiler
adds session grouping and queries. The [trace data contract](docs/trace-data.md)
documents available fields, timing semantics, and the next instrumentation
priorities.

The repository maintains a specialized Perfetto UI with an upstream revision pin,
a small patch series, and permanent overlay files. See the
[Perfetto integration layout](third_party/README.md).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and validation commands,
and [the Pi integration notes](docs/pi-integration.md) for recorder details.

## License and acknowledgments

Agent Profiler is licensed under [Apache 2.0](LICENSE) and built around
[Perfetto](https://github.com/google/perfetto). Upstream code retains its own
copyright and license notices.
The imported [Pi extension](packages/pi-tracing/package.json) retains its MIT
license declaration.

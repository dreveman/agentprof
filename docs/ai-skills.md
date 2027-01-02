# AI Analysis Skills

The `agentprof` skill teaches a coding agent to analyze Perfetto recordings of agent runs and GPU inference servers using Perfetto’s native `trace_processor` and the shared `dev.agentprof.*` and `org.pytorch.*` SQL modules. No Agent Profiler checkout or UI is required.

> [!NOTE]
> The `agentprof` skill works alongside [Perfetto’s own skill](https://github.com/google/perfetto/tree/main/ai/skills) for Android and Linux traces.

## Example prompt

Hand one or more recordings to your agent:

> Take a holistic look at the agent workloads in these traces. Rank the best opportunities to reduce end-to-end latency. For each one, explain what to change, how much time it could save, and what evidence supports that estimate.
>
> Write a static HTML report I can verify. Use the same Perfetto UI widgets I’d see in the full UI to show the evidence for each key finding. Include deep links to the relevant trace selections so I can explore further. Distinguish what you measured from what you inferred.

For an end-to-end real-world example of an autonomous coding agent running this loop to optimize cost, see the [Pi code-review cost optimization case study](/examples/pi-review-cost/) (`$0.1553 → $0.0383`, `−75.3%` on `openai/gpt-6-sol`).

## Install the skill

### Claude Code

```sh
claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof-skill@agentprof
```

### Codex

```sh
codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof-skill@agentprof
```

### Muse Code

```sh
muse plugins marketplace add agentprof-skill 'dreveman/agentprof#ai-agents'
muse plugins install agentprof-skill@agentprof-skill
```

### Google Antigravity

```sh
agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill
```

### Pi (recorder + skill together)

```sh
pi install git:github.com/dreveman/agentprof@ai-agents
```

### Other agents or offline

Download `agentprof-ai-skill.zip` from [GitHub Releases](https://github.com/dreveman/agentprof/releases), compare it with the `.sha256` file, and place its `agentprof/` folder in your agent’s skills directory. On first use, the bundled Trace Processor launcher downloads and verifies a pinned native binary.

## What the skill knows

Every workflow queries the same PerfettoSQL modules that power `ui.agentprof.dev`, so numbers reported by an agent match what you see in the UI.

| Area | Built-in workflows |
| --- | --- |
| **Agent runs** | Capturing a run, investigating slow runs, model latency & throughput, tools & subagent delegation, context growth & compaction |
| **System & comparisons** | Correlating host/process CPU, memory & I/O from companion traces; comparing runs across harnesses, models, or code changes |
| **Inference & GPU** | Following model responses into SGLang prefill/decode steps; PyTorch Profiler spans, GPU kernels, operators, memory, and distributed ranks |
| **Reporting** | Building single-file offline HTML [Evidence Reports](evidence-reports.md) backed by live SQL queries |

## Privacy

The skill runs locally and never uploads recordings on its own, but any query output your agent reads is sent to its model provider. Record sensitive sessions with `AGENTPROF_CAPTURE_CONTENTS=0` (see [Recording Controls & Privacy](recording.md)) and review traces before sharing.

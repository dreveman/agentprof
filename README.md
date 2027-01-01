# <img src="third_party/overlays/perfetto/ui/src/assets/agentprof-icon.svg" width="44" height="44" align="absmiddle" alt=""> Agent Profiler

Agent Profiler is a holistic profiling and observability toolkit for agentic
workloads, built on [Perfetto](https://perfetto.dev/). It is designed for coding
agents to investigate complex systems via SQL and produce visual evidence that
makes their findings easy for people to understand and verify.

[Website](https://agentprof.dev/) · [Open UI](https://ui.agentprof.dev/) · [Getting started](docs/getting-started.md) · [AI skills](docs/ai-skills.md) · [Evidence reports](docs/evidence-reports.md) · [Investigation guide](docs/investigating-agents.md) · [Recording & privacy](docs/recording.md) · [Contributing](CONTRIBUTING.md)

## Where can we save the most time?

Hand a recording directly to your coding agent:

> Take a holistic look at the agent workloads in these traces. Rank the best
> opportunities to reduce end-to-end latency. For each one, explain what to
> change, how much time it could save, and what evidence supports that estimate.
>
> Write a static HTML report I can verify. Use the same Perfetto UI widgets
> I’d see in the full UI to show the evidence for each key finding. Include
> deep links to the relevant trace selections so I can explore further.
> Distinguish what you measured from what you inferred.

## From a user prompt to events inside a GPU kernel

Agent Profiler brings coding-agent harnesses (**Pi**, **Claude Code**, **Codex**,
**Muse Code**, and **Google Antigravity**), companion Linux system traces (`tracebox`), and GPU
inference serving (**SGLang** / **PyTorch Profiler**) together on one Perfetto
timeline.

![Agent Profiler end-to-end workflow: record a Perfetto trace, analyze with an agent to produce an Evidence Report, then verify and drill into ui.agentprof.dev](docs/images/architecture.svg)

Open the [end-to-end inference example](https://ui.agentprof.dev/#!/agentprof?agentprof_example=glimmer)
([notes](examples/glimmer/README.md)) in [ui.agentprof.dev](https://ui.agentprof.dev/)
to follow a Pi prompt through five model responses, SGLang prefill and decode
steps, and individual NVIDIA H100 CUDA kernels—or jump straight to
[the server steps behind the first response](https://ui.agentprof.dev/#!/?agentprof_example=glimmer&example_state=first-response-steps)
or [the slowest GPU kernel](https://ui.agentprof.dev/#!/?agentprof_example=glimmer&example_state=slowest-kernel).
Browse all bundled recordings in [examples/](examples/).

![Model response expanded to its reply, server tokens, prefill step, stages, operations and GPU kernels](docs/images/inference-kernels.png)

![Expanded Claude Code turn showing system activity, and model responses and tool calls on a timeline](docs/images/recorded-turns.png)

## AI analysis skills

The `agentprof` skill teaches a coding agent to analyze recordings with
Perfetto’s Trace Processor and generate verifiable
[Evidence Reports](docs/evidence-reports.md) as both an offline HTML file for
people and a compact Markdown report (`report.md`) for other agents—no checkout
or UI required.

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

**Google Antigravity**

```sh
agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill
```

**Pi** (includes the recorder and skill together)

```sh
pi install git:github.com/dreveman/agentprof@ai-agents
```

For other agents or offline installs, download `agentprof-ai-skill.zip` from
[Releases](https://github.com/dreveman/agentprof/releases). See
[docs/ai-skills.md](docs/ai-skills.md) for workflows and privacy notes.

## Quickstart: record a run

- **Pi:** `pi install git:github.com/dreveman/agentprof@ai-agents && pi --tracing` ([guide](packages/pi-tracing/README.md))
- **Claude Code:** `claude plugin marketplace add dreveman/agentprof && claude plugin install agentprof@agentprof` ([guide](packages/claude-tracing/README.md))
- **Codex:** `codex plugin marketplace add dreveman/agentprof && codex plugin add agentprof@agentprof` ([guide](packages/codex-tracing/README.md))
- **Muse Code:** `muse plugins marketplace add agentprof dreveman/agentprof && muse plugins install agentprof@agentprof && muse plugins approve agentprof` ([guide](packages/muse-tracing/README.md))
- **Google Antigravity:** `agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing` ([guide](packages/agy-tracing/README.md))

Open `.pftrace` recordings locally in [ui.agentprof.dev](https://ui.agentprof.dev/)
(runs 100% in your browser via WebAssembly—no upload required). See
[docs/getting-started.md](docs/getting-started.md) and
[docs/recording.md](docs/recording.md) for interactive controls, automation, and
`AGENTPROF_CAPTURE_CONTENTS=0` privacy mode.

## Documentation

- [Getting started](docs/getting-started.md) — Install recorders, capture runs, and open traces
- [AI analysis skills](docs/ai-skills.md) — Autonomous trace investigation with PerfettoSQL
- [Evidence reports](docs/evidence-reports.md) — How shared UI widgets power both `ui.agentprof.dev` and paired agent/human reports
- [Exploring & investigating traces](docs/investigating-agents.md) — UI views, SGLang/GPU drill-downs, system traces, saved UI states, and baselines
- [Recording controls & privacy](docs/recording.md) — Capture switches, clock alignment, and content redaction

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) to build the UI locally
(`python3 tools/perfetto build-ui`), run tests, or preview the
[agentprof.dev website](infra/agentprof.dev/README.md) (`npm run site:serve`).

## License

Agent Profiler is licensed under [Apache 2.0](LICENSE) and built on
[Perfetto](https://github.com/google/perfetto). Upstream code retains its own
copyright and license notices.

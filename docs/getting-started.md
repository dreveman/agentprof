# Getting Started

Agent Profiler records coding-agent runs, companion OS activity, and GPU inference serving into standard [Perfetto](https://perfetto.dev/) traces. A coding agent analyzes and optimizes in a loop via PerfettoSQL, producing paired agent and human [Evidence Reports](evidence-reports.md)—with direct drill-down into [ui.agentprof.dev](https://ui.agentprof.dev/) whenever you want to explore the full timeline.

![Agent Profiler end-to-end workflow: record a Perfetto trace, optimize in an agent loop, produce paired agent and human Evidence Reports, and drill into ui.agentprof.dev when needed](images/architecture.svg)

## 1. Install a recorder & capture a run

Pick your coding harness below. Every recorder writes a standard `.pftrace` file on disk—no background collector or upload required.

### Pi

Installs both the Pi tracing extension and the `agentprof` AI analysis skill:

```sh
pi install git:github.com/dreveman/agentprof@ai-agents
pi --tracing
```

Run a task and exit Pi to finalize the trace and print its path. Press `Ctrl+Shift+T` or use `/tracing start` and `/tracing stop` to capture a specific turn. See the [Pi extension guide](../packages/pi-tracing/README.md) for all options.

### Claude Code

Requires Claude Code 2.1.289+ with mods enabled and Node.js 16.20.2+:

```sh
claude plugin marketplace add dreveman/agentprof
claude plugin install agentprof@agentprof
claude
```

Use the recording strip above the prompt, `/tracing start` and `/tracing stop`, or let Claude call `tracing_start` and `tracing_stop`. Subagents join the same trace automatically. See the [Claude Code plugin guide](../packages/claude-tracing/README.md).

### Codex

Requires Codex CLI 0.160.0+ and Node.js 16.20.2+ (Linux):

```sh
codex plugin marketplace add dreveman/agentprof
codex plugin add agentprof@agentprof
codex
```

Review hooks in `/hooks`, type `tracing start`, run your task, then type `tracing stop` or exit Codex. Check `tracing status` for the output path. See the [Codex plugin guide](../packages/codex-tracing/README.md).

### Muse Code

Requires Muse Code 1.4.1+ with plugins enabled and Node.js 16.20.2+:

```sh
muse plugins marketplace add agentprof dreveman/agentprof
muse plugins install agentprof@agentprof
muse plugins approve agentprof
muse
```

Type `tracing start`, run your task, then type `tracing stop` or exit Muse to save the recording. See the [Muse Code plugin guide](../packages/muse-tracing/README.md).

### Google Antigravity

Requires Google Antigravity (`agy` CLI, App, or IDE) with plugins enabled and Node.js 16.20.2+:

```sh
agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing
agy
```

Type `tracing start`, run your task, then type `tracing stop` (or exit `agy --no-server`) to save the recording—or let Antigravity call the bundled `tracing_start` / `tracing_stop` MCP tools. Subagents join the same trace automatically. See the [Antigravity plugin guide](../packages/agy-tracing/README.md).

## 2. Investigate & review

- **Have an agent analyze it (recommended):** Install the [AI analysis skill](ai-skills.md) and ask your agent to investigate the recording and produce an offline HTML [Evidence Report](evidence-reports.md).
- **Explore interactively in the browser:** Open `.pftrace` files locally in [ui.agentprof.dev](https://ui.agentprof.dev/) (processed in WebAssembly—nothing is uploaded), or explore the [bundled examples](../examples/) in the Profiler UI.

## Next steps

- [AI Analysis Skills](ai-skills.md) — Teach your agent to investigate traces with PerfettoSQL.
- [Evidence Reports](evidence-reports.md) — How shared UI widgets power both `ui.agentprof.dev` and offline agent-authored reports.
- [Exploring & Investigating Traces](investigating-agents.md) — Follow prompts through tool calls, OS telemetry, and GPU kernels.
- [Recording Controls & Privacy](recording.md) — Control capture scope, automation, and content redaction.

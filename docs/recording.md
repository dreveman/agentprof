# Recording Controls & Privacy

## Why record a trace instead of only reading a transcript?

A conversation transcript tells you what an agent said, called, and returned. It does not capture wall-clock overlap, OS behavior, or GPU inference work. Agent Profiler’s recorders preserve timing, concurrency, runtime measurements, and capture boundaries in a standard `.pftrace` file:

- **Interactive capture range:** Start and stop recording around the slow turn you care about (`Ctrl+Shift+T` in Pi, the recording strip or `/tracing start` in Claude Code, `tracing start` in Codex, Muse Code, and Google Antigravity) instead of logging an entire session.
- **Runtime and OS telemetry:** Correlate model calls and tools with process CPU time, resident memory (RSS), JS heap, and—on Linux hosts with Perfetto `tracebox`—kernel scheduling, runnable delay, D-state I/O, and spawned child processes.
- **Multi-session clock alignment:** Recorders emit machine identity and clock snapshots (`CLOCK_BOOTTIME` paired with `CLOCK_REALTIME`). Open traces from different harnesses or machines together to compare timing and overlap on one timeline.
- **Content-free performance artifacts:** Omit prompt text, tool arguments, tool output, and replies while retaining timings, token counts, and operational metadata.

## Environment variables

Set these before launching any supported harness:

| Variable | Default | Effect |
| --- | --- | --- |
| `AGENTPROF_CAPTURE_CONTENTS` | `1` (on) | Set to `0` to omit prompt text, tool arguments, tool output, and model replies from new recordings. Timings, token usage, IDs, and model metadata remain. |
| `AGENTPROF_TOOL_OUTPUT_CHARS` | `0` (off) | Maximum UTF-16 code units of each tool result to keep on tool spans (e.g. `4096`, capped at `65536`). |
| `AGENTPROF_RESPONSE_TEXT_CHARS` | `0` (off) | Maximum UTF-16 code units of each Pi model reply to keep on response spans (reasoning is never recorded). |
| `AGENTPROF_AUTO_TRACE` | off | Set to `1` with `AGENTPROF_TRACING_DIR=<dir>` to automatically record every scripted session into `<dir>` (child sessions join their parent’s trace). Set to `0` to suppress auto-capture for one launch. |
| `AGENTPROF_SYSTEM_TRACE` | `1` (on) | On Linux hosts with Perfetto `tracebox`, records a companion `<base>.system.pftrace`. Set to `0` to disable. |

> [!WARNING]
> Metadata-only mode (`AGENTPROF_CAPTURE_CONTENTS=0`) is not full anonymization: tool names, session IDs, model names, and some paths can remain. Always review traces before sharing them externally.

## Harness guides

Each harness exposes different lifecycle hooks and timing boundaries. See the package guides for full controls, flags, and harness-specific details:

| Harness | Package Guide |
| --- | --- |
| **Pi** | [packages/pi-tracing/README.md](../packages/pi-tracing/README.md) |
| **Claude Code** | [packages/claude-tracing/README.md](../packages/claude-tracing/README.md) |
| **Codex** | [packages/codex-tracing/README.md](../packages/codex-tracing/README.md) |
| **Muse Code** | [packages/muse-tracing/README.md](../packages/muse-tracing/README.md) |
| **Google Antigravity** | [packages/agy-tracing/README.md](../packages/agy-tracing/README.md) |

Building a new harness integration or custom SQL? See the low-level [trace data contract](trace-data.md) and [context schema](context-data.md) in the repository.

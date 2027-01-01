# Agent Profiler for Google Antigravity (`agy`)

Record Google Antigravity sessions (CLI, App, and IDE), subagents, tool executions, context growth, compactions, and companion Linux OS traces as standard [Perfetto](https://perfetto.dev/) `.pftrace` files.

## Requirements

- Google Antigravity (`agy` CLI, App, or IDE) with plugins enabled
- Node.js 16.20.2+ on `PATH`
- Optional: Perfetto `tracebox` on Linux for companion `<base>.system.pftrace` OS & CPU callstack traces

## Install

Install the native Antigravity recorder plugin:

```sh
agy plugin install https://github.com/dreveman/agentprof/tree/main/packages/agy-tracing
```

To also let Antigravity analyze recordings and generate Evidence Reports via PerfettoSQL, install the AI analysis skill:

```sh
agy plugin install https://github.com/dreveman/agentprof/tree/ai-agents/plugins/agentprof-skill
```

## Recording controls

Start Antigravity normally (`agy`) and use either typed prompts (intercepted in `PreInvocation` before any model call—zero tokens used) or the bundled MCP tools:

| Control | Effect |
| --- | --- |
| `tracing start` / `tracing start path/to/run.pftrace` | Start recording this conversation (and any spawned subagents). |
| `tracing status` | Show current recording state and output path. |
| `tracing stop` | Finalize and save the `.pftrace` recording (plus companion `.system.pftrace` on Linux). |
| `tracing drive status` / `tracing drive dismiss` | Inspect Google Drive auto-upload status or hide the one-time startup hint. |
| MCP tools: `tracing_start`, `tracing_stop`, `tracing_status` | Programmatic controls exposed via `mcp_config.json` (`_meta` conversation routing). |

When running `agy --no-server`, a lightweight detached exit watcher automatically finalizes an active recording if Antigravity exits before `tracing stop`.

## Automation & environment variables

| Variable | Default | Effect |
| --- | --- | --- |
| `AGENTPROF_AUTO_TRACE` | off | Set to `1` to start recording automatically on `SessionStart` (`0` disables for one run). |
| `AGENTPROF_AGY_AUTO_START` | off | Antigravity-specific auto-start toggle (or run `agentprof-agy configure --auto-start`). |
| `AGENTPROF_AGY_FINALIZE_ON_STOP` | off | Set to `1` to finalize automatically when the root conversation reaches `Stop` with `fullyIdle: true` (useful for scripted `agy -p` runs on a shared server). |
| `AGENTPROF_TRACING_DIR` | `./agentprof-traces` | Directory for auto-generated `.pftrace` output files. |
| `AGENTPROF_TRACING_LABELS` | unset | Comma-separated session labels (e.g. `baseline,fast`) attached to `profile (1)` for baseline comparisons. |
| `AGENTPROF_CAPTURE_CONTENTS` | `1` (on) | Set to `0` (or run `agentprof-agy configure --no-content`) to omit prompt text, tool arguments, tool output, and model replies. Model thinking/reasoning text is never recorded. |
| `AGENTPROF_TOOL_OUTPUT_CHARS` | `0` (off) | Maximum UTF-16 code units of each tool result to keep on tool spans (capped at `65536`). |
| `AGENTPROF_RESPONSE_TEXT_CHARS` | `0` (off) | Maximum UTF-16 code units of each assistant reply to keep on response spans (capped at `65536`). |
| `AGENTPROF_SYSTEM_TRACE` | `1` (on) | On Linux with `tracebox`, records a companion `<base>.system.pftrace`. Set to `0` to disable. |
| `AGENTPROF_SYSTEM_TRACE_PERF` | `0` (off) | Set to `1` on Linux to include `linux.perf` CPU callstack sampling in the companion system trace. |

## What is recorded

- **Turns & model responses:** Millisecond-level response intervals joined from `PreInvocation` / `PreToolUse` / `PostInvocation` hooks and `PLANNER_RESPONSE` entries in `transcript_full.jsonl` (`model`, `provider`, `input_tokens`, `cache_read_tokens`, `output_tokens`, normalized `prompt_tokens`, `response_id`, and optional cost when present).
- **Tools & concurrency:** Exact `PreToolUse` → `PostToolUse` overlap, `call_id`, `exit_code`, error status, and optional bounded arguments/output.
- **Subagents:** Child conversations spawned via `invoke_subagent` join the root trace automatically with `parent_session` / `child_role`, `Delegates` spans, and flow edges.
- **Context & compactions:** Context composition snapshots attached directly to `assistant-message` slices (linking cleanly to prompt cache reuse) and `CHECKPOINT` compaction spans (`trigger`, `skipped`, `success`, `tokens_before`, `tokens_after`).
- **Companion OS trace:** Detached Linux `tracebox` capture on `CLOCK_BOOTTIME` stamped with the same host `machine_id`, anchored on the `agy` host process PID.

## Recovery & offline conversion

If an active recording is interrupted without finalizing, recover it with:

```sh
agentprof-agy recover --session <CONVERSATION_ID>
```

To convert an existing `transcript_full.jsonl` offline (1-second transcript timestamps, without hook timing):

```sh
agentprof-agy convert ~/.gemini/antigravity-cli/brain/<ID>/.system_generated/logs/transcript_full.jsonl out.pftrace
```

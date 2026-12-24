# pi-tracing

Self-controlled Perfetto capture for Pi. Records agent/LLM/tool/session activity to
canonical `.pftrace` protobuf files you open in the Perfetto UI or query with
`trace_processor`. No daemon, socket, or sidecar is required.

This package contains the recording side of Agent Profiler: POSIX only,
`PATH`-resolved tooling, and no runtime packages beyond Pi's own. The package is
licensed under [Apache-2.0](LICENSE).

From the repository root, load it with `pi -e ./packages/pi-tracing --tracing`.
The workspace lockfile records the tested Pi and TypeScript versions.
See [the data contract](../../docs/trace-data.md) for structured annotations.
Recording starts and stops explicitly or with Pi's process lifetime. Flight
recording, a system tracing backend, and automatic rollover are unsupported.

## Usage

```text
/trace <prompt>              record just this prompt's turn, then print the trace path
/tracing start [name]        start recording (creates <name>.pftrace.part)
/tracing stop                 stop, finalize, and publish .pftrace
/tracing status               show state, counts, config errors, and last trace
/tracing categories [cat on|off | save]   list or mutate live category filter
/tracing probe                check clock and runtime capabilities inside Pi
```

Agents can control the same recorder with Pi tools:

```text
tracing_start({"name":"benchmark", "output_path":"recordings/benchmark.pftrace"})
tracing_stop({})
```

`/trace <prompt>` is the one-turn shortcut: it starts a recording, submits the
prompt as a normal user message, and stops and publishes when the turn settles,
printing the trace path. It refuses to run while a recording is already active
(stop it first) or while the agent is busy, and uses the default output path
below. Child sessions launched by the turn join the same recording.

Both `tracing_start` arguments are optional. Relative output paths resolve from
Pi's working directory; without one, traces go to the default directory below.
Start returns the expected absolute path. Stop returns the actual published path
and any finalization warning. An existing `.pftrace` or `.pftrace.part` at the
requested path is never overwritten. Child sessions contribute to the owner's
recording and cannot choose a separate output path.

Shortcuts (TUI only, headless uses the commands/flags above):

- `ctrl+shift+t` — optional manual toggle (start if off, stop if recording)

Flags / env:

- `pi --tracing` (registered boolean flag) or `PI_TRACING=1` — autostart recording.
- `AGENTPROF_AUTO_TRACE=1` — cross-harness autostart: every session records from
  start to exit in every supported harness that inherits the environment.
  `AGENTPROF_AUTO_TRACE=0` suppresses autostart for one launch, winning over
  `PI_TRACING` in both directions. Automatic files are named
  `pi-<full-session-id>-<timestamp>-<unique>.pftrace`.
- `AGENTPROF_TRACING_DIR=<folder>` — cross-harness default output folder for
  recordings without an explicit path (automatic and manual), instead of the
  default directory below. Relative paths resolve from Pi's working directory.
  Normal Pi exit finalizes it and prints the trace path to stderr; no manual
  stop is required.
- `PI_TRACING_STARTUP=off|recording`, `PI_TRACING_CATEGORIES=agent,llm,-tools`,
  `PI_TRACING_MAX_FILE_MB`, `PI_TRACING_CAPTURE_CONTENTS=0` (omit tool arguments, output and replies),
  `AGENTPROF_CAPTURE_CONTENTS=0` (omit prompt text and tool values across harnesses).
- `AGENTPROF_TOOL_OUTPUT_CHARS=4096` — keep the start of each tool result
  (off by default; see below).
- `AGENTPROF_RESPONSE_TEXT_CHARS=4096` — keep the start of each model reply
  (off by default; see below).
- `PI_TRACING_CHILD_TOOLS=subagent,my_launch_tool` — override the
  child-agent spawner allowlist (default `subagent`).
- `PI_SUBAGENT_EXTENSIONS=<paths>` — extra `--extension` flags for
  spawned workers (honored by the braid and subagent launchers); pair with
  `PI_TRACING=1` so workers join the recording.

Config files (schema-validated, never crash startup on malformed input):

1. `<agentDir>/pi-tracing.json` (global, via `getAgentDir()`)
2. `<cwd>/<CONFIG_DIR_NAME>/pi-tracing.json` (project override, only when trusted)
3. env beats files; CLI flags beat env; live `/tracing categories` changes the
   current process, except the shared content opt-out always blocks values.
   `system: true` is rejected as unsupported.

## Codemode

Pi's codemode needs no extra tracing flag. For example:

```bash
pi --tracing --tools read,bash,edit,write,codemode
```

The recorder captures scripts and nested tool calls on **Tools**, with flow
arrows from the script to each call and `parent_call_id` on children. The
**Tools → Scripted tool use** table expands to show those calls. Script wall
time is separate from tool totals and concurrency. Pi records
`session_labels: ["codemode"]` when the tool is enabled and omits the annotation when the list is
empty. The UI displays the recorded labels without deriving a tool-mode name.
The default supports 64 simultaneous calls, including
scripts; exhausted lanes increment **Lane overflows** and produce a UI warning.

Pi 1.0.0's `models.classify` and `models.generateImages` bypass tool hooks.
Their streamed lifecycle snapshots provide separate `model-call` spans linked
to the script. These intervals can include queue time, so they do not contribute
to model-response speed or busy metrics. A call first seen completed — common
for fast classifier calls such as a single GPT-6 Luna `classify()` — is recorded
as a zero-length span with `start_not_recorded`; its duration is unknown, but
its answers, usage, and cost are recorded. With content capture on, classifier
spans also record question definitions and per-question answers (choice/score
with probabilities and confidence); with it off, only model identity, counts,
usage, and cost remain. Tool-reported model usage contributes
once to session token counters, without assigning aggregate usage to individual
model calls. Older Pi versions without these snapshots cannot expose those spans.
Script source is included with tool arguments by default. Set
`PI_TRACING_CAPTURE_CONTENTS=0` to omit it.

See [the recorded comparison](../../examples/harness-comparison/README.md) for
Pi direct, Pi codemode and Claude Code runs on the same coding task, or the
[CI audit fixture](../../examples/pi-codemode/README.md) for a larger scripted workload.

## Output

Successful `tracing_stop`, `/tracing stop`, and normal session shutdown publish
`<agentDir>/pi-tracing/<session>-<ts>[-name].pftrace` plus its `.json`
sidecar manifest (awaited within the finalize deadline — short-lived workers
no longer lose it on exit). If the configured
finalization deadline expires or a write/publish operation fails, the recorder
retains a repaired, directly parseable `<name>.pftrace.part` instead of claiming
success. Abandoned parts are owner/PID validated before recovery or quarantine
and are never silently deleted.

Open in `ui.perfetto.dev`, or query standalone:

```bash
trace_processor trace.pftrace -Q "SELECT name FROM track ORDER BY name LIMIT 20"
# or: PERFETTO_TRACE_PROCESSOR=/path/to/trace_processor
```

## Mergeable clocks and machines

Every trace starts with a `ClockSnapshot` that relates `CLOCK_BOOTTIME` and
`CLOCK_REALTIME`, and declares `CLOCK_BOOTTIME` as the primary trace clock.
All event timestamps use `CLOCK_BOOTTIME` (never wall-clock `REALTIME`), while
`CLOCK_REALTIME` is emitted only in `ClockSnapshot` for cross-machine alignment.
The mapping is refreshed every 60 seconds. On Linux without suspend, boot time
tracks nanosecond `process.hrtime.bigint()`; after suspend it reads fractional
boot time from `/proc/uptime`. Separately recorded traces can be opened together
with Agent Profiler's **Open trace file** in the top bar or packaged as a
multi-trace TAR. Cross-machine alignment uses the `REALTIME` snapshots and
depends on the hosts' clock synchronization.

Each recording has a unique capture ID and parent track, plus the full Pi session
ID in metadata. Captures stay separate in the overview table even when they
share a process or session. `/tracing start <name>` records an optional capture
label, useful for comparing variants such as `code-mode` and `classic`. Model,
effort, harness, token totals, and context usage are shown per session.

Every packet also carries one boot-scoped Perfetto `machine_id`, derived with
the same 64-bit FNV-1a scheme as Perfetto/Kineto: Linux hashes
`/proc/sys/kernel/random/boot_id`; macOS hashes `kern.bootsessionuuid`. All Pi
processes from one boot receive the same ID, while traces from different
machines remain distinct. Neither the raw boot identifier nor hostname enters
the `.pftrace`; only the derived integer ID does. If boot identity is
unavailable, field 98 is omitted and Perfetto's
host-default machine ID zero is used; `/tracing status` makes that fallback
visible.

## Tracks, flows, and child agents

Context composition is sampled from the observed outgoing transcript and after
compaction. Category counters and bounded item changes identify prompts and
tool results that grow context, using character-based estimates without copying
their content. See the shared [context measurements](../../docs/context-data.md)
for coverage and how to explore the Overview card and Context tab.

The repository includes a [recorded subagent workflow](../../examples/pi-opus-5/README.md)
and an example launcher that forwards `PI_SUBAGENT_EXTENSIONS`, enables tracing
in children, and sets `PI_TRACING_PARENT_SESSION_ID` and `PI_SUBAGENT_TYPE`. Each
launch returns the child session UUID for the parent recorder to capture.

- Pi's main OS thread carries the `profile (N)` capture span, prompt, attempt,
  turn, and input events. `Requests` and `Responses` retain their own
  tracks for request and assistant-message intervals. Metadata belongs to
  these spans rather than duplicate summary instants.
  The main thread uses Pi's real OS thread ID on Linux;
  `Session` remains the fallback when an OS thread ID is unavailable.
- `Compaction` — spans from Pi's before/complete/failure hooks, including the
  trigger and outcome. The profile span stores the highest observed context
  estimate; an unknown post-compaction context ends the previous gauge plateau.
- `Tools` — one visual track per capture. Concurrent calls still get separate
  track UUIDs internally; identical names and Perfetto's sibling merge behavior
  combine them into a compact row with overlapping calls laid out separately.
- `Workflow` — delegation metadata on the existing tool execution span for
  `subagent` and explicitly configured `childTools`: `delegation = true`,
  bounded launch identifiers, and the returned `child_session`. There is one
  interval on `Tools`, measuring the launch call. The child records its own
  lifetime. With the `tools` category disabled, `workflow` still records these
  calls on tool lanes. External orchestration events not dispatched through
  Pi tool hooks are not inferred or synthesized.
- **Flows:** every tool call emits one Perfetto flow from the `tool-preflight`
  instant on the agent track to the execution BEGIN on the tool lane, drawn
  as an arrow in the UI (`flow` table in SQL). Flows ride on existing packets
  (~10 bytes each) and need no category of their own. Child launches also emit
  a deterministic flow ID derived from the child session UUID on the tool BEGIN
  and the child's first `prompt-input`. The BEGIN is written when the result
  supplies that UUID, using the saved start timestamp. Later inputs and repeated
  results for the same child do not reuse the link. See
  [prompt flows](../../docs/prompt-flows.md) for the encoding and import limits.
- **Parent/child correlation:** spawned Pi child agents inherit the parent
  environment, so `PI_TRACING=1` traces them too.
  You rarely set this by hand: while this session is recording, pi-tracing
  mirrors `PI_TRACING=1` and its own `--extension` path into the environment
  children inherit. Launchers must preserve that environment and load the
  extension (for example, from `PI_SUBAGENT_EXTENSIONS`) for child capture.
  Explicit user settings are never overridden and are restored on stop.
  `PI_TRACING=0` blocks inheritance even while recording.
  Each trace carries a random `session:<uuid>` process label; subagents
  additionally annotate the `profile (N)` span with the launching session ID
  (`PI_TRACING_PARENT_SESSION_ID`) and their role. Supported child-tool results
  contribute a detached child session ID (`child_session`) when present.
- **One file per recording:** the top-level session and local descendants share
  a recording directory inherited through `PI_TRACING_RECORDING_DIR`. Each
  process uses its existing bounded writer and 5 ms flush timer for a private
  spool under `.recordings/`. Stopping the owner or exiting Pi asks children
  to stop tracing, without stopping their tasks, and publishes one `.pftrace`.
  Spawns that preserve the environment join automatically, including nested
  subagents; no tool-name matching or session-file discovery is needed to collect
  their events. Independent top-level recordings remain separate.
- **Finalization:** the owner briefly waits for children to flush, then merges
  complete packets with unique sequence IDs and the owner's clock calibration.
  This preserves timestamp ordering and native cross-process flows. Busy or
  crashed children contribute their available packets, with open spans marked
  incomplete and sampled counters closed at zero. Completed spools are removed;
  incomplete or failed finalization retains them for recovery. The existing
  finalize deadline and `maxFileMB` also bound the combined recording.


## Privacy

Prompt text is recorded by default on `prompt` under `pi.prompt-data`.
Set `AGENTPROF_CAPTURE_CONTENTS=0` before launch to omit both prompt text and
argument values across harnesses. To omit only Pi prompt text, use
`/tracing categories prompt-data off` or `PI_TRACING_CATEGORIES=-prompt-data`
to keep only prompt length. This captures the user/task prompt observed by
`before_agent_start`, not the system prompt or accumulated conversation.
Text is capped at 65,536 UTF-16 code units without splitting a surrogate pair;
`truncated` marks a shortened value and length always describes
the complete prompt.

Tool-call arguments are also recorded by default, including bash command lines,
file paths, edit old/new text, and script source. They are stored on the tool's
execution span, capped at 65,536 UTF-16 code units across keys and text, 128 values,
and eight nesting levels. `args_truncated` marks omitted arguments. Set
`PI_TRACING_CAPTURE_CONTENTS=0`, `captureContents: false` in configuration, or
`/tracing categories contents off` to omit values without disabling prompt text.
When content is on, preflight can retain exact JSON byte size and bounded key
names without duplicating values on an already-started execution span. When
content is off, arguments are not serialized for those measurements; byte size
and key lists are absent rather than estimated. Tool names,
IDs, timing and usage remain. The output path, process labels/session IDs, and
workflow identifiers are metadata and remain in the trace.
Tool output is off by default. Set `AGENTPROF_TOOL_OUTPUT_CHARS` (for example
`4096`, at most 65,536) to keep that many UTF-16 code units of the result's text
parts as `output` on the tool's END annotations; `output_truncated` marks a
shortened value. The settings that omit argument values also omit tool output. `/tracing status`
reports prompt and tool-argument capture separately.

Model replies are off by default. Set `AGENTPROF_RESPONSE_TEXT_CHARS` (for
example `4096`, at most 65,536) to keep that many UTF-16 code units of each
reply as `text` on its `response` span; `text_truncated` marks a shortened
value. Only the reply's text parts are kept: reasoning is never recorded, and
tool calls are recorded as tool arguments. A response that only calls tools has
an empty `text`. The settings that omit argument values also omit replies.

Interactive user-bash events (distinct from the agent's bash tool) record only a validated
executable token plus command length; environment assignments, quoting,
substitutions, and shell punctuation are redacted.

Exceptions required for the workflow feature (documented, identifiers only):

- `session:<uuid>` process label on every trace (random join key, also in the
  filename tag) plus `role:subagent` when applicable.
- Configured workflow launch spans record bounded `task_id` / `root_id` / `namespace` /
  `expected_session_id` and the launched child's session id when the tool
  result carries one. The child's task prompt is recorded on its own operation
  when `prompt-data` is enabled; launch metadata does not duplicate task text.
- Host names never enter `.pftrace` or its final manifest. The temporary owner
  sidecar records one for safe abandoned-capture recovery on shared homes.

## Layout

```text
extensions/pi-tracing/
  index.ts        factory: wiring, commands, shortcuts, flags, widgets
  config.ts       layered config load/validate/precedence
  encoder.ts      zero-dep protobuf writer (varint/fixed64/length-delimited)
  machine.ts      boot-scoped Perfetto machine-id derivation (Linux/macOS)
  tracks.ts       descriptors, 64-bit UUIDs, free-lane tool/workflow allocator
  tracer.ts       OFF/RECORDING state machine, queue, .part finalize
  workflow.ts     child-launch description + child-role detection (pure)
  probe.ts        Bun runtime capability and clock probe
  encoder.test.ts bun test for wire vectors
```

## Validation

From the repository root:

```bash
npm ci
npm run check
PERFETTO_TRACE_PROCESSOR="$PWD/third_party/src/perfetto/tools/trace_processor" npm test
npm run check:example
pi --no-extensions -e ./packages/pi-tracing -p "/tracing probe"
```

Prepare the Perfetto checkout with `python3 tools/perfetto setup` before using
its Trace Processor launcher. Import tests skip locally when no processor is
available; CI requires one. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the
full UI validation workflow.

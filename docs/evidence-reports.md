# Evidence Reports

Evidence reports package a coding agent’s performance findings as verifiable artifacts backed directly by PerfettoSQL queries. From one authored report source, the framework produces two outputs from the exact same query results:

- **`report.md`** — For verifying agents (or pasting into an issue). Contains the same findings, numbers, and tables behind the charts (up to 20 rows per table with total counts), with every number and table citing the exact SQL query listed at the end and the recording’s SHA-256 at the top. An agent with the [AI skill](ai-skills.md) knows how to verify claims in a report against the recording.
- **`report.html`** — For humans. A single self-contained offline HTML file rendered with interactive Agent Profiler charts and tables. Rows still expand, tables still sort, hovering any computed number reveals its SQL query, and the findings are also embedded as text at the top of the file so an agent given only the HTML can still read them cleanly. When [Google Drive](google-drive.md) is connected, `report.html` can also be uploaded to Drive (`--drive-upload` or `agentprof-drive upload report.html`) and opened directly in `ui.agentprof.dev` without downloading (rendered with the UI’s own components, without executing any script from the file).

When deeper exploration is needed, you can jump straight into [ui.agentprof.dev](https://ui.agentprof.dev/).

## One UI component framework, two outputs

Agent Profiler’s UI views are designed from the ground up to work in **two places** using the exact same rendering code:

1. **Live in `ui.agentprof.dev`:** Each view receives a [`ViewHost`](../third_party/overlays/perfetto/ui/src/core/embedder/agentprof_view_host.ts) backed by the open trace and Perfetto’s WebAssembly Trace Processor.
2. **Static inside an Evidence Report:** When a coding agent writes an evidence report, the bundled report compiler (shipped inside the [AI analysis skill](ai-skills.md)) executes each view’s `load()` queries against the trace via `trace_processor`, embeds only the resulting data snapshots into `report.html` (and renders their text summaries into `report.md`), and draws the HTML views with the exact same `view()` components.

Because the live profiler and static reports share both the `dev.agentprof.*` / `org.pytorch.*` PerfettoSQL modules and the UI widget implementations ([`elements.ts`](../third_party/overlays/perfetto/ui/src/agentprof_report/elements.ts)), an agent’s report looks and behaves like the full UI.

## How agents generate verifiable reports

With the [AI analysis skill](ai-skills.md) installed, ask your coding agent to investigate a trace and write an evidence report. Under the hood, the framework enforces three guarantees:

- **Every number comes from the trace:** Agents put PerfettoSQL directly inside `<ap-value>` tags in prose rather than typing numbers by hand. Pointing at any highlighted number in `report.html` shows the exact query that produced it, and `report.md` lists every query for automated checking.
- **Fail-fast validation:** The report builder validates every tag, attribute, and SQL query against the trace. If a query errors, returns empty data, or references a missing profile or column, the builder reports every issue with its line number and refuses to emit a broken report.
- **Privacy & provenance by default:** Reports embed only the data needed by their elements—not the trace itself—and make zero network requests. Recorded prompts, replies, tool arguments, and tool outputs are stripped by default (agents can opt in with `--include-content` when appropriate). Both `report.html` and `report.md` record the trace filename and its SHA-256 digest, and nothing is sent anywhere until a reader follows a link.

> [!NOTE]
> Even with content stripped, tool names, session IDs, and whatever custom SQL queries select remain in the file. Review a report before sharing it.

See [examples/glimmer/report.html](../examples/glimmer/report.html) for an example source report answering *"Why did this small fix take 59 seconds?"* for the Pi → SGLang → NVIDIA H100 recording, or browse the live hosted [Pi code-review cost Evidence Report](/examples/pi-review-cost/report.html) generated during our [−75.3% autonomous cost optimization case study](/examples/pi-review-cost/).

## Links to Agent Profiler

In `report.html`, events in charts and tables link to Agent Profiler, and `<ap-link>` puts a link in a sentence. A click opens `ui.agentprof.dev` in a tab and shows the event or the saved view there. All links of a report use the same tab.

The report doesn't contain the recording. Agent Profiler uses the one that is open, or one that the browser still has from before. Otherwise it asks the reader for the file, by name, and checks that it's the right one. The file isn't uploaded.

- **Agents save the views themselves.** `agentprof-ui.mjs` in the skill opens the recording in an installed Chrome, Chromium or Edge without a window, and calls the tools that Agent Profiler offers through [WebMCP](https://github.com/webmachinelearning/webmcp). You can also save a view in the UI and give it to the agent.
- The report builder checks every saved view: it must be from this recording, and its selected event must exist.
- Notes, custom tabs and the scroll position of the overview are left out of saved views, because readers can't see that text in the report. `--include-content` keeps them.
- `--ui` sets the address of an Agent Profiler that you host yourself.
- With `--drive-link`, Agent Profiler opens the recording from [Google Drive](google-drive.md), so readers don't need the file. The recording is the only file that is uploaded: the views stay in the report. Only you can open it until you share it.

## Shared UI elements available to agents

Agents compose reports from standard HTML prose plus the `<ap-…>` elements provided by the framework.

### Custom SQL elements

Write PerfettoSQL between the tags to compute inline values, tables, or comparisons:

| Element | What it renders |
| --- | --- |
| `<ap-value>` | One number from the trace inline inside a sentence (hover reveals its SQL query) |
| `<ap-link>` | Link that opens the recording in Agent Profiler, optionally at a [saved UI state](investigating-agents.md#save-the-state-of-the-ui): `<ap-link state="view.json" label="See the slowest response"></ap-link>` |
| `<ap-table>` | Query rows with client-side sorting and column filters |
| `<ap-bars>` | One horizontal bar per query row |
| `<ap-metrics>` | Headline metric cards from a single-row or label/value query |
| `<ap-compare>` | Two to four values per row rendered as bars on one shared scale |

### Agent profile views

Use `profile="2"` to select another agent profile and `baseline="1"` to show side-by-side deltas against a baseline (except inference):

| Element | What it renders |
| --- | --- |
| `<ap-summary>` | Speed, duration, and session rollup of an agent profile |
| `<ap-activity>` | Measured time split across model responses, tools, scripts, and overlap |
| `<ap-cost>` | Recorded USD spend breakdown across input, cache write, cache read, output, and helpers |
| `<ap-turns>` | Expandable turns with model responses and tool calls on a relative timeline |
| `<ap-models>` | Latency and token usage by model |
| `<ap-tools>` | Calls, duration, and errors by tool |
| `<ap-tool-calls>` | Slowest and unfinished tool calls |
| `<ap-scripts>` | Codemode scripts and their nested tool calls |
| `<ap-parallelism>` | Concurrent tool execution histogram |
| `<ap-context>` | Context size over time and category composition |
| `<ap-sessions>` | Session and subagent hierarchy |
| `<ap-health>` | Capture gaps, dropped events, and recording errors |
| `<ap-inference>` | Summed GPU work of linked inference steps by stage |
| `<ap-inference-steps>` | Linked prefill and decode steps with stages and kernels |
| `<ap-system>` | Host and agent CPU, scheduling delay, memory, and I/O |
| `<ap-processes>` | Descendant OS processes spawned by the agent |
| `<ap-threads>` | OS threads with the most CPU time |

### PyTorch & GPU inference views

Use `span="2"` to select another PyTorch profiling window and `baseline="1"` to compare against a baseline:

| Element | What it renders |
| --- | --- |
| `<ap-profile>` | PyTorch profiling window overview with function timeline |
| `<ap-accelerators>` | Per-accelerator utilization, CUDA/HIP graphs, and kernels |
| `<ap-kernels>` | GPU kernels ranked by total duration |
| `<ap-functions>` | Annotated CPU functions by time |
| `<ap-operators>` | PyTorch operators by time |
| `<ap-tensors>` | Operator input tensor shapes and dtypes |
| `<ap-memory>` | Tensor allocator peaks and memory events |
| `<ap-steps>` | Training or inference step durations |
| `<ap-ranks>` | Distributed ranks side by side |
| `<ap-workload>` | Benchmark throughput and latency metrics |

Optional attributes include additional drill-down detail when needed: `steps` on `<ap-turns>` embeds linked inference steps and kernels, and `calls` on `<ap-kernels>`, `<ap-functions>`, and `<ap-operators>` includes individual call instances.

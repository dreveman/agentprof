# Evidence reports

An evidence report explains a finding with text, numbers, and the charts and tables
of the Agent Profiler. It's one HTML file that opens in any browser, offline and
without the trace. Rows still expand, and tables still sort. The same page also makes
a short text report for other agents.

Reports are meant to be written by a coding agent: with the
[AI skill](../README.md#ai-analysis-skills), ask for an evidence report
of a recording. You can also write one yourself. An agent with the skill also knows
how to read a report that it's given: which claims to check against the recording,
and how.

## Make a report

1. Build the tool. The AI skill already contains it as `bin/agentprof-report.mjs`.

   ```bash
   python3 tools/perfetto build-report
   ```

2. Write the page as normal HTML, with `<ap-…>` elements where the evidence
   belongs. [examples/glimmer/report.html](../examples/glimmer/report.html) is a
   complete example.

3. Make the report. This needs Node.js 16.20.2 or newer and a trace processor.

   ```bash
   export PERFETTO_TRACE_PROCESSOR="$PWD/third_party/src/perfetto/tools/trace_processor"
   node artifacts/report/agentprof-report.mjs --stdlib stdlib \
     --trace examples/glimmer/glimmer-all-traces.tar \
     --out report.html --out report.md examples/glimmer/report.html
   ```

The tool prints what every element shows as text: each number as readers will see
it, and up to 20 rows of each table, with SQL column names and event IDs. If the
page has a mistake, or the trace has no data for an element, it lists every
problem with its line and writes nothing.

## Two readers, one page

`--out` chooses the format by the file name, and can be given twice:

- **`report.html`** is for people. The findings are also in it as text, invisible in
  the browser, at the top of the file. An agent that gets only this file can read
  them without its styles, scripts and data.
- **`report.md`** is for other agents, or to paste into an issue. It has the same
  sentences and the same numbers, with the tables behind the charts. Each number and
  table names its query, listed at the end, so an agent with the recording can check
  a claim or continue from it. The first lines name the recording and its SHA-256.

Both come from the same page and the same query results. Tables in `report.md` stop at
20 rows and say how many there are.

## Elements

`--elements` lists the attributes of each element. With `--trace`, `--profiles` lists
the agent and PyTorch profiles that `profile` and `span` can select.

### Your own queries

Write PerfettoSQL between the tags. `<ap-value>` puts a number in a sentence, so
that no measured number has to be typed. Readers see its query when they point at it.

| Element | Shows |
| --- | --- |
| `<ap-value>` | One number from the trace, inside a sentence |
| `<ap-table>` | Rows of a query, with sorting and filters |
| `<ap-bars>` | One bar per row of a query |
| `<ap-metrics>` | Large numbers from a query with one row, or label and value columns |
| `<ap-compare>` | Two to four values per row as bars on one shared scale |

### Agent profiles

`profile="2"` selects another agent profile. `baseline="1"` adds one to compare
with, except for turns and inference.

| Element | Shows |
| --- | --- |
| `<ap-summary>` | Speed, duration and the session of an agent profile |
| `<ap-activity>` | Time in model responses, tools and both |
| `<ap-turns>` | Turns with their model responses and tool calls on a timeline |
| `<ap-models>` | Latency and tokens by model |
| `<ap-tools>` | Calls, time and errors by tool |
| `<ap-tool-calls>` | Slowest and unfinished tool calls |
| `<ap-scripts>` | Scripts and the calls they make |
| `<ap-parallelism>` | How many tools ran at once |
| `<ap-context>` | Context size over time and what filled it |
| `<ap-sessions>` | Sessions and subagents |
| `<ap-health>` | Gaps and errors in the recording |
| `<ap-inference>` | GPU work of linked inference steps by stage |
| `<ap-inference-steps>` | Linked inference steps with their stages and kernels |
| `<ap-system>` | CPU, memory and I/O of the host and the agent |
| `<ap-processes>` | Processes the agent started |
| `<ap-threads>` | Threads with the most CPU time |

### PyTorch profiles

`span="2"` selects another PyTorch profile, and `baseline="1"` one to compare with.

| Element | Shows |
| --- | --- |
| `<ap-profile>` | What a PyTorch profile recorded, with its function timeline |
| `<ap-accelerators>` | Each accelerator with its utilization, graphs and kernels |
| `<ap-kernels>` | GPU kernels by total time |
| `<ap-functions>` | Annotated functions by time |
| `<ap-operators>` | PyTorch operators by time |
| `<ap-tensors>` | Operator inputs by shape and type |
| `<ap-memory>` | Tensor memory peaks and changes |
| `<ap-steps>` | Training or inference step times |
| `<ap-ranks>` | Ranks of a distributed run side by side |
| `<ap-workload>` | Throughput and latency of a benchmark |

Two elements include more when asked, which makes the file larger: `steps` on
`<ap-turns>` adds inference steps with their kernels, and `calls` on kernels,
functions and operators adds single calls.

## What a report contains

A report contains only the data of its elements, not the trace. The footer names
the trace file and its SHA-256. This holds for both formats.

Recorded prompts, replies, tool arguments, tool outputs and command lines are left
out. `--include-content` keeps them. Either way, names, session IDs, and whatever
your own queries select are in the file. Review a report before you share it.

A report makes no network requests. It has no timeline, so links to an event copy
its ID instead, for use in the Agent Profiler or in a query.

## How it works

The UI and reports draw with the same code. A view gets its data and a small
[`ViewHost`](../third_party/overlays/perfetto/ui/src/core/embedder/agentprof_view_host.ts)
instead of the open trace. In the UI, the host is backed by the trace; in a
report, by the data saved in the file. The elements are listed in
[`elements.ts`](../third_party/overlays/perfetto/ui/src/agentprof_report/elements.ts):
each one has a `load()` that runs while the report is made, a `view()` that runs in
the browser, and a `text()` with the same evidence for agents. To offer a new view in reports, add it there.

# Pi → Muse Glimmer 1.5 → SGLang and GPU telemetry

Choose **Open end-to-end inference example** on the front page, or open
[glimmer-all-traces.tar](glimmer-all-traces.tar) in Agent Profiler.

Pi fixes three bugs in a small [LRU cache](input/lru.py) until its
[tests](input/test_lru.py) pass, then explains them. The [prompt](prompt.txt), tool
arguments, tool output and the model's replies are recorded, so each step of the
task can be read next to the inference work that produced it. The task files here
add a license header to the ones Pi worked on.

1. On **Summary**, find **SGLang inference**. The Pi capture has one turn with
   six responses. SGLang was profiled for the first three steps of the second
   one: a prefill step (`EXTEND`) and two decode steps, matched by request ID.
2. Choose **Explore in Turns** and expand the turn to see the prompt, tool calls
   and replies. Expand the **Model response** marked **SGLang · 3 steps** for its
   server steps. Open **Prefill (EXTEND) #5497** and expand a stage and operation
   to see the recorded GPU kernels. Compare with **DECODE #5498**, or choose
   **Explore inference for this response** to see them in **Inference → Steps**.
3. In **Inference → Overview**, compare the distribution of summed GPU work in
   prefill and decode in the recorded steps. These durations add up individual
   kernel times; they are not end-to-end response latency.
4. In **Timeline**, inspect power, temperature, and utilization tracks for the
   NVIDIA H100 that served the model alongside the agent and inference activity.
   The GPU measured its utilization every 5 ms, so single steps are visible in it.
   The same kernels appear on the GPU's hardware **Channels** and on the
   process's **CUDA → Device #0** streams.

[report.html](report.html) is the page of an evidence report about this recording: why
the turn took 59 seconds. See [Evidence reports](../../docs/evidence-reports.md) for how
to make it.

The server ran with CUDA graphs, as SGLang does by default. SGLang replays a whole
graph with one launch, and its recording says which stage each kernel in the graph
belongs to. All three recorded steps use graphs. Saving the profile then delayed the
response by about 50 ms.

The TAR contains three recordings: `pi-agent.pftrace`, `sglang-kineto.pftrace`,
and `gpu-probes.pftrace`. The SGLang and GPU recordings store their packets with
Zstandard compression, which Perfetto decompresses on import, so the archive is
210 KiB instead of 1.6 MiB uncompressed. Each member keeps its original packets and clock
metadata. The [manifest](recording.json) records the SHA-256 of each member.

Pi recorded with `AGENTPROF_TOOL_OUTPUT_CHARS=4096` and
`AGENTPROF_RESPONSE_TEXT_CHARS=4096`. The model's reasoning is not recorded.
The model ran on our own GPU, so the recorded cost uses made-up example prices per
million tokens: $0.15 for input, $0.03 for cached input and $0.60 for output.
Host details were replaced in the published files.

## Saved UI states

[states/](states) has UI states that a link can open, for example
`https://ui.agentprof.dev/#!/?agentprof_example=glimmer&example_state=slowest-kernel`:

- `slowest-kernel`: the longest GPU kernel, selected in the timeline
- `slowest-response`: the model response that took longest
- `response-steps`: the recorded server steps behind the second response

`npm run trace:states` records them with a built UI, and `npm run trace:example`
bundles them. To make one by hand, run **Agent Profiler: Save UI state** from the
command palette.

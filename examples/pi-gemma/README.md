# Pi → Gemma → SGLang

Choose **More options → Open end-to-end inference example**, or open
[pi-gemma-combined.tar](pi-gemma-combined.tar) directly in Agent Profiler.

1. In **Turns**, expand the recorded turn. Pi makes two model calls with a
   tool call in between. Only the second response has matching server data.
2. Expand **Inference** below that response. The request reports 843 prompt
   tokens and 22 completion tokens. The profiler captured only four decode
   steps (44–47), not the entire request.
3. Expand **798 linked kernels** under a step. Compare **Launch** on the host
   with **Kernel** on the GPU. GPU execution can outlast its host step.
4. Select **Accelerator** in the same agent profile to inspect its linked
   inference window. Its 3,240 kernel instances include 48 not attributed to
   the four steps. Select **Turns** to return to individual requests.

### What the stage metadata proves

For [step-level SQL](../../ai/skills/dev.agentprof/workflows/agentprof/investigate_agent_run.md#inspect-one-sglang-step),
select forward 44. Its 798 linked GPU kernels include 785 from a single graph
launch. The four launches reuse the same graph (152) and node IDs, so a node
ID alone does not identify an execution. The CPU step intervals span about
41 ms, but GPU work continues after CPU submission.

The [SGLang exporter](https://github.com/dreveman/sglang/blob/bc046e9e5b8e5e6ee12b113ef7601cdaf23a1fb5/python/sglang/srt/observability/stage_op_profiler.py#L341-L374)
assigns `idx` by driver enumeration and `gpu_idx` after filtering node types.
It does not emit a correspondence to the profiler's `graph node id`. The low
32 bits here range from 1 to 785, but matching them to `idx` would pair a map
`memcpy` with a Kineto kernel. The map labels 288 attention, 96 dense FFN, 3 LM
head and 397 unlabeled kernel nodes. Report those counts once, not as stage
timings. The four sampling scopes are outside their respective forward spans.

This is a real Pi session using a local Gemma 4 12B AWQ model served by SGLang.
The archive contains the original Pi and Kineto packet streams, losslessly
compressed using Perfetto compressed packets and repacked without TAR owner
metadata. The manifest identifies the original archive before repacking.

# Pi → Gemma → SGLang in eager mode

Choose **More options → Open end-to-end inference example**, or open
[pi-gemma-eager-prefill.tar](pi-gemma-eager-prefill.tar) in Agent Profiler.

1. Expand the recorded turn. Pi makes two model calls with a tool call in
   between. Only the first response has matching server data.
2. Select **Inference** below the first response. SGLang reports 743 prompt
   tokens and three completion tokens. The capture contains a prefill step
   (forward 9, recorded as `EXTEND`) and three decode steps (10–12).
3. In **Prefill (EXTEND) #9**, expand **Stage breakdown → Attention →
   radix_attention → Layer 0**. Six launches across four kernel types are
   linked to that layer. Expand a kernel to inspect individual launches.
4. Compare **DECODE #10** with prefill. The same attention operation has
   five launches in layer 0 during decode. Compare summed GPU work separately
   from CPU annotation time; neither is end-to-end request latency.
5. Expand **Unattributed → No enclosing stage or operation** to see kernels
   launched outside recorded SGLang scopes.
   This includes substantial Marlin work. Do not treat labeled rows as the
   full cost of attention or feed-forward computation. **Accelerator** shows
   the entire linked profiling window, including work outside these steps.

The [step-level SQL](../../ai/skills/dev.agentprof/workflows/agentprof/investigate_agent_run.md#inspect-one-sglang-step)
uses the original stage values. This example has no CUDA graph replays.

This is a real Pi session using a local Gemma 4 12B AWQ model served by SGLang.
The archive contains the original Pi and Kineto packet streams, losslessly
compressed using Perfetto compressed packets and repacked without TAR owner
metadata. The manifest identifies the original archive before repacking.

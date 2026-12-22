# Pi → Gemma → SGLang in eager mode

Choose **More options → Open end-to-end inference example**, or open
[pi-gemma-eager-prefill.tar](pi-gemma-eager-prefill.tar) in Agent Profiler.

1. On **Summary**, find **SGLang inference** in the first card. Select the
   NVIDIA device name to inspect the accelerator, **Explore inference** for
   the prefill/decode comparison, or **Explore in Turns** to follow a request. Expand the turn. Pi makes two model calls with a tool
   call in between. Only the first response has matching server data.
2. Expand the **Model response** marked **SGLang · 4 steps**. The server reports 744 prompt
   tokens and three completion tokens. The capture contains one prefill step
   (forward 9, recorded as `EXTEND`) and three decode steps (10–12).
3. Expand **Prefill (EXTEND) #9 → Dense FFN →
   gate_up_proj → Layer 0**. The two Marlin launches took 2.733 ms and
   199.4 µs. Compare with **DECODE #10**, where this layer has one launch.
4. Open **Inference → Accelerator** in the same profile, expand the top device kernel,
   and inspect launch **#3**. This is the longer layer 0 launch, shown in
   the context of all 192 launches of that kernel in the profiling window.
5. Expand **Unattributed → No enclosing stage or operation** in the step
   breakdown to see the remaining gaps. Across the four steps, 3,329 of
   3,437 linked kernels have stage labels, covering 99.96% of their summed
   GPU work. This percentage is not the share of end-to-end request latency.

The [step-level SQL](../../ai/skills/dev.agentprof/workflows/agentprof/investigate_agent_run.md#inspect-one-sglang-step)
uses the original stage values. This example has no CUDA graph replays.

This is a real Pi session using a local Gemma 4 12B AWQ model served by SGLang.
The archive contains the original Pi and Kineto packet streams, losslessly
compressed using Perfetto compressed packets and repacked without TAR owner
metadata. The manifest identifies the original archive before repacking.

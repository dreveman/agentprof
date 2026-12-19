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

This is a real Pi session using a local Gemma 4 12B AWQ model served by SGLang.
The archive contains the original Pi and Kineto packet streams, losslessly
compressed using Perfetto compressed packets and repacked without TAR owner
metadata. The manifest identifies the original archive before repacking.

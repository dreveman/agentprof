# Pi → Muse Glimmer 1.5 → SGLang and GPU telemetry

Choose **More options → Open end-to-end inference example**, or open
[glimmer-all-traces.tar](glimmer-all-traces.tar) in Agent Profiler.

1. On **Summary**, find **SGLang inference**. The Pi capture has one turn with
   seven responses matched by request ID to 21 server steps: seven prefill
   steps (`EXTEND`) and 14 decode steps. Only the first three steps of each
   response were recorded.
2. Choose **Explore in Turns**, expand the turn, then expand the first
   **Model response** marked **SGLang · 3 steps**. Open **Prefill (EXTEND) #1357**
   and expand a stage and operation to see the recorded GPU kernels.
   Compare with **DECODE #1358**, or choose **Explore inference for this response**
   to filter **Inference → Steps** to just that request.
3. In **Inference → Overview**, compare the distribution of summed GPU work in
   prefill and decode across the whole profile. These durations add up individual
   kernel times; they are not end-to-end response latency.
4. In **Timeline**, inspect power, temperature, and utilization tracks for the
   NVIDIA H100 that served the model alongside the agent and inference activity.
   The same kernels appear on the GPU's hardware **Channels** and on the
   process's **CUDA → Device #0** streams.

The TAR contains three recordings: `pi-agent.pftrace`, `sglang-kineto.pftrace`,
and `gpu-probes.pftrace`. The SGLang recording stores its packets with Zstandard
compression, which Perfetto decompresses on import, so the archive is 3.3 MiB
instead of 22 MiB uncompressed. Each member keeps its original packets and clock
metadata. The [manifest](recording.json) records the SHA-256 of each member.

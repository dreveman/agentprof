# Pi → Muse Glimmer 1.5 → SGLang and GPU telemetry

Choose **More options → Open end-to-end inference example**, or open
[glimmer-all-traces.tar](glimmer-all-traces.tar) in Agent Profiler.

1. On **Summary**, find **SGLang inference**. The Pi capture has one turn with
   seven responses matched by request ID to 35 server steps: seven prefill
   steps (`EXTEND`) and 28 decode steps.
2. Choose **Explore in Turns**, expand the turn, then expand the first
   **Model response** marked **SGLang · 5 steps**. Open **Prefill (EXTEND) #2142**
   and expand a stage, operation, and layer to see the recorded GPU kernels.
   Compare with **DECODE #2143**, or choose **Explore inference for this response**
   to filter **Inference → Steps** to just that request.
3. In **Inference → Overview**, compare the distribution of summed GPU work in
   prefill and decode across the whole profile. These durations add up individual
   kernel times; they are not end-to-end response latency.
4. In **Timeline**, inspect NVIDIA H100 power, temperature, and utilization tracks
   from the same workload alongside the agent and inference activity.

The TAR contains three gzip-compressed recordings: `pi-agent.pftrace.gz`,
`sglang-kineto.pftrace.gz`, and `gpu-probes.pftrace.gz`. Perfetto decompresses
and imports each member separately, preserving the original packets and clock
metadata. The archive is 5.5 MiB instead of 37 MiB uncompressed. The
[manifest](recording.json) records the SHA-256 of each uncompressed member.

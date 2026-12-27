# SGLang inference on an NVIDIA GeForce RTX 4070

Choose **More options → Open inference serving example** or open
[TP-0.pftrace](TP-0.pftrace) directly in [Agent Profiler](https://ui.agentprof.dev/).

1. In **Summary**, expand **Profile timeline** to see the scheduler, SGLang
   steps, and CUDA graph replays alongside kernel activity.
2. Compare the four calls to `scheduler.run_batch` with
   `scheduler.process_batch_result`. The annotated functions and GPU kernels
   overlap for 69.70 ms of the 74.97 ms profile. Their durations are not additive.
3. Open **Accelerator** to inspect the 3,240 kernel launches. The GPU was busy
   for 94.6% of the window. This measures time with activity, not how much of
   the GPU's compute capacity was used.

This single-rank recording covers a profiling window, not an entire request.
It was captured independently of the agent examples. The repository copy wraps
the original trace in Perfetto's lossless `compressed_packets` format. The
[manifest](recording.json) gives the SHA-256 of the original packet stream.

Open one replay of the CUDA graph, zoomed in on its critical path:
`https://ui.agentprof.dev/#!/?agentprof_example=sglang&example_state=cuda-graph`

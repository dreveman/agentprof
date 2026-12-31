---
name: agentprof
---

# Agent Profiler

Recordings of coding agents, and of the model servers behind them, are Perfetto
traces. They are analysed with `trace_processor`, a SQL engine over the trace.

## Environment setup

{{environment_setup}}

## Pick the workflow

1. **Coding agents** (Pi, Claude Code, Codex or Muse)
   - No recording yet, or install the recording plugins: [Capture a run]($SKILL_ROOT/workflows/agentprof/capture_an_agent_run.md)
   - Slow run or unfamiliar recording: [Investigate a run]($SKILL_ROOT/workflows/agentprof/investigate_agent_run.md)
   - Response latency and token throughput: [Model performance]($SKILL_ROOT/workflows/agentprof/analyze_model_performance.md)
   - USD spend breakdown and iterative prompt/harness cost optimization: [Cost analysis and optimization]($SKILL_ROOT/workflows/agentprof/analyze_cost.md)
   - Inference steps and GPU work of the model server (SGLang) behind an agent: [Agent inference]($SKILL_ROOT/workflows/agentprof/analyze_agent_inference.md)
   - Slow tools, scripts or child agents: [Tools and delegation]($SKILL_ROOT/workflows/agentprof/analyze_tools_and_delegation.md)
   - Context growth or compaction: [Context pressure]($SKILL_ROOT/workflows/agentprof/analyze_context_pressure.md)
   - Before/after or harness/model comparisons: [Compare runs]($SKILL_ROOT/workflows/agentprof/compare_agent_runs.md)
   - CPU and memory of the agent, its programs and the machine: [Runtime resources]($SKILL_ROOT/workflows/agentprof/correlate_runtime_resources.md)
   - Findings to share as a file or hand to another agent, for agent or PyTorch recordings: [Create an evidence report]($SKILL_ROOT/workflows/agentprof/create_evidence_report.md)
   - You were given an evidence report (`report.md` or `report.html`): [Act on a report]($SKILL_ROOT/workflows/agentprof/act_on_evidence_report.md)
   - Share recordings with Google Drive, or fix that setup: [Set up Google Drive]($SKILL_ROOT/workflows/agentprof/set_up_google_drive.md)

2. **PyTorch Profiler** (`kineto` and `PyTorch Workload` recordings)
   - Unfamiliar PyTorch trace, span inventory, steps and workload metrics: [Investigate a span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md)
   - Device utilization, GPU kernels, launch stats and CUDA/HIP graph replays: [Accelerators and kernels]($SKILL_ROOT/workflows/pytorch/analyze_accelerators_and_kernels.md)
   - Annotated regions, CPU operators, attributed GPU kernels and waterfalls: [Operators and functions]($SKILL_ROOT/workflows/pytorch/analyze_operators_and_functions.md)
   - Multi-rank load imbalance, collectives vs. compute and stragglers: [Ranks and stragglers]($SKILL_ROOT/workflows/pytorch/analyze_ranks_and_stragglers.md)
   - Tensor allocator peaks/events and operator input shapes/dtypes/strides: [Memory and tensors]($SKILL_ROOT/workflows/pytorch/analyze_memory_and_tensors.md)
   - Baseline vs. candidate span, rank or kernel comparison: [Compare spans]($SKILL_ROOT/workflows/pytorch/compare_pytorch_spans.md)

3. **Everything else**: read
   [querying.md]($SKILL_ROOT/infra-references/querying.md) and write PerfettoSQL.

Workflows carry their own queries. Read `querying.md` only when none of them fits.

## Reporting

Answer with numbers from the trace and the query that produced them, and keep
theories clearly separate from measured facts.

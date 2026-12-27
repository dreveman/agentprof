---
provides: [query, multi_trace, python, record, write_file]
description: >-
  Find out why a coding agent was slow, expensive or stuck, from a recording of
  its run: response times, tools, scripts, subagents, context growth, the CPU
  and memory it used, and what changed between two runs. Also follows a
  response into the model server (SGLang, PyTorch): inference steps, prefill
  and decode, GPU kernels, operators, tensors and ranks. Use for .pftrace files
  and TARs recorded with Agent Profiler or PyTorch Profiler, to record a run of
  Pi, Claude Code, Codex or Muse Code, and to set up Google Drive for sharing
  recordings.
---
Do this once per session. Set `$SKILL_ROOT` to the absolute path of the
directory containing this `SKILL.md`. Every path below is relative to it. Then
check that the bundled `trace_processor` runs:

```sh
export SKILL_ROOT="/absolute/path/to/skills/agentprof"   # dir holding SKILL.md
chmod +x "$SKILL_ROOT/bin/trace_processor"
export PATH="$SKILL_ROOT/bin:$PATH"
trace_processor --version
```

The first call downloads the native binary for this platform and caches it, and
later calls are instant. Do not download `trace_processor` separately.

### `query`: run SQL on a loaded trace

Loading is the slow part (seconds to minutes for large traces), so load the
trace once, into a background session:

```sh
trace_processor server unix --daemonize --name "agentprof-$(date +%s)-$$" \
  --add-sql-package "$SKILL_ROOT/workflows/agentprof/stdlib/dev/agentprof@dev.agentprof" \
  --add-sql-package "$SKILL_ROOT/workflows/pytorch/stdlib/org/pytorch@org.pytorch" \
  TRACE_FILE
```

It prints the name of the session, such as `session=agentprof-1735689600-4711`. Use
that name in every query:

```sh
trace_processor query --remote agentprof-1735689600-4711 "SELECT ts, dur, name FROM slice WHERE dur > 5e8 LIMIT 5"
trace_processor query --remote agentprof-1735689600-4711 -f queries.sql   # long SQL from a file
trace_processor server kill agentprof-1735689600-4711   # when completely done
```

- Keep the name unique, as in the command above. All agents of a user share these
  sessions: with a simple name such as `s1`, you could query the trace of another
  agent without noticing.
- `TRACE_FILE` can be a TAR or ZIP. If its files belong to one run, such as an
  agent and its model server, load it without unpacking it, so that queries can
  join them. To compare several runs, unpack it and start a session for each:
  loaded together, they don't show which file they came from.
- The two `--add-sql-package` flags add the `dev.agentprof` and `org.pytorch`
  modules that the workflows use. They go on `server unix`, not on `query`.
- Several `;`-separated statements per call are fine, and an
  `INCLUDE PERFETTO MODULE` done once stays available in later calls.
- Pass SQL that contains `$` with `-f - << 'EOF'`, so that the shell does not
  expand it.
- Idle sessions stop after 30 minutes.

### `multi_trace`: hold two or more traces loaded at once

Start one session per trace, and note which name belongs to which trace.

### `python`: run a Python script of this skill

Run it with `python3 $SKILL_ROOT/<path>`.

### `record`: record a new run

Follow the capture workflow that the router links.

### `write_file`: write a report to the user's working directory

For any investigation that took more than a handful of queries, or that
followed a workflow, also save a markdown report in the working directory
(default `perfetto_analysis_report.md`, or where the user asked), so that a
person can follow what was done. It should contain the question, the trace
files, the findings with concrete numbers, the queries behind them, and open
questions. Mention its path in your final message. A question answered by one or
two queries does not need a file.

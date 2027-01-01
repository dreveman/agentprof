-- SPDX-License-Identifier: Apache-2.0

-- Companion system-trace coverage, process-tree attribution, thread scheduling
-- states, tool-level system activity, and host resource summaries. Every view
-- degrades cleanly to empty or NULL metrics when no system trace is loaded.

INCLUDE PERFETTO MODULE dev.agentprof.captures;

INCLUDE PERFETTO MODULE dev.agentprof.sessions;

INCLUDE PERFETTO MODULE dev.agentprof.tools;

-- Processes by their parent. `process` itself has no index for that.
CREATE PERFETTO TABLE _dev_agentprof_child_processes AS
SELECT upid, parent_upid, pid, name, cmdline, machine_id, start_ts, end_ts
FROM process
WHERE
  parent_upid IS NOT NULL;

CREATE PERFETTO INDEX _dev_agentprof_child_processes_parent ON _dev_agentprof_child_processes(
  parent_upid
);

-- Capture-scoped harness and descendant process tree on the same machine,
-- bounded to processes whose recorded lifetime overlaps the capture window.
CREATE PERFETTO TABLE dev_agentprof_capture_process_tree AS
WITH RECURSIVE
  capture_upids AS (
    SELECT DISTINCT capture_id, upid
    FROM dev_agentprof_track_process
    WHERE
      upid IS NOT NULL
  ),
  -- When a companion system trace starts before a harness (or subagent) is
  -- forked, Perfetto's ProcessTracker can hold an untimestamped upid from the
  -- harness TrackDescriptor alongside a forked upid (with start_ts set) from
  -- sched_process_fork for the same (pid, machine_id). Resolve to the
  -- overlapping forked upid when present so scheduling, perf, and children join.
  resolved_capture_upids AS (
    SELECT
      r.capture_id,
      COALESCE(
        (
          SELECT p1.upid
          FROM process AS p1
          WHERE
            p0.start_ts IS NULL
            AND p1.upid != p0.upid
            AND p1.pid = p0.pid
            AND p1.machine_id IS p0.machine_id
            AND p1.start_ts IS NOT NULL
            AND (r.end_ts IS NULL OR p1.start_ts <= r.end_ts)
            AND (p1.end_ts IS NULL
            OR r.start_ts IS NULL
            OR p1.end_ts >= r.start_ts)
          ORDER BY
            p1.start_ts DESC
          LIMIT 1
        ),
        p0.upid
      ) AS upid
    FROM dev_agentprof_capture_runs AS r
    JOIN capture_upids AS cu ON cu.capture_id = r.capture_id
    JOIN process AS p0 ON p0.upid = cu.upid
  ),
  capture_roots AS (
    SELECT DISTINCT
      r.capture_id,
      h.root_capture_id,
      r.start_ts,
      r.end_ts,
      p.upid,
      p.parent_upid,
      p.pid,
      p.name AS process_name,
      p.cmdline,
      p.machine_id,
      p.start_ts AS proc_start_ts,
      p.end_ts AS proc_end_ts,
      0 AS depth
    FROM dev_agentprof_capture_runs AS r
    JOIN dev_agentprof_capture_hierarchy AS h ON h.capture_id = r.capture_id
    JOIN resolved_capture_upids AS cu ON cu.capture_id = r.capture_id
    JOIN process AS p ON p.upid = cu.upid
  ),
  tree(
    capture_id,
    root_capture_id,
    cap_start_ts,
    cap_end_ts,
    upid,
    parent_upid,
    pid,
    process_name,
    cmdline,
    machine_id,
    proc_start_ts,
    proc_end_ts,
    depth,
    path
  ) AS (
    SELECT
      capture_id,
      root_capture_id,
      start_ts,
      end_ts,
      upid,
      parent_upid,
      pid,
      process_name,
      cmdline,
      machine_id,
      proc_start_ts,
      proc_end_ts,
      0,
      ',' || CAST(upid AS TEXT) || ','
    FROM capture_roots
    UNION ALL
    SELECT
      t.capture_id,
      t.root_capture_id,
      t.cap_start_ts,
      t.cap_end_ts,
      p.upid,
      p.parent_upid,
      p.pid,
      p.name,
      p.cmdline,
      p.machine_id,
      p.start_ts,
      p.end_ts,
      t.depth + 1,
      t.path || CAST(p.upid AS TEXT) || ','
    FROM tree AS t
    CROSS JOIN _dev_agentprof_child_processes AS p ON p.parent_upid = t.upid
    WHERE
      t.depth < 16
      AND p.machine_id IS t.machine_id
      AND instr(t.path, ',' || CAST(p.upid AS TEXT) || ',') = 0
      AND COALESCE(p.name, '') NOT IN (
        'tracebox',
        'traced',
        'traced_probes',
        'traced_perf'
      )
      AND COALESCE(p.name, '') NOT GLOB '*/tracebox'
      AND (p.start_ts IS NULL
      OR t.cap_end_ts IS NULL
      OR p.start_ts <= t.cap_end_ts)
      AND (p.end_ts IS NULL
      OR t.cap_start_ts IS NULL
      OR p.end_ts >= t.cap_start_ts)
  )
SELECT
  capture_id,
  root_capture_id,
  machine_id,
  upid,
  parent_upid,
  pid,
  process_name,
  cmdline,
  MIN(depth) AS depth,
  CASE
    WHEN MIN(depth) = 0 THEN 'harness'
    WHEN MIN(depth) = 1 THEN 'child'
    ELSE 'descendant'
  END AS relation,
  proc_start_ts AS start_ts,
  proc_end_ts AS end_ts
FROM tree
GROUP BY
  capture_id,
  root_capture_id,
  machine_id,
  upid,
  parent_upid,
  pid,
  process_name,
  cmdline,
  proc_start_ts,
  proc_end_ts;

CREATE PERFETTO INDEX _dev_agentprof_capture_process_tree_upid ON dev_agentprof_capture_process_tree(
  upid
);

-- Per-capture companion system-trace coverage and machine alignment status.
-- Distinguishes uncollected kernel scheduling from zero CPU time and flags
-- external unstamped system traces that landed on a different machine row.
CREATE PERFETTO VIEW dev_agentprof_system_coverage AS
WITH
  capture_machine AS (
    SELECT tp.capture_id, MIN(p.machine_id) AS machine_id
    FROM dev_agentprof_track_process AS tp
    JOIN process AS p ON p.upid = tp.upid
    WHERE
      tp.upid IS NOT NULL
    GROUP BY
      tp.capture_id
  ),
  sched_machines AS (
    SELECT DISTINCT th.machine_id
    FROM sched AS s
    JOIN thread AS th ON th.utid = s.utid
  ),
  thread_state_machines AS (
    SELECT DISTINCT th.machine_id
    FROM thread_state AS ts
    JOIN thread AS th ON th.utid = ts.utid
  ),
  blocked_reason_machines AS (
    SELECT DISTINCT th.machine_id
    FROM thread_state AS ts
    JOIN thread AS th ON th.utid = ts.utid
    WHERE
      ts.blocked_function IS NOT NULL
  ),
  proc_stats_machines AS (
    SELECT DISTINCT machine_id
    FROM process_counter_track
    WHERE
      type = 'process_memory'
    UNION
    SELECT DISTINCT machine_id FROM process WHERE parent_upid IS NOT NULL
  ),
  sys_stats_machines AS (
    SELECT DISTINCT machine_id
    FROM counter_track
    WHERE
      type IN ('cpustat', 'meminfo', 'vmstat', 'num_forks', 'cpu_frequency')
  ),
  perf_machines AS (
    SELECT DISTINCT th.machine_id
    FROM perf_sample AS ps
    JOIN thread AS th ON th.utid = ps.utid
  ),
  any_system_machines AS (
    SELECT machine_id FROM sched_machines
    UNION
    SELECT machine_id FROM thread_state_machines
    UNION
    SELECT machine_id FROM proc_stats_machines
    UNION
    SELECT machine_id FROM sys_stats_machines
    UNION
    SELECT machine_id FROM perf_machines
  ),
  tree_counts AS (
    SELECT
      capture_id,
      COUNT(*) AS process_tree_count,
      SUM(CASE WHEN depth >= 1 THEN 1 ELSE 0 END) AS child_process_count
    FROM dev_agentprof_capture_process_tree
    GROUP BY
      capture_id
  ),
  per_capture AS (
    SELECT
      r.capture_id,
      h.root_capture_id,
      cm.machine_id,
      EXISTS (
        SELECT 1 FROM sched_machines AS m WHERE m.machine_id IS cm.machine_id
      ) AS has_sched,
      EXISTS (
        SELECT 1
        FROM thread_state_machines AS m
        WHERE
          m.machine_id IS cm.machine_id
      ) AS has_thread_state,
      EXISTS (
        SELECT 1
        FROM proc_stats_machines AS m
        WHERE
          m.machine_id IS cm.machine_id
      ) AS has_process_stats,
      EXISTS (
        SELECT 1
        FROM sys_stats_machines AS m
        WHERE
          m.machine_id IS cm.machine_id
      ) AS has_sys_stats,
      EXISTS (
        SELECT 1 FROM perf_machines AS m WHERE m.machine_id IS cm.machine_id
      ) AS has_perf_samples,
      EXISTS (
        SELECT 1
        FROM blocked_reason_machines AS m
        WHERE
          m.machine_id IS cm.machine_id
      ) AS has_blocked_reason,
      EXISTS (
        SELECT 1
        FROM any_system_machines AS m
        WHERE
          m.machine_id IS NOT cm.machine_id
      ) AS other_machine_has_system,
      COALESCE(tc.process_tree_count, 0) AS process_tree_count,
      COALESCE(tc.child_process_count, 0) AS child_process_count
    FROM dev_agentprof_capture_runs AS r
    JOIN dev_agentprof_capture_hierarchy AS h ON h.capture_id = r.capture_id
    LEFT JOIN capture_machine AS cm ON cm.capture_id = r.capture_id
    LEFT JOIN tree_counts AS tc ON tc.capture_id = r.capture_id
  )
SELECT
  capture_id,
  root_capture_id,
  machine_id,
  has_sched,
  has_thread_state,
  has_process_stats,
  has_sys_stats,
  has_perf_samples,
  has_blocked_reason,
  CASE
    WHEN has_sched
    OR has_thread_state
    OR has_process_stats
    OR has_sys_stats
    OR has_perf_samples THEN 1
    ELSE 0
  END AS has_system_data,
  CASE
    WHEN NOT (has_sched
    OR has_thread_state
    OR has_process_stats
    OR has_sys_stats
    OR has_perf_samples)
    AND other_machine_has_system THEN 1
    ELSE 0
  END AS unaligned_system_machine,
  process_tree_count,
  child_process_count
FROM per_capture;

-- Per-capture, per-thread scheduling state durations intersected with the
-- capture window for every thread in the capture's process tree.
CREATE PERFETTO VIEW dev_agentprof_system_thread_summary AS
WITH
  clipped AS (
    SELECT
      pt.capture_id,
      pt.root_capture_id,
      pt.upid,
      pt.pid,
      pt.process_name,
      pt.relation,
      th.utid,
      th.tid,
      th.name AS thread_name,
      th.is_main_thread,
      ts.state,
      ts.io_wait,
      ts.blocked_function,
      MIN(ts.ts + ts.dur, r.end_ts) - MAX(ts.ts, r.start_ts) AS overlap_ns
    FROM dev_agentprof_capture_process_tree AS pt
    JOIN dev_agentprof_capture_runs AS r ON r.capture_id = pt.capture_id
    JOIN thread AS th ON th.upid = pt.upid
    JOIN thread_state AS ts ON ts.utid = th.utid
    WHERE
      ts.dur > 0
      AND r.start_ts IS NOT NULL
      AND r.end_ts IS NOT NULL
      AND ts.ts < r.end_ts
      AND ts.ts + ts.dur > r.start_ts
  ),
  top_blocked AS (
    SELECT
      capture_id,
      utid,
      blocked_function,
      ROW_NUMBER() OVER (
        PARTITION BY
          capture_id,
          utid
        ORDER BY SUM(overlap_ns) DESC, blocked_function
      ) AS rn
    FROM clipped
    WHERE
      blocked_function IS NOT NULL
      AND overlap_ns > 0
    GROUP BY
      capture_id,
      utid,
      blocked_function
  )
SELECT
  cl.capture_id,
  cl.root_capture_id,
  cl.upid,
  cl.pid,
  cl.process_name,
  cl.relation,
  cl.utid,
  cl.tid,
  cl.thread_name,
  cl.is_main_thread,
  SUM(CASE WHEN cl.state = 'Running' THEN cl.overlap_ns ELSE 0 END) / 1e6 AS running_ms,
  SUM(CASE WHEN cl.state IN ('R', 'R+') THEN cl.overlap_ns ELSE 0 END) / 1e6 AS runnable_ms,
  SUM(CASE WHEN cl.state = 'D' THEN cl.overlap_ns ELSE 0 END) / 1e6 AS uninterruptible_ms,
  SUM(CASE WHEN cl.state = 'D' AND cl.io_wait = 1 THEN cl.overlap_ns ELSE 0 END)
  / 1e6 AS io_wait_ms,
  SUM(CASE WHEN cl.state = 'S' THEN cl.overlap_ns ELSE 0 END) / 1e6 AS sleeping_ms,
  SUM(CASE WHEN cl.state IN ('R', 'R+') THEN 1 ELSE 0 END) AS runnable_count,
  MAX(CASE WHEN cl.state IN ('R', 'R+') THEN cl.overlap_ns END) / 1e6 AS max_runnable_ms,
  tb.blocked_function AS top_blocked_function
FROM clipped AS cl
LEFT JOIN top_blocked AS tb
  ON tb.capture_id = cl.capture_id
  AND tb.utid = cl.utid
  AND tb.rn = 1
WHERE
  cl.overlap_ns > 0
GROUP BY
  cl.capture_id,
  cl.root_capture_id,
  cl.upid,
  cl.pid,
  cl.process_name,
  cl.relation,
  cl.utid,
  cl.tid,
  cl.thread_name,
  cl.is_main_thread,
  tb.blocked_function;

-- Per-capture, per-process rollup combining process tree, thread scheduling
-- states, process_stats RSS/swap peaks, and perf_sample counts.
CREATE PERFETTO VIEW dev_agentprof_system_process_summary AS
WITH
  thread_agg AS (
    SELECT
      capture_id,
      upid,
      COUNT(DISTINCT utid) AS thread_count,
      SUM(running_ms) AS running_ms,
      SUM(runnable_ms) AS runnable_ms,
      SUM(uninterruptible_ms) AS uninterruptible_ms,
      SUM(io_wait_ms) AS io_wait_ms
    FROM dev_agentprof_system_thread_summary
    GROUP BY
      capture_id,
      upid
  ),
  mem_agg AS (
    SELECT
      pt.capture_id,
      pt.upid,
      MAX(CASE WHEN pct.name = 'mem.rss' AND cnt.value > 0 THEN cnt.value END) AS peak_rss_bytes,
      MAX(CASE WHEN pct.name = 'mem.swap' AND cnt.value > 0 THEN cnt.value END) AS peak_swap_bytes
    FROM dev_agentprof_capture_process_tree AS pt
    JOIN dev_agentprof_capture_runs AS r ON r.capture_id = pt.capture_id
    JOIN process_counter_track AS pct
      ON pct.upid = pt.upid
      AND pct.type = 'process_memory'
    JOIN counter AS cnt ON cnt.track_id = pct.id
    WHERE
      (r.start_ts IS NULL OR cnt.ts >= r.start_ts)
      AND (r.end_ts IS NULL OR cnt.ts <= r.end_ts)
    GROUP BY
      pt.capture_id,
      pt.upid
  ),
  perf_agg AS (
    SELECT pt.capture_id, pt.upid, COUNT(*) AS perf_samples
    -- Goes through the samples of each capture once, not once per thread.
    FROM dev_agentprof_capture_runs AS r
    CROSS JOIN perf_sample AS ps ON ps.ts >= r.start_ts AND ps.ts <= r.end_ts
    CROSS JOIN thread AS th ON th.utid = ps.utid
    CROSS JOIN dev_agentprof_capture_process_tree AS pt
      ON pt.upid = th.upid
      AND pt.capture_id = r.capture_id
    GROUP BY
      pt.capture_id,
      pt.upid
  )
SELECT
  pt.capture_id,
  pt.root_capture_id,
  pt.upid,
  pt.pid,
  pt.process_name,
  pt.cmdline,
  pt.depth,
  pt.relation,
  COALESCE(ta.thread_count, 0) AS thread_count,
  ta.running_ms,
  ta.runnable_ms,
  ta.uninterruptible_ms,
  ta.io_wait_ms,
  ma.peak_rss_bytes,
  ma.peak_swap_bytes,
  COALESCE(pa.perf_samples, 0) AS perf_samples
FROM dev_agentprof_capture_process_tree AS pt
LEFT JOIN thread_agg AS ta
  ON ta.capture_id = pt.capture_id
  AND ta.upid = pt.upid
LEFT JOIN mem_agg AS ma ON ma.capture_id = pt.capture_id AND ma.upid = pt.upid
LEFT JOIN perf_agg AS pa ON pa.capture_id = pt.capture_id AND pa.upid = pt.upid;

-- Correlate completed tool calls with overlapping process-tree thread states
-- and spawned child processes. Flags concurrent_tools when multiple tools
-- overlap so shared CPU/child activity is never misread as exclusive.
CREATE PERFETTO VIEW dev_agentprof_tool_system_activity AS
WITH
  completed_tools AS (
    SELECT id AS tool_id, capture_id, ts, dur
    FROM dev_agentprof_tool_calls
    WHERE
      dur > 0
  ),
  -- Counts tools and adds up thread states with running totals, in one pass in
  -- time order. Comparing every tool with every other tool and thread state
  -- takes minutes for a session with many tool calls.
  points AS (
    -- A tool overlaps all tools that start before its end, except the ones that
    -- end before its start. Whole nanoseconds: before the end is up to end - 1.
    SELECT
      capture_id,
      ts,
      1 AS started,
      0 AS ended,
      NULL AS depth,
      NULL AS state,
      0 AS threads,
      NULL AS tool_id,
      NULL AS edge
    FROM completed_tools
    UNION ALL
    SELECT capture_id, ts + dur, 0, 1, NULL, NULL, 0, NULL, NULL
    FROM completed_tools
    UNION ALL
    SELECT capture_id, ts, 0, 0, NULL, NULL, 0, tool_id, 'start'
    FROM completed_tools
    UNION ALL
    SELECT capture_id, ts + dur - 1, 0, 0, NULL, NULL, 0, tool_id, 'last'
    FROM completed_tools
    UNION ALL
    SELECT capture_id, ts + dur, 0, 0, NULL, NULL, 0, tool_id, 'end'
    FROM completed_tools
    UNION ALL
    SELECT
      pt.capture_id,
      iif(e.edge = 1, ts.ts, ts.ts + ts.dur),
      0,
      0,
      pt.depth,
      ts.state,
      e.edge,
      NULL,
      NULL
    FROM dev_agentprof_capture_process_tree AS pt
    JOIN thread AS th ON th.upid = pt.upid
    JOIN thread_state AS ts ON ts.utid = th.utid
    CROSS JOIN (
      SELECT 1 AS edge
      UNION ALL
      SELECT -1
    ) AS e
    WHERE
      ts.dur > 0
  ),
  -- Threads that enter (1) or leave (-1) each state. Times start at 0, so that
  -- the sums below fit in 64 bits.
  changes AS (
    SELECT
      capture_id,
      ts - min(ts) OVER (PARTITION BY capture_id) AS ts,
      started,
      ended,
      tool_id,
      edge,
      threads,
      iif(depth = 0 AND state = 'Running', threads, 0) AS harness,
      iif(depth >= 1 AND state = 'Running', threads, 0) AS child,
      iif(state IN ('R', 'R+'), threads, 0) AS runnable,
      iif(state = 'D', threads, 0) AS blocked
    FROM points
  ),
  -- Time spent in a state until t: the sum of t - start over all starts so far,
  -- minus the sum of t - end over all ends so far.
  totals AS (
    SELECT
      tool_id,
      edge,
      sum(started) OVER w AS started,
      sum(ended) OVER w AS ended,
      ts * sum(threads) OVER w - sum(threads * ts) OVER w AS all_ns,
      ts * sum(harness) OVER w - sum(harness * ts) OVER w AS harness_ns,
      ts * sum(child) OVER w - sum(child * ts) OVER w AS child_ns,
      ts * sum(runnable) OVER w - sum(runnable * ts) OVER w AS runnable_ns,
      ts * sum(blocked) OVER w - sum(blocked * ts) OVER w AS blocked_ns
    FROM changes
    WINDOW
      w AS (PARTITION BY capture_id ORDER BY ts)
  ),
  tool_totals AS (
    SELECT
      tool_id,
      sum(CASE edge WHEN 'last' THEN started WHEN 'start' THEN -ended END) - 1 AS concurrent_tools,
      sum(CASE edge WHEN 'end' THEN all_ns WHEN 'start' THEN -all_ns END) AS all_ns,
      sum(
        CASE edge WHEN 'end' THEN harness_ns WHEN 'start' THEN -harness_ns END
      ) AS harness_ns,
      sum(CASE edge WHEN 'end' THEN child_ns WHEN 'start' THEN -child_ns END) AS child_ns,
      sum(
        CASE edge WHEN 'end' THEN runnable_ns WHEN 'start' THEN -runnable_ns END
      ) AS runnable_ns,
      sum(
        CASE edge WHEN 'end' THEN blocked_ns WHEN 'start' THEN -blocked_ns END
      ) AS blocked_ns
    FROM totals
    WHERE
      tool_id IS NOT NULL
    GROUP BY
      tool_id
  ),
  tool_children AS (
    SELECT
      ct.tool_id,
      COUNT(DISTINCT pt.upid) AS spawned_children,
      GROUP_CONCAT(DISTINCT pt.process_name) AS child_processes
    FROM completed_tools AS ct
    JOIN dev_agentprof_capture_process_tree AS pt
      ON pt.capture_id = ct.capture_id
    WHERE
      pt.depth >= 1
      AND pt.start_ts IS NOT NULL
      AND pt.start_ts >= ct.ts
      AND pt.start_ts <= ct.ts + ct.dur
    GROUP BY
      ct.tool_id
  )
SELECT
  t.id AS tool_id,
  t.capture_id,
  h.root_capture_id,
  t.name AS tool,
  t.ts,
  t.dur,
  t.dur / 1e6 AS duration_ms,
  a.concurrent_tools,
  -- NULL without any recorded thread state.
  iif(a.all_ns > 0, a.harness_ns / 1e6, NULL) AS harness_running_ms,
  iif(a.all_ns > 0, a.child_ns / 1e6, NULL) AS child_running_ms,
  iif(a.all_ns > 0, a.runnable_ns / 1e6, NULL) AS runnable_ms,
  iif(a.all_ns > 0, a.blocked_ns / 1e6, NULL) AS uninterruptible_ms,
  COALESCE(a.spawned_children, 0) AS spawned_children,
  a.child_processes
FROM (
  SELECT
    tool_id,
    max(concurrent_tools) AS concurrent_tools,
    max(all_ns) AS all_ns,
    max(harness_ns) AS harness_ns,
    max(child_ns) AS child_ns,
    max(runnable_ns) AS runnable_ns,
    max(blocked_ns) AS blocked_ns,
    max(spawned_children) AS spawned_children,
    max(child_processes) AS child_processes
  FROM (
    SELECT *, NULL AS spawned_children, NULL AS child_processes FROM tool_totals
    UNION ALL
    SELECT
      tool_id,
      NULL,
      NULL,
      NULL,
      NULL,
      NULL,
      NULL,
      spawned_children,
      child_processes
    FROM tool_children
  )
  GROUP BY
    tool_id
) AS a
CROSS JOIN dev_agentprof_tool_calls AS t ON t.id = a.tool_id
JOIN dev_agentprof_capture_hierarchy AS h ON h.capture_id = t.capture_id;

-- Host counters in time order, so that each capture reads only its own window.
CREATE PERFETTO TABLE _dev_agentprof_host_counters AS
SELECT c.ts, c.value, t.machine_id, t.type, t.name, cpu.cpu
FROM counter_track AS t
LEFT JOIN cpu_counter_track AS cpu USING (id)
JOIN counter AS c ON c.track_id = t.id
WHERE
  t.type IN ('cpustat', 'num_forks', 'vmstat', 'meminfo', 'cpu_frequency')
ORDER BY
  c.ts;

-- Per-capture host-level sys_stats summary clipped to the capture window.
CREATE PERFETTO VIEW dev_agentprof_system_host_summary AS
WITH
  capture_machine AS (
    SELECT tp.capture_id, MIN(p.machine_id) AS machine_id
    FROM dev_agentprof_track_process AS tp
    JOIN process AS p ON p.upid = tp.upid
    WHERE
      tp.upid IS NOT NULL
    GROUP BY
      tp.capture_id
  ),
  cap_machine AS (
    SELECT r.capture_id, h.root_capture_id, r.start_ts, r.end_ts, cm.machine_id
    FROM dev_agentprof_capture_runs AS r
    JOIN dev_agentprof_capture_hierarchy AS h ON h.capture_id = r.capture_id
    LEFT JOIN capture_machine AS cm ON cm.capture_id = r.capture_id
  ),
  cpu_deltas AS (
    SELECT cm.capture_id, c.name, c.cpu, MAX(c.value) - MIN(c.value) AS delta_ns
    FROM cap_machine AS cm
    CROSS JOIN _dev_agentprof_host_counters AS c
      ON c.ts >= cm.start_ts
      AND c.ts <= cm.end_ts
      AND c.machine_id IS cm.machine_id
      AND c.type = 'cpustat'
    GROUP BY
      cm.capture_id,
      c.name,
      c.cpu
  ),
  cpu_agg AS (
    SELECT
      capture_id,
      SUM(CASE WHEN name != 'cpu.times.idle_ns' THEN delta_ns ELSE 0 END) AS busy_ns,
      SUM(CASE WHEN name = 'cpu.times.io_wait_ns' THEN delta_ns ELSE 0 END) AS iowait_ns,
      SUM(delta_ns) AS total_ns
    FROM cpu_deltas
    GROUP BY
      capture_id
  ),
  scalar_agg AS (
    SELECT
      cm.capture_id,
      MAX(CASE WHEN c.type = 'num_forks' THEN c.value END)
      - MIN(CASE WHEN c.type = 'num_forks' THEN c.value END) AS host_forks,
      MAX(
        CASE WHEN c.type = 'vmstat' AND c.name = 'pgmajfault' THEN c.value END
      )
      - MIN(
        CASE WHEN c.type = 'vmstat' AND c.name = 'pgmajfault' THEN c.value END
      ) AS major_page_faults,
      MIN(
        CASE
          WHEN c.type = 'meminfo'
          AND c.name = 'MemAvailable'
          AND c.value > 0 THEN c.value
        END
      ) AS min_mem_avail,
      MAX(
        CASE
          WHEN c.type = 'meminfo'
          AND c.name = 'MemTotal'
          AND c.value > 0 THEN c.value
        END
      ) AS mem_total,
      AVG(CASE WHEN c.type = 'cpu_frequency' AND c.value > 0 THEN c.value END) AS avg_cpufreq_khz
    FROM cap_machine AS cm
    CROSS JOIN _dev_agentprof_host_counters AS c
      ON c.ts >= cm.start_ts
      AND c.ts <= cm.end_ts
      AND c.machine_id IS cm.machine_id
      AND c.type != 'cpustat'
    GROUP BY
      cm.capture_id
  )
SELECT
  cm.capture_id,
  cm.root_capture_id,
  CASE WHEN ca.total_ns > 0 THEN (ca.busy_ns * 100.0) / ca.total_ns END AS host_cpu_busy_pct,
  CASE WHEN ca.total_ns > 0 THEN (ca.iowait_ns * 100.0) / ca.total_ns END AS host_cpu_iowait_pct,
  sa.host_forks,
  sa.major_page_faults,
  CASE
    WHEN sa.mem_total > 0
    AND sa.min_mem_avail IS NOT NULL THEN (sa.min_mem_avail * 100.0)
    / sa.mem_total
  END AS min_mem_available_pct,
  sa.avg_cpufreq_khz
FROM cap_machine AS cm
LEFT JOIN cpu_agg AS ca ON ca.capture_id = cm.capture_id
LEFT JOIN scalar_agg AS sa ON sa.capture_id = cm.capture_id;

-- Per-profile (root_capture_id) system summary for Overview cards, System tab,
-- and baseline comparison.
CREATE PERFETTO VIEW dev_agentprof_system_profile_summary AS
WITH
  cov AS (
    SELECT
      root_capture_id,
      MAX(has_system_data) AS has_system_data,
      MAX(has_sched) AS has_sched,
      MAX(has_thread_state) AS has_thread_state,
      MAX(has_process_stats) AS has_process_stats,
      MAX(has_sys_stats) AS has_sys_stats,
      MAX(has_perf_samples) AS has_perf_samples,
      MAX(has_blocked_reason) AS has_blocked_reason,
      MAX(unaligned_system_machine) AS unaligned_system_machine
    FROM dev_agentprof_system_coverage
    GROUP BY
      root_capture_id
  ),
  proc_dedup AS (
    SELECT
      root_capture_id,
      upid,
      MIN(depth) AS depth,
      MAX(running_ms) AS running_ms,
      MAX(runnable_ms) AS runnable_ms,
      MAX(uninterruptible_ms) AS uninterruptible_ms,
      MAX(io_wait_ms) AS io_wait_ms,
      MAX(peak_rss_bytes) AS peak_rss_bytes,
      MAX(perf_samples) AS perf_samples
    FROM dev_agentprof_system_process_summary
    GROUP BY
      root_capture_id,
      upid
  ),
  proc_agg AS (
    SELECT
      root_capture_id,
      SUM(CASE WHEN depth = 0 THEN running_ms END) AS harness_cpu_ms,
      SUM(CASE WHEN depth >= 1 THEN running_ms END) AS child_cpu_ms,
      SUM(running_ms) AS total_cpu_ms,
      SUM(runnable_ms) AS runnable_delay_ms,
      SUM(uninterruptible_ms) AS uninterruptible_ms,
      CASE
        WHEN COUNT(runnable_ms) + COUNT(uninterruptible_ms) > 0 THEN SUM(
          COALESCE(runnable_ms, 0) + COALESCE(uninterruptible_ms, 0)
        )
      END AS wait_ms,
      SUM(io_wait_ms) AS io_wait_ms,
      SUM(CASE WHEN depth >= 1 THEN 1 ELSE 0 END) AS child_processes,
      SUM(peak_rss_bytes) AS peak_tree_rss_bytes,
      SUM(perf_samples) AS perf_samples
    FROM proc_dedup
    GROUP BY
      root_capture_id
  ),
  host_agg AS (
    SELECT
      root_capture_id,
      MAX(host_cpu_busy_pct) AS host_cpu_busy_pct,
      MAX(host_cpu_iowait_pct) AS host_cpu_iowait_pct,
      MAX(host_forks) AS host_forks,
      MAX(major_page_faults) AS major_page_faults,
      MIN(min_mem_available_pct) AS min_mem_available_pct,
      AVG(avg_cpufreq_khz) AS avg_cpufreq_khz
    FROM dev_agentprof_system_host_summary
    GROUP BY
      root_capture_id
  )
SELECT
  cov.root_capture_id,
  cov.has_system_data,
  cov.has_sched,
  cov.has_thread_state,
  cov.has_process_stats,
  cov.has_sys_stats,
  cov.has_perf_samples,
  cov.has_blocked_reason,
  cov.unaligned_system_machine,
  pa.harness_cpu_ms,
  pa.child_cpu_ms,
  pa.total_cpu_ms,
  pa.runnable_delay_ms,
  pa.uninterruptible_ms,
  pa.wait_ms,
  pa.io_wait_ms,
  COALESCE(pa.child_processes, 0) AS child_processes,
  pa.peak_tree_rss_bytes,
  COALESCE(pa.perf_samples, 0) AS perf_samples,
  ha.host_cpu_busy_pct,
  ha.host_cpu_iowait_pct,
  ha.host_forks,
  ha.major_page_faults,
  ha.min_mem_available_pct,
  ha.avg_cpufreq_khz
FROM cov
LEFT JOIN proc_agg AS pa ON pa.root_capture_id = cov.root_capture_id
LEFT JOIN host_agg AS ha ON ha.root_capture_id = cov.root_capture_id;

-- Per-profile process breakdown grouped by program name and tree relation, for
-- cross-profile comparison where OS PIDs do not match across runs.
CREATE PERFETTO VIEW dev_agentprof_system_process_groups AS
WITH
  proc_dedup AS (
    SELECT
      root_capture_id,
      upid,
      COALESCE(MIN(process_name), 'unknown') AS process_name,
      MIN(depth) AS depth,
      CASE
        WHEN MIN(depth) = 0 THEN 'harness'
        WHEN MIN(depth) = 1 THEN 'child'
        ELSE 'descendant'
      END AS relation,
      MAX(thread_count) AS thread_count,
      MAX(running_ms) AS running_ms,
      MAX(runnable_ms) AS runnable_ms,
      MAX(uninterruptible_ms) AS uninterruptible_ms,
      MAX(io_wait_ms) AS io_wait_ms,
      MAX(peak_rss_bytes) AS peak_rss_bytes,
      MAX(perf_samples) AS perf_samples
    FROM dev_agentprof_system_process_summary
    GROUP BY
      root_capture_id,
      upid
  )
SELECT
  root_capture_id,
  relation || ':' || process_name AS process_group_key,
  process_name,
  relation,
  COUNT(*) AS instances,
  SUM(thread_count) AS thread_count,
  SUM(running_ms) AS running_ms,
  SUM(runnable_ms) AS runnable_ms,
  SUM(uninterruptible_ms) AS uninterruptible_ms,
  SUM(io_wait_ms) AS io_wait_ms,
  SUM(peak_rss_bytes) AS peak_rss_bytes,
  SUM(perf_samples) AS perf_samples
FROM proc_dedup
GROUP BY
  root_capture_id,
  process_name,
  relation;

-- Per-profile, per-tool-name system activity rollup (for Tools summary tables).
-- Preserves NULL CPU/I/O when kernel thread states were not recorded and counts
-- calls that overlapped concurrent tool windows.
CREATE PERFETTO VIEW dev_agentprof_tool_system_summary AS
SELECT
  root_capture_id,
  tool,
  COUNT(*) AS calls,
  SUM(CASE WHEN concurrent_tools > 0 THEN 1 ELSE 0 END) AS concurrent_calls,
  CASE
    WHEN COUNT(harness_running_ms) + COUNT(child_running_ms) > 0 THEN SUM(
      COALESCE(harness_running_ms, 0) + COALESCE(child_running_ms, 0)
    )
  END AS cpu_ms,
  SUM(harness_running_ms) AS harness_cpu_ms,
  SUM(child_running_ms) AS child_cpu_ms,
  SUM(runnable_ms) AS runnable_ms,
  SUM(uninterruptible_ms) AS uninterruptible_ms,
  SUM(spawned_children) AS spawned_children
FROM dev_agentprof_tool_system_activity
GROUP BY
  root_capture_id,
  tool;

-- Per-capture system CPU and memory rollup (for Sessions and subagent details).
CREATE PERFETTO VIEW dev_agentprof_session_system_summary AS
WITH
  proc_agg AS (
    SELECT
      capture_id,
      root_capture_id,
      SUM(CASE WHEN depth = 0 THEN running_ms END) AS harness_cpu_ms,
      SUM(CASE WHEN depth >= 1 THEN running_ms END) AS child_cpu_ms,
      SUM(running_ms) AS total_cpu_ms,
      SUM(runnable_ms) AS runnable_delay_ms,
      SUM(uninterruptible_ms) AS uninterruptible_ms,
      SUM(io_wait_ms) AS io_wait_ms,
      SUM(CASE WHEN depth >= 1 THEN 1 ELSE 0 END) AS child_processes,
      SUM(peak_rss_bytes) AS peak_tree_rss_bytes,
      SUM(perf_samples) AS perf_samples
    FROM dev_agentprof_system_process_summary
    GROUP BY
      capture_id,
      root_capture_id
  )
SELECT
  cov.capture_id,
  cov.root_capture_id,
  cov.has_system_data,
  cov.has_thread_state,
  pa.harness_cpu_ms,
  pa.child_cpu_ms,
  pa.total_cpu_ms,
  pa.runnable_delay_ms,
  pa.uninterruptible_ms,
  pa.io_wait_ms,
  COALESCE(pa.child_processes, 0) AS child_processes,
  pa.peak_tree_rss_bytes,
  COALESCE(pa.perf_samples, 0) AS perf_samples
FROM dev_agentprof_system_coverage AS cov
LEFT JOIN proc_agg AS pa ON pa.capture_id = cov.capture_id;

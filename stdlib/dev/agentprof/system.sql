-- SPDX-License-Identifier: Apache-2.0

-- Companion system-trace coverage, process-tree attribution, thread scheduling
-- states, tool-level system activity, and host resource summaries. Every view
-- degrades cleanly to empty or NULL metrics when no system trace is loaded.

INCLUDE PERFETTO MODULE dev.agentprof.captures;

INCLUDE PERFETTO MODULE dev.agentprof.sessions;

INCLUDE PERFETTO MODULE dev.agentprof.tools;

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
    JOIN dev_agentprof_capture_hierarchy AS h
      ON h.capture_id = r.capture_id
    JOIN capture_upids AS cu
      ON cu.capture_id = r.capture_id
    JOIN process AS p
      ON p.upid = cu.upid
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
    JOIN process AS p
      ON p.parent_upid = t.upid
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

-- Per-capture companion system-trace coverage and machine alignment status.
-- Distinguishes uncollected kernel scheduling from zero CPU time and flags
-- external unstamped system traces that landed on a different machine row.
CREATE PERFETTO VIEW dev_agentprof_system_coverage AS
WITH
  capture_machine AS (
    SELECT tp.capture_id, MIN(p.machine_id) AS machine_id
    FROM dev_agentprof_track_process AS tp
    JOIN process AS p
      ON p.upid = tp.upid
    WHERE
      tp.upid IS NOT NULL
    GROUP BY
      tp.capture_id
  ),
  sched_machines AS (
    SELECT DISTINCT th.machine_id
    FROM sched AS s
    JOIN thread AS th
      ON th.utid = s.utid
  ),
  thread_state_machines AS (
    SELECT DISTINCT th.machine_id
    FROM thread_state AS ts
    JOIN thread AS th
      ON th.utid = ts.utid
  ),
  blocked_reason_machines AS (
    SELECT DISTINCT th.machine_id
    FROM thread_state AS ts
    JOIN thread AS th
      ON th.utid = ts.utid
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
    JOIN thread AS th
      ON th.utid = ps.utid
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
    JOIN dev_agentprof_capture_hierarchy AS h
      ON h.capture_id = r.capture_id
    LEFT JOIN capture_machine AS cm
      ON cm.capture_id = r.capture_id
    LEFT JOIN tree_counts AS tc
      ON tc.capture_id = r.capture_id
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
    JOIN dev_agentprof_capture_runs AS r
      ON r.capture_id = pt.capture_id
    JOIN thread AS th
      ON th.upid = pt.upid
    JOIN thread_state AS ts
      ON ts.utid = th.utid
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
    JOIN dev_agentprof_capture_runs AS r
      ON r.capture_id = pt.capture_id
    JOIN process_counter_track AS pct
      ON pct.upid = pt.upid
      AND pct.type = 'process_memory'
    JOIN counter AS cnt
      ON cnt.track_id = pct.id
    WHERE
      (r.start_ts IS NULL OR cnt.ts >= r.start_ts)
      AND (r.end_ts IS NULL OR cnt.ts <= r.end_ts)
    GROUP BY
      pt.capture_id,
      pt.upid
  ),
  perf_agg AS (
    SELECT pt.capture_id, pt.upid, COUNT(*) AS perf_samples
    FROM dev_agentprof_capture_process_tree AS pt
    JOIN dev_agentprof_capture_runs AS r
      ON r.capture_id = pt.capture_id
    JOIN thread AS th
      ON th.upid = pt.upid
    JOIN perf_sample AS ps
      ON ps.utid = th.utid
    WHERE
      (r.start_ts IS NULL OR ps.ts >= r.start_ts)
      AND (r.end_ts IS NULL OR ps.ts <= r.end_ts)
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
LEFT JOIN mem_agg AS ma
  ON ma.capture_id = pt.capture_id
  AND ma.upid = pt.upid
LEFT JOIN perf_agg AS pa
  ON pa.capture_id = pt.capture_id
  AND pa.upid = pt.upid;

-- Correlate completed tool calls with overlapping process-tree thread states
-- and spawned child processes. Flags concurrent_tools when multiple tools
-- overlap so shared CPU/child activity is never misread as exclusive.
CREATE PERFETTO VIEW dev_agentprof_tool_system_activity AS
WITH
  completed_tools AS (
    SELECT
      t.id AS tool_id,
      t.capture_id,
      h.root_capture_id,
      t.name AS tool,
      t.ts,
      t.dur,
      t.dur / 1e6 AS duration_ms
    FROM dev_agentprof_tool_calls AS t
    JOIN dev_agentprof_capture_hierarchy AS h
      ON h.capture_id = t.capture_id
    WHERE
      t.dur > 0
  ),
  overlaps AS (
    SELECT a.tool_id, COUNT(b.tool_id) AS concurrent_tools
    FROM completed_tools AS a
    LEFT JOIN completed_tools AS b
      ON b.capture_id = a.capture_id
      AND b.tool_id != a.tool_id
      AND b.ts < a.ts + a.dur
      AND b.ts + b.dur > a.ts
    GROUP BY
      a.tool_id
  ),
  tool_states AS (
    SELECT
      ct.tool_id,
      SUM(
        CASE
          WHEN pt.depth = 0
          AND ts.state = 'Running' THEN MIN(ts.ts + ts.dur, ct.ts + ct.dur)
          - MAX(ts.ts, ct.ts)
          ELSE 0
        END
      )
      / 1e6 AS harness_running_ms,
      SUM(
        CASE
          WHEN pt.depth >= 1
          AND ts.state = 'Running' THEN MIN(ts.ts + ts.dur, ct.ts + ct.dur)
          - MAX(ts.ts, ct.ts)
          ELSE 0
        END
      )
      / 1e6 AS child_running_ms,
      SUM(
        CASE
          WHEN ts.state IN ('R', 'R+') THEN MIN(ts.ts + ts.dur, ct.ts + ct.dur)
          - MAX(ts.ts, ct.ts)
          ELSE 0
        END
      )
      / 1e6 AS runnable_ms,
      SUM(
        CASE
          WHEN ts.state = 'D' THEN MIN(ts.ts + ts.dur, ct.ts + ct.dur)
          - MAX(ts.ts, ct.ts)
          ELSE 0
        END
      )
      / 1e6 AS uninterruptible_ms
    FROM completed_tools AS ct
    JOIN dev_agentprof_capture_process_tree AS pt
      ON pt.capture_id = ct.capture_id
    JOIN thread AS th
      ON th.upid = pt.upid
    JOIN thread_state AS ts
      ON ts.utid = th.utid
    WHERE
      ts.dur > 0
      AND ts.ts < ct.ts + ct.dur
      AND ts.ts + ts.dur > ct.ts
    GROUP BY
      ct.tool_id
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
  ct.tool_id,
  ct.capture_id,
  ct.root_capture_id,
  ct.tool,
  ct.ts,
  ct.dur,
  ct.duration_ms,
  COALESCE(o.concurrent_tools, 0) AS concurrent_tools,
  ts.harness_running_ms,
  ts.child_running_ms,
  ts.runnable_ms,
  ts.uninterruptible_ms,
  COALESCE(tc.spawned_children, 0) AS spawned_children,
  tc.child_processes
FROM completed_tools AS ct
LEFT JOIN overlaps AS o
  ON o.tool_id = ct.tool_id
LEFT JOIN tool_states AS ts
  ON ts.tool_id = ct.tool_id
LEFT JOIN tool_children AS tc
  ON tc.tool_id = ct.tool_id;

-- Per-capture host-level sys_stats summary clipped to the capture window.
CREATE PERFETTO VIEW dev_agentprof_system_host_summary AS
WITH
  capture_machine AS (
    SELECT tp.capture_id, MIN(p.machine_id) AS machine_id
    FROM dev_agentprof_track_process AS tp
    JOIN process AS p
      ON p.upid = tp.upid
    WHERE
      tp.upid IS NOT NULL
    GROUP BY
      tp.capture_id
  ),
  cap_machine AS (
    SELECT r.capture_id, h.root_capture_id, r.start_ts, r.end_ts, cm.machine_id
    FROM dev_agentprof_capture_runs AS r
    JOIN dev_agentprof_capture_hierarchy AS h
      ON h.capture_id = r.capture_id
    LEFT JOIN capture_machine AS cm
      ON cm.capture_id = r.capture_id
  ),
  cpu_deltas AS (
    SELECT
      cm.capture_id,
      ct.name,
      ct.cpu,
      MAX(cnt.value) - MIN(cnt.value) AS delta_ns
    FROM cap_machine AS cm
    JOIN cpu_counter_track AS ct
      ON ct.type = 'cpustat'
      AND ct.machine_id IS cm.machine_id
    JOIN counter AS cnt
      ON cnt.track_id = ct.id
    WHERE
      (cm.start_ts IS NULL OR cnt.ts >= cm.start_ts)
      AND (cm.end_ts IS NULL OR cnt.ts <= cm.end_ts)
    GROUP BY
      cm.capture_id,
      ct.name,
      ct.cpu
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
      MAX(CASE WHEN ct.type = 'num_forks' THEN cnt.value END)
      - MIN(CASE WHEN ct.type = 'num_forks' THEN cnt.value END) AS host_forks,
      MAX(
        CASE
          WHEN ct.type = 'vmstat'
          AND ct.name = 'pgmajfault' THEN cnt.value
        END
      )
      - MIN(
        CASE
          WHEN ct.type = 'vmstat'
          AND ct.name = 'pgmajfault' THEN cnt.value
        END
      ) AS major_page_faults,
      MIN(
        CASE
          WHEN ct.type = 'meminfo'
          AND ct.name = 'MemAvailable'
          AND cnt.value > 0 THEN cnt.value
        END
      ) AS min_mem_avail,
      MAX(
        CASE
          WHEN ct.type = 'meminfo'
          AND ct.name = 'MemTotal'
          AND cnt.value > 0 THEN cnt.value
        END
      ) AS mem_total,
      AVG(
        CASE WHEN ct.type = 'cpu_frequency' AND cnt.value > 0 THEN cnt.value END
      ) AS avg_cpufreq_khz
    FROM cap_machine AS cm
    JOIN counter_track AS ct
      ON ct.machine_id IS cm.machine_id
      AND ct.type IN ('num_forks', 'vmstat', 'meminfo', 'cpu_frequency')
    JOIN counter AS cnt
      ON cnt.track_id = ct.id
    WHERE
      (cm.start_ts IS NULL OR cnt.ts >= cm.start_ts)
      AND (cm.end_ts IS NULL OR cnt.ts <= cm.end_ts)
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
LEFT JOIN cpu_agg AS ca
  ON ca.capture_id = cm.capture_id
LEFT JOIN scalar_agg AS sa
  ON sa.capture_id = cm.capture_id;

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
      SUM(runnable_ms) AS runnable_delay_ms,
      SUM(uninterruptible_ms) AS uninterruptible_ms,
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
  pa.runnable_delay_ms,
  pa.uninterruptible_ms,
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
LEFT JOIN proc_agg AS pa
  ON pa.root_capture_id = cov.root_capture_id
LEFT JOIN host_agg AS ha
  ON ha.root_capture_id = cov.root_capture_id;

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
LEFT JOIN proc_agg AS pa
  ON pa.capture_id = cov.capture_id;

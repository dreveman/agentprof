-- SPDX-License-Identifier: Apache-2.0

-- System activity of each turn from a companion system trace.
INCLUDE PERFETTO MODULE dev.agentprof.sessions;

INCLUDE PERFETTO MODULE dev.agentprof.system;

INCLUDE PERFETTO MODULE dev.agentprof.turns;

-- CPU, scheduling, memory, and spawned processes while each turn was running.
-- The turns are chosen first, because every one of them scans thread states.
-- Metrics are NULL when the trace did not record them.
CREATE PERFETTO FUNCTION dev_agentprof_turn_system_activity(
  -- Root capture of the profile, or NULL for every profile.
  root_capture_id LONG,
  -- Maximum number of turns, earliest first.
  max_turns LONG
)
RETURNS TABLE(
  -- Slice ID of the prompt that started the turn.
  prompt_id LONG,
  -- Capture of the turn.
  capture_id LONG,
  -- Root capture of the turn's profile.
  root_capture_id LONG,
  -- CPU time of the agent process.
  harness_cpu_ms DOUBLE,
  -- CPU time of processes started by the agent.
  child_cpu_ms DOUBLE,
  -- Time ready to run but waiting for a CPU.
  runnable_ms DOUBLE,
  -- Time in uninterruptible sleep, usually disk.
  uninterruptible_ms DOUBLE,
  -- Sum of each process's peak resident memory.
  peak_tree_rss_bytes DOUBLE,
  -- Processes started during the turn.
  spawned_children LONG
)
AS
WITH
  scoped_turns AS (
    SELECT
      t.prompt_id,
      t.capture_id,
      p.root_capture_id,
      t.start_ts,
      t.display_end_ts AS end_ts
    FROM dev_agentprof_turns AS t
    JOIN _dev_agentprof_profile_captures AS p USING (capture_id)
    WHERE
      $root_capture_id IS NULL
      OR p.root_capture_id = $root_capture_id
    ORDER BY
      t.start_ts,
      t.prompt_id
    LIMIT $max_turns
  ),
  turn_states AS (
    SELECT
      prompt_id,
      SUM(CASE WHEN depth = 0 AND state = 'Running' THEN dur ELSE 0 END) / 1e6 AS harness_cpu_ms,
      SUM(CASE WHEN depth >= 1 AND state = 'Running' THEN dur ELSE 0 END) / 1e6 AS child_cpu_ms,
      SUM(CASE WHEN state IN ('R', 'R+') THEN dur ELSE 0 END) / 1e6 AS runnable_ms,
      SUM(CASE WHEN state = 'D' THEN dur ELSE 0 END) / 1e6 AS uninterruptible_ms
    FROM (
      SELECT
        st.prompt_id,
        pt.depth,
        ts.state,
        MIN(ts.ts + ts.dur, st.end_ts) - MAX(ts.ts, st.start_ts) AS dur
      FROM scoped_turns AS st
      JOIN dev_agentprof_capture_process_tree AS pt USING (capture_id)
      JOIN thread AS th ON th.upid = pt.upid
      JOIN thread_state AS ts ON ts.utid = th.utid
      WHERE
        ts.dur > 0
        AND ts.ts < st.end_ts
        AND ts.ts + ts.dur > st.start_ts
    )
    GROUP BY
      prompt_id
  ),
  turn_rss AS (
    SELECT prompt_id, SUM(peak_rss) AS peak_tree_rss_bytes
    FROM (
      SELECT
        st.prompt_id,
        pt.upid,
        MAX(CASE WHEN c.value > 0 THEN c.value END) AS peak_rss
      FROM scoped_turns AS st
      JOIN dev_agentprof_capture_process_tree AS pt USING (capture_id)
      JOIN process_counter_track AS pct
        ON pct.upid = pt.upid
        AND pct.type = 'process_memory'
        AND pct.name = 'mem.rss'
      JOIN counter AS c ON c.track_id = pct.id
      WHERE
        c.ts >= st.start_ts
        AND c.ts <= st.end_ts
      GROUP BY
        st.prompt_id,
        pt.upid
    )
    GROUP BY
      prompt_id
  ),
  turn_children AS (
    SELECT st.prompt_id, COUNT(DISTINCT pt.upid) AS spawned_children
    FROM scoped_turns AS st
    JOIN dev_agentprof_capture_process_tree AS pt USING (capture_id)
    WHERE
      pt.depth >= 1
      AND pt.start_ts >= st.start_ts
      AND pt.start_ts <= st.end_ts
    GROUP BY
      st.prompt_id
  )
SELECT
  st.prompt_id,
  st.capture_id,
  st.root_capture_id,
  s.harness_cpu_ms,
  s.child_cpu_ms,
  s.runnable_ms,
  s.uninterruptible_ms,
  r.peak_tree_rss_bytes,
  COALESCE(c.spawned_children, 0) AS spawned_children
FROM scoped_turns AS st
LEFT JOIN turn_states AS s USING (prompt_id)
LEFT JOIN turn_rss AS r USING (prompt_id)
LEFT JOIN turn_children AS c USING (prompt_id)
ORDER BY
  st.start_ts,
  st.prompt_id;

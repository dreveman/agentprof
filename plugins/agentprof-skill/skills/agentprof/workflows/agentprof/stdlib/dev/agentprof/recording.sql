-- SPDX-License-Identifier: Apache-2.0

-- What identifies a recording and its events in links from evidence reports.

INCLUDE PERFETTO MODULE std.traceinfo.trace;

-- IDs of the traces in this recording. The UI identifies a recording by the only
-- ID, or by a hash of all of them, so the fallbacks here must be the same as its.
CREATE PERFETTO TABLE dev_agentprof_trace_ids AS
SELECT DISTINCT
  COALESCE(
    trace_uuid,
    IIF(
      (SELECT COUNT(trace_uuid) FROM _metadata_by_trace) = 0,
      EXTRACT_METADATA('trace_uuid'),
      NULL
    ),
    trace_id || '-' || trace_type
  ) AS trace_id
FROM _metadata_by_trace;

-- Start and duration of every event. They tell whether an ID still means the
-- same event.
CREATE PERFETTO VIEW dev_agentprof_events AS
SELECT id, ts, dur FROM slice;

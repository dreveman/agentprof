# SPDX-License-Identifier: Apache-2.0
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if "AGENTPROF_SKILL_ROOT" in os.environ:
    SKILL_ROOT = Path(os.environ["AGENTPROF_SKILL_ROOT"])
    WORKFLOWS_DIR = SKILL_ROOT / "workflows/agentprof"
    STDLIB_PKG_DIR = WORKFLOWS_DIR / "stdlib/dev/agentprof"
    PYTORCH_WORKFLOWS_DIR = SKILL_ROOT / "workflows/pytorch"
    PYTORCH_STDLIB_PKG_DIR = PYTORCH_WORKFLOWS_DIR / "stdlib/org/pytorch"
else:
    WORKFLOWS_DIR = ROOT / "ai/skills/dev.agentprof/workflows/agentprof"
    STDLIB_PKG_DIR = ROOT / "stdlib/dev/agentprof"
    PYTORCH_WORKFLOWS_DIR = ROOT / "ai/skills/org.pytorch/workflows/pytorch"
    PYTORCH_STDLIB_PKG_DIR = ROOT / "stdlib/org/pytorch"

BINARY = os.environ.get("PERFETTO_TRACE_PROCESSOR")
PACKAGE_ARG = f"{STDLIB_PKG_DIR}@dev.agentprof"
PYTORCH_PACKAGE_ARG = f"{PYTORCH_STDLIB_PKG_DIR}@org.pytorch"

# SQL blocks, and the queries of report elements in the HTML examples.
_QUERY_BLOCK_RE = re.compile(r"^```sql\n(?P<block>.*?)^```$|^<ap-[^>]+>\n(?P<element>.*?)\n</ap-",
                             re.MULTILINE | re.DOTALL)


def extract_workflow_queries(directory=WORKFLOWS_DIR):
    queries = []
    for page in sorted(directory.glob("*.md")):
        blocks = [match["block"] or match["element"]
                  for match in _QUERY_BLOCK_RE.finditer(page.read_text())]
        for idx, sql in enumerate(blocks):
            queries.append((f"{page.name}#{idx + 1}", sql.strip()))
    return queries


WORKFLOW_QUERIES = extract_workflow_queries()
PYTORCH_WORKFLOW_QUERIES = extract_workflow_queries(PYTORCH_WORKFLOWS_DIR)

# Two captures reuse the session label but are separated by more than a day.
_FIXTURE = """
INCLUDE PERFETTO MODULE dev.agentprof.captures;
INCLUDE PERFETTO MODULE dev.agentprof.models;
INCLUDE PERFETTO MODULE dev.agentprof.sessions;
INCLUDE PERFETTO MODULE dev.agentprof.tools;
INCLUDE PERFETTO MODULE dev.agentprof.context;
INCLUDE PERFETTO MODULE dev.agentprof.activity;
DROP TABLE dev_agentprof_capture_runs;
CREATE TABLE dev_agentprof_capture_runs(capture_id INTEGER, session TEXT, capture TEXT,
  recorded_id TEXT, harness TEXT, provider TEXT, model TEXT, session_labels TEXT,
  effort TEXT, turns INTEGER, responses INTEGER,
  tools INTEGER, incomplete INTEGER, start_ts INTEGER, end_ts INTEGER, duration_ms DOUBLE,
  input_tokens INTEGER, output_tokens INTEGER, peak_context INTEGER,
  context_window_tokens INTEGER, context_share DOUBLE);
INSERT INTO dev_agentprof_capture_runs VALUES
  (1,'reused','one','rec1','Pi','provider','model',NULL,'high',1,4,3,2,0,20000000,20,100,16,40,100,.4),
  (2,'reused','two','rec2','Codex','provider','model',NULL,'high',0,1,0,0,100000000000000,100000020000000,20,NULL,NULL,NULL,NULL,NULL);
DROP TABLE dev_agentprof_slices;
CREATE TABLE dev_agentprof_slices(id INTEGER, parent_id INTEGER, capture_id INTEGER,
  session TEXT, capture TEXT, ts INTEGER, dur INTEGER, incomplete INTEGER, kind TEXT,
  name TEXT, category TEXT, arg_set_id INTEGER, track_id INTEGER, track_name TEXT, upid INTEGER, utid INTEGER);
INSERT INTO dev_agentprof_slices VALUES
  (1,NULL,1,'reused','one',0,20000000,0,'prompt','prompt','pi.agent',NULL,1,'Agent',1,1),
  (2,1,1,'reused','one',1000000,5000000,0,'assistant-message','response','pi.llm',NULL,1,'Responses',1,NULL),
  (3,1,1,'reused','one',6000000,4000000,0,'tool-execution','read','pi.tools',NULL,1,'Tools',1,NULL),
  (4,1,1,'reused','one',8000000,7000000,0,'tool-execution','read','pi.tools',NULL,1,'Tools',1,NULL),
  (5,1,1,'reused','one',9000000,3000000,0,'assistant-message','response','pi.llm',NULL,1,'Responses',1,NULL),
  (6,1,1,'reused','one',18000000,2000000,1,'assistant-message','response','pi.llm',NULL,1,'Responses',1,NULL),
  (7,1,1,'reused','one',17000000,0,0,'assistant-message','completion','pi.llm',NULL,1,'Responses',1,NULL),
  (8,1,1,'reused','one',18000000,-1,1,'tool-execution','unfinished','pi.tools',NULL,1,'Tools',1,NULL),
  (9,1,1,'reused','one',0,5000000,0,'turn','native-iteration','pi.agent',NULL,1,'Agent',1,1),
  (10,NULL,2,'reused','two',100000010000000,0,0,'assistant-message','completion','codex.llm',NULL,2,'Responses',2,NULL);
DROP TABLE dev_agentprof_messages;
CREATE TABLE dev_agentprof_messages(id INTEGER, capture_id INTEGER, arg_set_id INTEGER,
  provider TEXT, model TEXT, timing TEXT, message_start_ts INTEGER, message_ns INTEGER,
  first_ns INTEGER, input_tokens INTEGER, prompt_tokens INTEGER, output_tokens INTEGER,
  cache_read_tokens INTEGER, incomplete INTEGER,
  cache_write_tokens INTEGER DEFAULT NULL,
  cost_usd DOUBLE DEFAULT NULL, cost_input_usd DOUBLE DEFAULT NULL,
  cost_output_usd DOUBLE DEFAULT NULL, cost_cache_read_usd DOUBLE DEFAULT NULL,
  cost_cache_write_usd DOUBLE DEFAULT NULL);
INSERT INTO dev_agentprof_messages(id, capture_id, arg_set_id, provider, model, timing,
  message_start_ts, message_ns, first_ns, input_tokens, prompt_tokens, output_tokens,
  cache_read_tokens, incomplete) VALUES
  (2,1,NULL,'provider','model','recorded-span',1000000,5000000,1000000,10,10,5,0,0),
  (5,1,NULL,'provider','model','recorded-span',9000000,3000000,NULL,10,10,0,NULL,0),
  (6,1,NULL,'provider','model','recorded-span',18000000,2000000,1000000,10,10,4,NULL,1),
  (7,1,NULL,'provider','model','recorded-span',17000000,NULL,NULL,10,10,7,NULL,0),
  (10,2,NULL,'provider','model','recorded-span',100000010000000,NULL,NULL,NULL,NULL,NULL,NULL,0);
"""


@unittest.skipUnless(BINARY, "set PERFETTO_TRACE_PROCESSOR to a local Trace Processor")
class SkillsSqlTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.empty = Path(temporary.name) / "empty.json"
        self.empty.write_text('{"traceEvents": []}')

    def query(self, sql, trace=None):
        result = subprocess.run([BINARY, "query", "--add-sql-package", PACKAGE_ARG,
                                 "--add-sql-package", PYTORCH_PACKAGE_ARG, str(trace or self.empty)],
                                input=sql, text=True, capture_output=True, timeout=60)
        self.assertEqual(0, result.returncode, result.stderr[-4000:])
        return result.stdout

    def check(self, select_sql, condition, setup=_FIXTURE):
        out = self.query(setup + f"\nWITH result AS ({select_sql})\n"
                         f"SELECT CASE WHEN {condition} THEN 'SKILLS_OK' ELSE 'FAILED' END AS result;")
        self.assertIn("SKILLS_OK", out, out)

    def test_inference_launch_flows_on_real_sglang_trace(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
          SELECT CASE WHEN (SELECT count(*) FROM dev_agentprof_inference_calls
                            WHERE match_status = 'unmatched') = 5
            AND (SELECT count(stage) FROM dev_agentprof_stage_kernels) = 3177
            AND count(DISTINCT message_id) = 1
            AND count(DISTINCT CASE WHEN stage = 'EXTEND' THEN step_id END) = 1
            AND count(DISTINCT CASE WHEN stage = 'DECODE' THEN step_id END) = 2
            AND count(*) = 3211
            AND count(DISTINCT kernel_id) = count(*) AND count(DISTINCT launch_id) = 352
            AND sum(k.ts > s.ts + s.dur) > 0 THEN 'SKILLS_OK' ELSE 'FAILED' END
          FROM dev_agentprof_inference_calls AS c
          JOIN dev_agentprof_inference_steps USING (file_id, rid)
          JOIN dev_agentprof_inference_kernels AS k USING (step_id)
          JOIN slice AS s ON s.id = k.step_id
          WHERE match_status = 'request_id' AND batch_size = 1;
        """, ROOT / 'examples/glimmer/glimmer-all-traces.tar')
        self.assertIn('SKILLS_OK', out, out)

    def test_stage_replay_identity_and_graph_inventory(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
          WITH replays AS (
            SELECT * FROM dev_agentprof_stage_replays
          ), nodes AS (
            SELECT * FROM dev_agentprof_graph_nodes WHERE node_type = 'kernel' AND
              (file_id, graph_key) IN (SELECT file_id, graph_key FROM replays)
          )
          SELECT CASE WHEN (SELECT count(DISTINCT replay_id) FROM replays) = 4
            AND (SELECT count(DISTINCT launch_id) FROM replays) = 4
            AND (SELECT count(*) FROM replays WHERE gpu_slices = 785 AND distinct_nodes = 785) = 4
            AND (SELECT count(DISTINCT kernel_id) FROM dev_agentprof_stage_kernels) = 3192
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels
                 WHERE attribution_gap = 'unresolved_graph_node') = 3140
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels
                 WHERE attribution_gap = 'missing_stage_scope') = 52
            AND (SELECT sum(kernel_count) FROM dev_agentprof_step_stages WHERE stage = 'Unattributed') = 3192
            AND (SELECT count(*) FROM dev_agentprof_stage_scopes WHERE step_id IS NULL AND op = 'sampler') = 4
            AND sum(stage = 'attention') = 288 AND sum(stage = 'dense_ffn') = 96
            AND sum(stage = 'lm_head') = 3 AND sum(stage IS NULL) = 397
            THEN 'STAGES_OK' ELSE 'FAILED' END FROM nodes;
        """, ROOT / 'examples/sglang/TP-0.pftrace')
        self.assertIn('STAGES_OK', out, out)

    def test_replayed_kernels_have_the_stage_of_their_graph_node(self):
        out = self.query("""
          -- Add the node IDs that the recording's SGLang didn't save yet, and a
          -- segment that wasn't replayed.
          CREATE TEMP TABLE metadata AS
          WITH nodes AS (
            SELECT g.key, n.value AS node, json_extract(n.value, '$.idx') AS idx
            FROM metadata m, json_each(m.str_value) g, json_each(g.value) n
            WHERE m.name = 'trace_attribute.sglang_graph_map'
          ), labeled AS (
            SELECT key, json_set(node, '$.node', idx) AS node FROM nodes
            UNION ALL
            SELECT key, json_set(node, '$.node', idx, '$.seg', 1, '$.stage', 'wrong') FROM nodes
          ), graphs AS (
            SELECT key, json_group_array(json(node)) AS nodes FROM labeled GROUP BY key
          )
          SELECT trace_id, machine_id, name,
            CASE WHEN name = 'trace_attribute.sglang_graph_map'
              THEN (SELECT json_group_object(key, json(nodes)) FROM graphs)
              ELSE str_value END AS str_value
          FROM metadata;
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
          SELECT CASE WHEN count(*) = 3192 AND count(DISTINCT kernel_id) = 3192
            AND sum(stage = 'attention') = 4 * 288 AND sum(stage = 'dense_ffn') = 4 * 96
            AND sum(stage = 'lm_head') = 4 * 3
            AND sum(attribution_gap = 'unresolved_graph_node') = 0
            AND sum(attribution_gap = 'missing_stage_scope') = 52 + 4 * (397 + 1)
            THEN 'STAGES_OK' ELSE 'FAILED' END FROM dev_agentprof_stage_kernels;
        """, ROOT / 'examples/sglang/TP-0.pftrace')
        self.assertIn('STAGES_OK', out, out)

    def test_eager_stage_cpu_self_and_shared_gpu_work(self):
        fixture = ROOT / 'artifacts/examples/sglang-eager-synthetic.pftrace'
        if not fixture.exists():
            self.skipTest('run npm run trace:fixture for synthetic SGLang scopes')
        out = self.query("""
          CREATE TEMP TABLE metadata(trace_id, machine_id, name, str_value);
          INSERT INTO metadata VALUES (0,0,'trace_attribute.sglang_steps',
            '[{"forward_id":1,"stage":"PREFILL","bs":2,"reqs":[{"rid":"a"},{"rid":"b"}]}]');
          CREATE TEMP TABLE flow AS SELECT r.id AS slice_out, g.id AS slice_in
          FROM slice r JOIN gpu_slice g ON g.ts = r.ts + 20000000
          WHERE r.category = 'cuda_runtime';
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
          SELECT CASE WHEN (SELECT count(*) FROM dev_agentprof_inference_steps) = 2
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels WHERE op = 'qkv' AND layer_id = 7) = 1
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels WHERE op = 'logits') = 1
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels WHERE attribution_gap IS NULL) = 2
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels
                 WHERE attribution_gap = 'missing_stage_scope') = 1
            AND count(*) = 3 AND sum(kernel_count) = 3 AND sum(summed_gpu_ns) = 3000000
            AND sum(stage = 'attention' AND cpu_annotation_ns = 5000000) = 1
            AND sum(stage = 'lm_head' AND cpu_annotation_ns = 3000000) = 1
            AND sum(stage = 'Unattributed' AND kernel_count = 1) = 1
            THEN 'STAGES_OK' ELSE 'FAILED' END FROM dev_agentprof_step_stages;
        """, fixture)
        self.assertIn('STAGES_OK', out, out)

    def test_operations_recorded_inside_a_kernel(self):
        fixture = ROOT / 'artifacts/examples/sglang-kernel-operations-synthetic.pftrace'
        if not fixture.exists():
            self.skipTest('run npm run trace:fixture for synthetic kernel operations')
        setup = """
          CREATE TEMP TABLE metadata(trace_id, machine_id, name, str_value);
          INSERT INTO metadata VALUES (0,0,'trace_attribute.sglang_steps',
            '[{"forward_id":1,"stage":"DECODE","bs":1,"reqs":[{"rid":"a"}]}]');
          CREATE TEMP TABLE flow AS SELECT r.id AS slice_out, g.id AS slice_in
          FROM slice r JOIN gpu_slice g ON g.ts = r.ts + 20000000
          WHERE r.category = 'cuda_runtime';
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
        """
        # Only the first kernel has operations: no kernel covers one launch, and two
        # launches claim the second kernel.
        out = self.query(setup + """
          SELECT CASE WHEN count(*) = 2 AND count(DISTINCT kernel_id) = 1
            AND max(kernel_id) = (SELECT kernel_id FROM dev_agentprof_stage_kernels ORDER BY ts LIMIT 1)
            AND sum(work_ns) = 800000 AND sum(wait_ns) = 100000
            AND (SELECT count(*) FROM dev_agentprof_kernel_operation_summary
                 WHERE op = 'qkv' AND operations = 1 AND wait_ns = 100000) = 1
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels) = 3
            AND (SELECT count(*) FROM dev_agentprof_stage_kernels
                 WHERE attribution_gap = 'in_kernel_events') = 1
            THEN 'STAGES_OK' ELSE 'FAILED' END FROM dev_agentprof_kernel_operations;
        """, fixture)
        self.assertIn('STAGES_OK', out, out)
        # Worker times: the wait until the last one is done comes from uneven work, and
        # what follows from the handoff. Launches without a kernel have no workers.
        out = self.query(setup + """
          INCLUDE PERFETTO MODULE dev.agentprof.kernel_workers;
          SELECT CASE WHEN count(*) = 4 AND count(DISTINCT worker) = 2
            AND sum(worker = 'CU #0' AND op = 'qkv' AND layer_id = 3 AND work_ns = 200000
                    AND uneven_wait_ns = 200000 AND handoff_wait_ns = 10000) = 1
            AND sum(worker = 'CU #1' AND op = 'qkv' AND work_ns = 300000
                    AND uneven_wait_ns = 100000 AND handoff_wait_ns = 15000) = 1
            AND sum(worker = 'CU #0' AND op = 'up' AND uneven_wait_ns + handoff_wait_ns = 0) = 1
            AND sum(worker = 'CU #1' AND op = 'up' AND uneven_wait_ns = 100000
                    AND handoff_wait_ns = 0) = 1
            AND (SELECT count(*) FROM dev_agentprof_kernel_operation_waits
                 WHERE op = 'qkv' AND recorded_workers = 2 AND workers = 4
                   AND effective_workers = 3.0 AND busiest_worker = 'CU #1'
                   AND min_work_ns = 200000 AND max_work_ns = 300000
                   AND uneven_wait_ns = 150000 AND handoff_wait_ns = 12500) = 1
            AND (SELECT count(*) FROM dev_agentprof_kernel_operation_workers w
                 JOIN slice s ON s.id = w.longest_slice_id AND s.dur = w.work_ns) = 4
            AND (SELECT count(*) FROM dev_agentprof_kernel_workers
                 WHERE worker = 'CU #0' AND operations = 2 AND work_ns = 782000) = 1
            THEN 'WORKERS_OK' ELSE 'FAILED' END FROM dev_agentprof_kernel_worker_operations;
        """, fixture)
        self.assertIn('WORKERS_OK', out, out)
        # Work, waiting and the rest add up to the duration of the kernel.
        out = self.query(setup + """
          WITH rows AS (
            SELECT e.* FROM dev_agentprof_step_evidence e
            WHERE kernel_id = (SELECT max(kernel_id) FROM dev_agentprof_kernel_operations)
          )
          SELECT CASE WHEN count(*) = 4 AND sum(gpu_ns) = 1000000 AND sum(kernels) = 1
            AND sum(stage = 'attention' AND op = 'qkv' AND layer_id = 3 AND gpu_ns = 300000) = 1
            AND sum(stage = 'dense_ffn' AND op = 'up' AND gpu_ns = 500000) = 1
            AND sum(stage = 'waiting' AND op = 'after qkv' AND gpu_ns = 100000) = 1
            AND sum(stage = 'Unattributed' AND gap = 'in_kernel_events' AND gpu_ns = 100000
                    AND event_id = kernel_id) = 1
            AND sum(stage != 'Unattributed' AND event_id IN (
              SELECT slice_id FROM dev_agentprof_kernel_operations)) = 3
            AND (SELECT sum(summed_gpu_ns) FROM dev_agentprof_step_stages) = 3000000
            AND (SELECT sum(stage = 'attention' AND kernel_count = 1)
                 FROM dev_agentprof_step_stages) = 1
            THEN 'STAGES_OK' ELSE 'FAILED' END FROM rows;
        """, fixture)
        self.assertIn('STAGES_OK', out, out)

    def test_stage_data_absent(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_stages;
          SELECT CASE WHEN count(*) = 0 THEN 'STAGES_OK' ELSE 'FAILED' END
          FROM dev_agentprof_step_stages;
        """)
        self.assertIn('STAGES_OK', out, out)

    def test_inference_shared_steps_and_ambiguous_ids(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.models;
          DROP TABLE dev_agentprof_messages;
          CREATE TABLE dev_agentprof_messages(id, capture_id, session, model, request_id, response_id, prompt_tokens, cache_read_tokens);
          INSERT INTO dev_agentprof_messages VALUES
            (1,1,'s','m','a',NULL,NULL,NULL), (2,1,'s','m',NULL,'b-response',NULL,NULL),
            (3,1,'s','m','a','conflict',NULL,NULL), (4,1,'s','m','reused',NULL,NULL,NULL),
            (5,1,'s','m',NULL,NULL,NULL,NULL);
          CREATE TEMP TABLE metadata(trace_id, machine_id, name, str_value);
          INSERT INTO metadata VALUES
            (1,0,'trace_attribute.sglang_requests',
             '[{"rid":"ra","request_id":"a","response_id":"a-response"},
               {"rid":"rb","response_id":"b-response"},{"rid":"rc","request_id":"reused"}]'),
            (2,0,'trace_attribute.sglang_requests','[{"rid":"rc","request_id":"reused"}]'),
            (1,0,'trace_attribute.sglang_steps',
             '[{"forward_id":7,"bs":2,"reqs":[{"rid":"ra","n_q":2},{"rid":"rb","n_q":3}]}]'),
            (2,0,'trace_attribute.sglang_steps','not JSON');
          INCLUDE PERFETTO MODULE dev.agentprof.inference;
          SELECT CASE WHEN count(*) = 5 AND sum(match_status = 'unmatched') = 2
            AND sum(match_status = 'ambiguous' AND c.rid IS NULL) = 1
            AND sum(match_status = 'response_id') = 1 AND sum(query_tokens) = 5
            AND sum(batch_size = 2) = 2 AND count(step_id) = 0
            THEN 'SKILLS_OK' ELSE 'FAILED' END
          FROM dev_agentprof_inference_calls c LEFT JOIN dev_agentprof_inference_steps USING (file_id, rid);
        """)
        self.assertIn('SKILLS_OK', out, out)

    def test_all_workflow_queries_on_empty_trace_and_repeat_includes(self):
        self.assertGreaterEqual(len(WORKFLOW_QUERIES), 10)
        out = self.query(
            "INCLUDE PERFETTO MODULE dev.agentprof.captures;\n"
            "INCLUDE PERFETTO MODULE dev.agentprof.captures;\n"
            "INCLUDE PERFETTO MODULE dev.agentprof.turns;\n"
            "INCLUDE PERFETTO MODULE dev.agentprof.turns;\n"
            "SELECT CASE WHEN COUNT(*) = 0 THEN 'SKILLS_OK' ELSE 'FAILED' END AS result "
            "FROM dev_agentprof_capture_runs;"
        )
        self.assertIn("SKILLS_OK", out, out[-1000:])
        for name, sql in WORKFLOW_QUERIES:
            with self.subTest(query=name):
                self.query(sql)

    def test_all_workflow_queries_on_four_reviewed_harness_recordings(self):
        for harness in ("pi", "claude", "codex", "muse"):
            source = ROOT / "examples" / ("pi-opus-5" if harness == "pi" else f"{harness}-coding")
            manifest = json.loads((source / "recording.json").read_text())
            files = manifest["bundledFiles"] if harness == "pi" else [manifest["bundledFile"]]
            for name in files:
                path = source / name
                self.assertTrue(path.is_file(), f"missing reviewed recording: {path}")
                for qname, sql in WORKFLOW_QUERIES:
                    with self.subTest(harness=harness, recording=name, query=qname):
                        self.query(sql, path)

    def test_occupancy_is_capture_scoped_and_unions_overlapping_tools(self):
        self.check("SELECT * FROM dev_agentprof_capture_occupancy", """
          (SELECT COUNT(*) FROM result) = 2 AND
          (SELECT MAX(observed_extent_ms) FROM result) = 20 AND
          (SELECT model_only_ms FROM result WHERE capture_id=1) = 5 AND
          (SELECT tool_only_ms FROM result WHERE capture_id=1) = 6 AND
          (SELECT overlap_ms FROM result WHERE capture_id=1) = 3 AND
          (SELECT unattributed_ms FROM result WHERE capture_id=1) = 6 AND
          (SELECT parallel_tool_ms FROM result WHERE capture_id=1) = 2 AND
          (SELECT peak_tools FROM result WHERE capture_id=1) = 2
        """)

    def test_scope_filter_does_not_merge_reused_session_ids(self):
        self.check(
            "SELECT * FROM dev_agentprof_capture_occupancy WHERE capture_id = 2",
            "(SELECT COUNT(*) FROM result)=1 AND (SELECT capture_id FROM result)=2",
        )

    def test_missing_duration_is_not_zero_and_zero_tokens_are_known(self):
        self.check("SELECT * FROM dev_agentprof_model_cohorts", """
          (SELECT duration_samples FROM result WHERE capture_id=1) = 2 AND
          (SELECT median_ms FROM result WHERE capture_id=1) = 4 AND
          (SELECT p95_ms FROM result WHERE capture_id=1) = 5 AND
          (SELECT first_content_samples FROM result WHERE capture_id=1) = 1 AND
          (SELECT output_samples FROM result WHERE capture_id=1) = 4 AND
          (SELECT throughput_samples FROM result WHERE capture_id=1) = 2 AND
          (SELECT output_tokens_per_s FROM result WHERE capture_id=1) = 625 AND
          (SELECT duration_samples FROM result WHERE capture_id=2) = 0 AND
          (SELECT throughput_samples FROM result WHERE capture_id=2) = 0 AND
          (SELECT output_tokens_per_s FROM result WHERE capture_id=2) IS NULL
        """)

    def test_turns_are_prompts_not_native_iterations(self):
        turns_sql = "INCLUDE PERFETTO MODULE dev.agentprof.turns;\n"
        self.check("""
          SELECT
            prompt_id,
            (display_end_ts - start_ts) / 1e6 AS observed_extent_ms,
            models_only_ns / 1e6 AS model_only_ms,
            overlap_ns / 1e6 AS overlap_ms,
            model_calls AS responses,
            unknown_models,
            unknown_tools
          FROM dev_agentprof_turns
        """, """
          (SELECT COUNT(*) FROM result) = 1 AND
          (SELECT observed_extent_ms FROM result) = 20 AND
          (SELECT model_only_ms FROM result) = 5 AND
          (SELECT overlap_ms FROM result) = 3 AND
          (SELECT responses FROM result) = 4 AND
          (SELECT unknown_models FROM result) = 2 AND
          (SELECT unknown_tools FROM result) = 1
        """, _FIXTURE + turns_sql)

    def test_incomplete_prompt_does_not_extend_to_capture_end(self):
        additions = """
          UPDATE dev_agentprof_capture_runs SET end_ts=1000000000 WHERE capture_id=1;
          INSERT INTO dev_agentprof_slices VALUES
            (20,NULL,1,'reused','one',25000000,-1,1,'prompt','prompt','pi.agent',NULL,1,'Agent',1,1),
            (21,20,1,'reused','one',26000000,-1,1,'tool-execution','unfinished','pi.tools',NULL,1,'Tools',1,NULL);
          INCLUDE PERFETTO MODULE dev.agentprof.turns;
        """
        self.check("""
          SELECT
            prompt_id,
            incomplete,
            (display_end_ts - start_ts) / 1e6 AS observed_extent_ms,
            unknown_tools
          FROM dev_agentprof_turns
        """, """
          (SELECT observed_extent_ms FROM result WHERE prompt_id=20)=1 AND
          (SELECT incomplete FROM result WHERE prompt_id=20)=1 AND
          (SELECT unknown_tools FROM result WHERE prompt_id=20)=1
        """, _FIXTURE + additions)

    def test_delegation_hierarchy_resolves_descendants(self):
        additions = """
          INSERT INTO dev_agentprof_capture_runs
            SELECT 3,'child','three','rec3',harness,provider,model,session_labels,effort,0,0,0,0,start_ts,end_ts,
              duration_ms,NULL,NULL,NULL,NULL,NULL FROM dev_agentprof_capture_runs WHERE capture_id=2;
          DROP TABLE dev_agentprof_capture_hierarchy;
          CREATE TABLE dev_agentprof_capture_hierarchy(capture_id INTEGER, root_capture_id INTEGER,
            parent_capture_id INTEGER, is_subagent INTEGER);
          INSERT INTO dev_agentprof_capture_hierarchy VALUES (1,1,NULL,0),(2,1,1,1),(3,1,2,1);
        """
        self.check("""
          WITH RECURSIVE selected(capture_id) AS (
            SELECT 2
            UNION
            SELECT h.capture_id FROM dev_agentprof_capture_hierarchy AS h
            JOIN selected AS s ON h.parent_capture_id = s.capture_id
          )
          SELECT * FROM dev_agentprof_delegation WHERE capture_id IN (SELECT capture_id FROM selected)
        """, """
          (SELECT COUNT(*) FROM result)=2 AND
          (SELECT COUNT(*) FROM result WHERE capture_id=1)=0 AND
          (SELECT COUNT(*) FROM result WHERE capture_id=3)=1
        """, _FIXTURE + additions)

    def test_profile_views_roll_up_captures_once(self):
        # Capture 1 holds two sessions, so the hierarchy lists it twice.
        self.check("""
          SELECT
            (SELECT group_concat(root_capture_id || ':' || responses) FROM dev_agentprof_profile_models) AS models,
            (SELECT group_concat(root_capture_id || ':' || turns || ':' || responses || ':' || tools)
             FROM dev_agentprof_profile_summary) AS summary,
            (SELECT count(*) FROM dev_agentprof_profile_unassigned_totals) AS unassigned
        """, """
          (SELECT models FROM result) = '1:5' AND (SELECT summary FROM result) = '1:1:5:3'
          AND (SELECT unassigned FROM result) = 1
        """, _FIXTURE + """
          DROP TABLE dev_agentprof_capture_hierarchy;
          CREATE TABLE dev_agentprof_capture_hierarchy(capture_id INTEGER, root_capture_id INTEGER);
          INSERT INTO dev_agentprof_capture_hierarchy VALUES (1,1),(1,1),(2,1);
          INCLUDE PERFETTO MODULE dev.agentprof.turns;
        """)

    def test_profile_views_match_trace_views_for_a_single_profile(self):
        pairs = {
            "recording_summary": ("profile_summary", "sessions, subagents, single_model, turns, responses, "
                                  "scripts, tools, incomplete, unavailable_children, duration_ms, machines, clock_errors"),
            "activity_summary": ("profile_activity_summary", "tools_only_ms, models_only_ms, overlap_ms, "
                                 "scripts_only_ms, peak_tools, parallel_ms, tool_active_ms"),
            "tool_concurrency_bins": ("profile_tool_concurrency_bins", "n, offset_ms, tools"),
            "models": ("profile_models", "provider, model, responses, first_content_ms, duration_ms, prompt_tokens, prompt_samples, output_tokens"),
            "tools_overview": ("profile_tools", "tool, calls, work_ms, longest_ms, errors, outcomes, incomplete"),
            "turn_unassigned_totals": ("profile_unassigned_totals", "events, responses, tools"),
            "recording_health": ("profile_health", "metric_key, metric, value"),
        }
        for trace_view, (profile_view, columns) in pairs.items():
            a = f"SELECT {columns} FROM dev_agentprof_{trace_view}"
            b = f"SELECT {columns} FROM dev_agentprof_{profile_view}"
            out = self.query(f"""
              INCLUDE PERFETTO MODULE dev.agentprof.activity;
              INCLUDE PERFETTO MODULE dev.agentprof.turns;
              SELECT CASE WHEN (SELECT count(*) FROM ({a})) = (SELECT count(*) FROM ({b}))
                AND NOT EXISTS (SELECT * FROM ({a}) EXCEPT SELECT * FROM ({b}))
                THEN 'PROFILE_OK' ELSE 'FAILED' END AS result;
            """, ROOT / "examples/pi-codemode/codemode.pftrace")
            self.assertIn("PROFILE_OK", out, profile_view)

    def test_profile_turn_summary_and_system_process_groups(self):
        source = ROOT / "examples/harness-comparison"
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp) / "comparison.tar"
            with tarfile.open(bundle, "w") as tar:
                for name in ("pi-codemode.pftrace", "claude-code.pftrace", "comparison.system.pftrace"):
                    tar.add(source / name, arcname=name)
            out = self.query("""
              INCLUDE PERFETTO MODULE dev.agentprof.turns;
              INCLUDE PERFETTO MODULE dev.agentprof.system;
              SELECT CASE WHEN
                (SELECT COUNT(*) FROM dev_agentprof_profile_turn_summary) = 2
                AND (SELECT SUM(turns) FROM dev_agentprof_profile_turn_summary) = 2
                AND (SELECT SUM(root_turns) FROM dev_agentprof_profile_turn_summary) = 2
                AND (SELECT SUM(completed_turns) FROM dev_agentprof_profile_turn_summary) = 2
                AND (SELECT COUNT(*) FROM dev_agentprof_turns_with_prompts
                     WHERE is_subagent = 0 AND duration_ms > 0 AND root_capture_id IS NOT NULL) = 2
                AND (SELECT COUNT(*) FROM dev_agentprof_system_profile_summary
                     WHERE has_system_data = 1 AND total_cpu_ms > 0 AND wait_ms > 0) = 2
                AND (SELECT COUNT(*) FROM dev_agentprof_system_process_groups
                     WHERE process_group_key = 'descendant:node') = 2
              THEN 'COMPARE_SQL_OK' ELSE 'FAILED' END AS result;
            """, bundle)
        self.assertIn("COMPARE_SQL_OK", out, out)

    def test_inference_links_and_step_evidence_on_real_sglang_trace(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
          SELECT CASE WHEN
            (SELECT count(*) FROM dev_agentprof_linked_spans
             WHERE matched_responses = 1 AND recorded_steps = 3 AND accelerator > 0) = 1
            AND (SELECT count(*) FROM dev_agentprof_linked_spans) = 1
            AND (SELECT count(*) FROM dev_agentprof_message_inference
                 WHERE recorded_steps = 3 AND prefill_steps = 1 AND decode_steps = 2
                   AND span_ids IS NOT NULL) = 1
            AND (SELECT count(*) FROM dev_agentprof_message_steps WHERE step_id IS NOT NULL) = 3
            AND (SELECT count(DISTINCT step_id) FROM dev_agentprof_profile_steps) = 3
            AND (SELECT sum(kernels) FROM dev_agentprof_step_evidence WHERE kernel_id IS NOT NULL) = 3211
            AND (SELECT count(DISTINCT kernel_id) FROM dev_agentprof_step_evidence) = 3211
            AND (SELECT sum(summed_gpu_ns) FROM dev_agentprof_profile_steps)
              = (SELECT sum(gpu_ns) FROM dev_agentprof_step_evidence)
          THEN 'LINKS_OK' ELSE 'FAILED' END AS result;
        """, ROOT / 'examples/glimmer/glimmer-all-traces.tar')
        self.assertIn('LINKS_OK', out, out)

    def test_ui_modules_without_recorded_data(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
          INCLUDE PERFETTO MODULE dev.agentprof.turn_system;
          SELECT CASE WHEN
            (SELECT count(*) FROM dev_agentprof_linked_spans)
            + (SELECT count(*) FROM dev_agentprof_message_inference)
            + (SELECT count(*) FROM dev_agentprof_profile_steps)
            + (SELECT count(*) FROM dev_agentprof_step_evidence)
            + (SELECT count(*) FROM dev_agentprof_turn_system_activity(NULL, 200))
            + (SELECT count(*) FROM dev_agentprof_workspace_tracks)
            + (SELECT count(*) FROM dev_agentprof_response_phases) = 0
          THEN 'EMPTY_OK' ELSE 'FAILED' END AS result;
        """)
        self.assertIn('EMPTY_OK', out, out)

    def test_prompt_tokens_on_real_harness_recordings(self):
        cases = [
            ("examples/claude-coding/coding.pftrace", 49614, 4, 38925, "recorded"),
            ("examples/glimmer/glimmer-all-traces.tar", 19891, 6, 17030, "recorded"),
            ("examples/pi-opus-5/workflow-parent.pftrace", 44796, 7, 33688, "recorded"),
            ("examples/codex-coding/coding.pftrace", 45512, 3, 38592, "recorded"),
            ("examples/muse-coding/coding.pftrace", 196973, 5, 154960, "harness_inclusive"),
            ("examples/antigravity-coding/coding.pftrace", 62170, 4, 40868, "recorded"),
        ]
        for trace_rel, expected_prompt, expected_samples, expected_cache, expected_basis in cases:
            with self.subTest(trace=trace_rel):
                out = self.query(f"""
                  INCLUDE PERFETTO MODULE dev.agentprof.sessions;
                  SELECT CASE WHEN
                    (SELECT SUM(prompt_tokens) FROM dev_agentprof_responses) = {expected_prompt}
                    AND (SELECT COUNT(prompt_tokens) FROM dev_agentprof_responses) = {expected_samples}
                    AND (SELECT COUNT(DISTINCT prompt_tokens_basis) FROM dev_agentprof_responses) = 1
                    AND (SELECT MIN(prompt_tokens_basis) FROM dev_agentprof_responses) = '{expected_basis}'
                    AND (SELECT SUM(prompt_tokens) FROM dev_agentprof_models) = {expected_prompt}
                    AND (SELECT SUM(prompt_samples) FROM dev_agentprof_models) = {expected_samples}
                    AND (SELECT SUM(prompt_tokens) FROM dev_agentprof_root_sessions) = {expected_prompt}
                    AND (SELECT SUM(cache_read_tokens) FROM dev_agentprof_root_sessions) = {expected_cache}
                    AND (SELECT SUM(prompt_tokens) FROM dev_agentprof_session_details) = {expected_prompt}
                  THEN 'PROMPT_OK' ELSE 'FAILED' END AS result;
                """, ROOT / trace_rel)
                self.assertIn("PROMPT_OK", out, out)

    def test_context_cache_on_real_harness_recordings(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 4
            AND (SELECT COALESCE(SUM(lost_tokens), 0) FROM dev_agentprof_context_cache) = 0
            AND (SELECT COUNT(*) FROM dev_agentprof_context_cache WHERE cache_loss_cause IS NOT NULL) = 0
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 0
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/claude-coding/coding.pftrace")
        self.assertIn("CACHE_OK", out, out)

        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 6
            AND (SELECT COALESCE(SUM(lost_tokens), 0) FROM dev_agentprof_context_cache) = 0
            AND (SELECT COUNT(*) FROM dev_agentprof_context_cache WHERE cache_loss_cause IS NOT NULL) = 0
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 6
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/glimmer/glimmer-all-traces.tar")
        self.assertIn("CACHE_OK", out, out)

        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 5
            AND (SELECT MAX(raw_cache_gap) FROM dev_agentprof_context_cache) = 111
            AND (SELECT COALESCE(SUM(lost_tokens), 0) FROM dev_agentprof_context_cache) = 0
            AND (SELECT COUNT(*) FROM dev_agentprof_context_cache WHERE cache_loss_cause IS NOT NULL) = 0
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 5
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/muse-coding/coding.pftrace")
        self.assertIn("CACHE_OK", out, out)

        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 3
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 3
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/codex-coding/coding.pftrace")
        self.assertIn("CACHE_OK", out, out)

        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 7
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 7
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/pi-opus-5/workflow-parent.pftrace")
        self.assertIn("CACHE_OK", out, out)

        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.context;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_context_cache) = 3
            AND (SELECT COUNT(*) FROM dev_agentprof_context_cache
                 WHERE cache_loss_cause IS NULL AND lost_tokens IS NULL) = 1
            AND (SELECT COUNT(*) FROM dev_agentprof_context_cache
                 WHERE cache_loss_cause IS NULL AND lost_tokens = 0) = 2
            AND (SELECT COUNT(linked_response_id) FROM dev_agentprof_context_observations) = 3
          THEN 'CACHE_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/harness-comparison/pi-codemode.pftrace")
        self.assertIn("CACHE_OK", out, out)

    def test_sglang_kv_cache_and_batch_totals_on_glimmer(self):
        out = self.query("""
          INCLUDE PERFETTO MODULE dev.agentprof.inference_profile;
          SELECT CASE WHEN
            (SELECT COUNT(*) FROM dev_agentprof_message_inference) = 1
            AND (SELECT COUNT(*) FROM dev_agentprof_message_inference WHERE kv_cache_source = 'sglang_request') = 1
            AND (SELECT SUM(kv_cached_tokens) FROM dev_agentprof_message_inference) = 1940
            AND (SELECT COUNT(*) FROM dev_agentprof_profile_step_totals WHERE stage = 'EXTEND' AND prior_kv_tokens IS NOT NULL) = 1
            AND (SELECT COUNT(*) FROM dev_agentprof_profile_step_totals WHERE stage = 'DECODE' AND prior_kv_tokens IS NULL) = 2
            AND (SELECT SUM(prior_kv_tokens) FROM dev_agentprof_profile_step_totals WHERE stage = 'EXTEND') = 1940
            AND (SELECT COUNT(*) FROM dev_agentprof_profile_step_totals WHERE batch_reqs = 1 AND batch_query_tokens = query_tokens AND batch_kv_tokens = kv_tokens) = 3
            AND (
              SELECT group_concat(component, ',') FROM (
                SELECT component FROM dev_agentprof_profile_steps
                WHERE forward_id = 5497 AND component != 'Unattributed'
                ORDER BY first_ts
              )
            ) = 'embedding,attention,dense_ffn,lm_head'
          THEN 'SGLANG_OK' ELSE 'FAILED' END AS result;
        """, ROOT / "examples/glimmer/glimmer-all-traces.tar")
        self.assertIn("SGLANG_OK", out, out)

    def test_prompt_and_tool_payloads_are_not_materialized_on_base_tables(self):
        for directory in ("pi-opus-5", "claude-coding", "muse-coding", "antigravity-coding"):
            source = ROOT / "examples" / directory
            manifest = json.loads((source / "recording.json").read_text())
            name = manifest["bundledFiles"][0] if directory == "pi-opus-5" else manifest["bundledFile"]
            with self.subTest(harness=directory):
                out = self.query("""
                  INCLUDE PERFETTO MODULE dev.agentprof.tools;
                  INCLUDE PERFETTO MODULE dev.agentprof.turns;
                  INCLUDE PERFETTO MODULE dev.agentprof.context;
                  SELECT CASE WHEN
                    (SELECT COUNT(*) FROM dev_agentprof_tool_calls) > 0 AND
                    (SELECT COUNT(*) FROM pragma_table_info('dev_agentprof_tool_calls') WHERE name IN ('arguments', 'intent')) = 0 AND
                    (SELECT COUNT(*) FROM pragma_table_info('dev_agentprof_turns') WHERE name = 'prompt_text') = 0 AND
                    (SELECT COUNT(*) FROM pragma_table_info('dev_agentprof_context_changes') WHERE name = 'label') = 0
                  THEN 'SKILLS_OK' ELSE 'FAILED' END AS result;
                """, source / name)
                self.assertIn("SKILLS_OK", out)


class ModuleStructureTest(unittest.TestCase):
    def test_each_workflow_has_sql_for_the_host_to_run(self):
        for directory in (WORKFLOWS_DIR, PYTORCH_WORKFLOWS_DIR):
            for page in sorted(directory.glob("*.md")):
                with self.subTest(page=page.name):
                    text = page.read_text()
                    self.assertNotRegex(text, r"trace_processor\s+(?:query|server)\b")
                    # Setting up sharing doesn't look at a recording.
                    if page.name != "set_up_google_drive.md":
                        self.assertRegex(text, _QUERY_BLOCK_RE)

    def test_turns_module_preserves_index_hints(self):
        turns_sql = (STDLIB_PKG_DIR / "turns.sql").read_text()
        hints = re.findall(r"\bINDEXED BY (\w+)", turns_sql)
        self.assertGreaterEqual(len(hints), 4)

    def test_recordings_execute_each_workflow_query_in_its_own_cli_call(self):
        case = SkillsSqlTest("test_all_workflow_queries_on_four_reviewed_harness_recordings")
        with patch.object(case, "query", return_value="") as query:
            case.test_all_workflow_queries_on_four_reviewed_harness_recordings()
        self.assertEqual(7 * len(WORKFLOW_QUERIES), query.call_count)
        for calls in (query.call_args_list[i:i + len(WORKFLOW_QUERIES)]
                      for i in range(0, query.call_count, len(WORKFLOW_QUERIES))):
            self.assertEqual([sql for _, sql in WORKFLOW_QUERIES],
                             [call.args[0] for call in calls])


class SqlViewSemanticsTest(unittest.TestCase):
    def test_prompt_tokens_normalization_edge_cases(self):
        models_sql = (STDLIB_PKG_DIR / "models.sql").read_text()
        body = "\n".join(
            line for line in models_sql.splitlines()
            if not line.strip().startswith("INCLUDE PERFETTO MODULE")
        )
        body = body.replace("CREATE PERFETTO TABLE", "CREATE TABLE")
        body = body.replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        arg_sets = {
            # Capture 1: explicit debug.prompt_tokens wins even on unknown harness.
            1: {"debug.model": "m1", "debug.provider": "p", "debug.input_tokens": 50,
                "debug.cache_read_tokens": 10, "debug.prompt_tokens": 1234, "debug.query_source": "main"},
            # Capture 2: unknown harness, cache_read <= input -> NULL.
            2: {"debug.model": "m2", "debug.provider": "p", "debug.input_tokens": 1000,
                "debug.cache_read_tokens": 400},
            # Capture 2: unknown harness, cache_read > input -> inferred_exclusive.
            3: {"debug.model": "m2", "debug.provider": "p", "debug.input_tokens": 10,
                "debug.cache_read_tokens": 900, "debug.cache_write_tokens": 50},
            # Capture 3: mixed harnesses ('pi' + 'codex') -> treated as unknown (NULL when cache_read <= input).
            4: {"debug.model": "m3", "debug.provider": "p", "debug.input_tokens": 500,
                "debug.cache_read_tokens": 100},
            # Capture 4: claude-code with extra 'Not recorded' config row -> harness_exclusive.
            5: {"debug.model": "m4", "debug.provider": "anthropic", "debug.input_tokens": 5,
                "debug.cache_read_tokens": 15747, "debug.cache_write_tokens": 622},
            # Capture 5: codex -> harness_inclusive.
            6: {"debug.model": "m5", "debug.provider": "openai", "debug.input_tokens": 13399,
                "debug.cache_read_tokens": 12699, "debug.cache_write_tokens": 697},
            # Capture 6: antigravity -> harness_exclusive.
            7: {"debug.model": "gemini-helium-low", "debug.provider": "google", "debug.input_tokens": 2380,
                "debug.cache_read_tokens": 9421},
        }
        with sqlite3.connect(":memory:") as db:
            db.create_function("EXTRACT_ARG", 2, lambda arg_set_id, key: arg_sets.get(arg_set_id, {}).get(key))
            db.executescript("""
              CREATE TABLE dev_agentprof_configuration(capture_id INTEGER, harness TEXT);
              INSERT INTO dev_agentprof_configuration VALUES
                (1, 'custom'), (2, 'custom'), (3, 'pi'), (3, 'codex'),
                (4, 'claude-code'), (4, 'Not recorded'), (5, 'codex'), (6, 'antigravity');
              CREATE TABLE dev_agentprof_slices(id INTEGER, track_id INTEGER, capture_id INTEGER,
                session TEXT, ts INTEGER, dur INTEGER, name TEXT, kind TEXT, incomplete INTEGER, arg_set_id INTEGER);
              INSERT INTO dev_agentprof_slices VALUES
                (1, 1, 1, 's1', 100, 200, 'response', 'assistant-message', 0, 1),
                (2, 2, 2, 's2', 100, 200, 'response', 'assistant-message', 0, 2),
                (3, 2, 2, 's2', 400, 200, 'response', 'assistant-message', 0, 3),
                (4, 3, 3, 's3', 100, 200, 'response', 'assistant-message', 0, 4),
                (5, 4, 4, 's4', 100, 200, 'response', 'assistant-message', 0, 5),
                (6, 5, 5, 's5', 100, 200, 'response', 'assistant-message', 0, 6),
                (7, 6, 6, 's6', 100, 200, 'response', 'assistant-message', 0, 7);
            """ + body)
            db.row_factory = sqlite3.Row
            by_id = {row["id"]: dict(row) for row in db.execute("SELECT * FROM dev_agentprof_responses")}
            self.assertEqual((1234, "recorded", "main"),
                             (by_id[1]["prompt_tokens"], by_id[1]["prompt_tokens_basis"], by_id[1]["query_source"]))
            self.assertEqual((None, None), (by_id[2]["prompt_tokens"], by_id[2]["prompt_tokens_basis"]))
            self.assertEqual((960, "inferred_exclusive"), (by_id[3]["prompt_tokens"], by_id[3]["prompt_tokens_basis"]))
            self.assertEqual((None, None), (by_id[4]["prompt_tokens"], by_id[4]["prompt_tokens_basis"]))
            self.assertEqual((16374, "harness_exclusive"), (by_id[5]["prompt_tokens"], by_id[5]["prompt_tokens_basis"]))
            self.assertEqual((13399, "harness_inclusive"), (by_id[6]["prompt_tokens"], by_id[6]["prompt_tokens_basis"]))
            self.assertEqual((11801, "harness_exclusive"), (by_id[7]["prompt_tokens"], by_id[7]["prompt_tokens_basis"]))
            m2 = dict(db.execute("SELECT * FROM dev_agentprof_models WHERE model = 'm2'").fetchone())
            self.assertEqual((960, 1, 2), (m2["prompt_tokens"], m2["prompt_samples"], m2["responses"]))

    def test_cost_events_and_session_rollups(self):
        models_sql = (STDLIB_PKG_DIR / "models.sql").read_text()
        sessions_sql = (STDLIB_PKG_DIR / "sessions.sql").read_text()
        body = "\n".join(
            line for src in (models_sql, sessions_sql) for line in src.splitlines()
            if not line.strip().startswith("INCLUDE PERFETTO MODULE")
        )
        body = body.replace("CREATE PERFETTO TABLE", "CREATE TABLE")
        body = body.replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        arg_sets = {
            # Root capture (1): priced response + unpriced response + compaction + model-call.
            1: {"debug.provider": "anthropic", "debug.model": "claude-haiku", "debug.input_tokens": 100,
                "debug.output_tokens": 50, "debug.cache_read_tokens": 1000, "debug.cache_write_tokens": 200,
                "debug.cost_usd": 0.010, "debug.cost_input_usd": 0.001, "debug.cost_output_usd": 0.004,
                "debug.cost_cache_read_usd": 0.002, "debug.cost_cache_write_usd": 0.003},
            2: {"debug.provider": "anthropic", "debug.model": "claude-haiku", "debug.input_tokens": 50,
                "debug.output_tokens": 20},  # unpriced response: cost stays NULL, cost_samples = 1
            3: {"debug.provider": "anthropic", "debug.model": "claude-haiku",
                "debug.cost_usd": 0.005, "debug.cost_input_usd": 0.004, "debug.cost_output_usd": 0.001},
            4: {"debug.provider": "openai", "debug.model": "classifier",
                "debug.cost_usd": 0.002, "debug.cost_input_usd": 0.002, "debug.cost_output_usd": 0.0},
            # Subagent capture (2) of root 1: priced assistant response.
            5: {"debug.provider": "anthropic", "debug.model": "claude-haiku", "debug.parent_session": "s1",
                "debug.input_tokens": 200, "debug.output_tokens": 80,
                "debug.cost_usd": 0.020, "debug.cost_input_usd": 0.005, "debug.cost_output_usd": 0.015},
            # Independent unpriced root capture (3): all cost columns must stay NULL.
            6: {"debug.provider": "local", "debug.model": "glimmer", "debug.input_tokens": 500,
                "debug.output_tokens": 100},
        }
        with sqlite3.connect(":memory:") as db:
            db.create_function("EXTRACT_ARG", 2, lambda arg_set_id, key: arg_sets.get(arg_set_id, {}).get(key))
            db.executescript("""
              CREATE TABLE flow(id INTEGER, slice_out INTEGER, slice_in INTEGER);
              CREATE TABLE dev_agentprof_configuration(capture_id INTEGER, harness TEXT, provider TEXT,
                model TEXT, effort TEXT, context_window_tokens INTEGER);
              CREATE TABLE dev_agentprof_captures(capture_id INTEGER, label TEXT, session_id TEXT);
              CREATE TABLE dev_agentprof_capture_health(capture_id INTEGER, metric_key TEXT, metric TEXT, value DOUBLE);
              CREATE TABLE dev_agentprof_capture_runs(capture_id INTEGER, session TEXT, capture TEXT,
                recorded_id TEXT, harness TEXT, provider TEXT, model TEXT, effort TEXT, session_labels TEXT,
                start_ts INTEGER, end_ts INTEGER, duration_ms DOUBLE, turns INTEGER, responses INTEGER,
                tools INTEGER, incomplete INTEGER, input_tokens INTEGER, output_tokens INTEGER,
                peak_context INTEGER, context_window_tokens INTEGER, context_share DOUBLE);
              CREATE TABLE dev_agentprof_slices(id INTEGER, capture_id INTEGER, track_id INTEGER, upid INTEGER,
                utid INTEGER, session TEXT, capture TEXT, track_name TEXT, category TEXT, ts INTEGER,
                dur INTEGER, name TEXT, kind TEXT, incomplete INTEGER, arg_set_id INTEGER);
              INSERT INTO dev_agentprof_configuration VALUES
                (1, 'pi', 'anthropic', 'claude-haiku', 'high', 200000),
                (2, 'pi', 'anthropic', 'claude-haiku', 'high', 200000),
                (3, 'pi', 'local', 'glimmer', 'high', 128000);
              INSERT INTO dev_agentprof_captures VALUES (1, 'root', 's1'), (2, 'child', 's2'), (3, 'unpriced', 's3');
              INSERT INTO dev_agentprof_capture_runs VALUES
                (1, 's1', 'c1', 'r1', 'pi', 'anthropic', 'claude-haiku', 'high', '[]', 0, 1000, 1.0, 1, 2, 1, 0, 150, 70, 1300, 200000, 0.01),
                (2, 's2', 'c2', 'r2', 'pi', 'anthropic', 'claude-haiku', 'high', '[]', 200, 800, 0.6, 1, 1, 0, 0, 200, 80, 200, 200000, 0.001),
                (3, 's3', 'c3', 'r3', 'pi', 'local', 'glimmer', 'high', '[]', 2000, 3000, 1.0, 1, 1, 0, 0, 500, 100, 500, 128000, 0.004);
              INSERT INTO dev_agentprof_slices VALUES
                (1, 1, 10, 1, 1, 's1', 'c1', 'Responses', 'pi.llm', 100, 100, 'response', 'assistant-message', 0, 1),
                (2, 1, 10, 1, 1, 's1', 'c1', 'Responses', 'pi.llm', 300, 100, 'response', 'assistant-message', 0, 2),
                (3, 1, 11, 1, 1, 's1', 'c1', 'Compaction', 'pi.session', 500, 50, 'compact', 'compaction', 0, 3),
                (4, 1, 12, 1, 1, 's1', 'c1', 'Tools', 'pi.tools', 600, 20, 'models.classify', 'model-call', 0, 4),
                (5, 2, 20, 2, 2, 's2', 'c2', 'Responses', 'pi.llm', 250, 100, 'response', 'assistant-message', 0, 5),
                (6, 3, 30, 3, 3, 's3', 'c3', 'Responses', 'pi.llm', 2100, 100, 'response', 'assistant-message', 0, 6);
            """)
            db.executescript(body)
            db.row_factory = sqlite3.Row
            events = {r["id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_cost_events")}
            self.assertEqual({1, 3, 4, 5}, set(events.keys()))
            roots = {r["capture_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_root_sessions")}
            # Root 1 rolls up primary (0.010) + compaction (0.005) + model-call (0.002) + subagent (0.020) = 0.037.
            self.assertAlmostEqual(0.037, roots[1]["cost_usd"], places=9)
            self.assertAlmostEqual(0.007, roots[1]["auxiliary_cost_usd"], places=9)
            self.assertEqual(2, roots[1]["cost_samples"])  # 2 priced assistant responses (id 1 & 5) out of 3 total
            self.assertEqual(4, roots[1]["cost_event_count"])
            self.assertAlmostEqual(0.012, roots[1]["cost_input_usd"], places=9)
            self.assertAlmostEqual(0.020, roots[1]["cost_output_usd"], places=9)
            self.assertAlmostEqual(0.002, roots[1]["cost_cache_read_usd"], places=9)
            self.assertAlmostEqual(0.003, roots[1]["cost_cache_write_usd"], places=9)
            # Unpriced root 3 keeps cost NULL (never 0).
            self.assertIsNone(roots[3]["cost_usd"])
            self.assertIsNone(roots[3]["auxiliary_cost_usd"])
            self.assertEqual(0, roots[3]["cost_samples"])
            details = {r["capture_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_session_details")}
            self.assertAlmostEqual(0.017, details[1]["cost_usd"], places=9)
            self.assertAlmostEqual(0.020, details[2]["cost_usd"], places=9)
            self.assertIsNone(details[3]["cost_usd"])
            pmodels = {(r["root_capture_id"], r["model"]): dict(r)
                       for r in db.execute("SELECT * FROM dev_agentprof_profile_models")}
            self.assertAlmostEqual(0.030, pmodels[(1, "claude-haiku")]["cost_usd"], places=9)
            self.assertEqual(2, pmodels[(1, "claude-haiku")]["cost_samples"])
            self.assertIsNone(pmodels[(3, "glimmer")]["cost_usd"])

    def test_context_cache_causes_and_edge_cases(self):
        context_sql = (STDLIB_PKG_DIR / "context.sql").read_text()
        body = "\n".join(
            line for line in context_sql.splitlines()
            if not line.strip().startswith("INCLUDE PERFETTO MODULE")
        )
        body = body.replace("CREATE PERFETTO TABLE", "CREATE TABLE")
        body = body.replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        sec = 1_000_000_000

        def run_case(messages, slices=(), arg_sets=None, has_sglang=False, flows=()):
            arg_sets = arg_sets or {}
            with sqlite3.connect(":memory:") as db:
                db.create_function("EXTRACT_ARG", 2, lambda arg_set_id, key: arg_sets.get(arg_set_id, {}).get(key))
                db.executescript("""
                  CREATE TABLE metadata(name TEXT, str_value TEXT, int_value INTEGER);
                  CREATE TABLE args(arg_set_id INTEGER, key TEXT, int_value INTEGER, string_value TEXT);
                  CREATE TABLE flow(slice_out INTEGER, slice_in INTEGER);
                  CREATE TABLE counter(track_id INTEGER, ts INTEGER, value DOUBLE);
                  CREATE TABLE dev_agentprof_counter_tracks(id INTEGER, capture_id INTEGER, name TEXT);
                  CREATE TABLE dev_agentprof_tool_calls(id INTEGER, capture_id INTEGER, call_id TEXT, name TEXT, ts INTEGER);
                  CREATE TABLE dev_agentprof_capture_hierarchy(capture_id INTEGER, root_capture_id INTEGER);
                  CREATE TABLE dev_agentprof_capture_runs(capture_id INTEGER, harness TEXT, session TEXT,
                    peak_context INTEGER, context_window_tokens INTEGER, context_share DOUBLE,
                    start_ts INTEGER, end_ts INTEGER);
                  CREATE TABLE dev_agentprof_slices(id INTEGER, capture_id INTEGER, session TEXT, ts INTEGER,
                    dur INTEGER, name TEXT, kind TEXT, incomplete INTEGER, arg_set_id INTEGER);
                  CREATE TABLE dev_agentprof_messages(id INTEGER, capture_id INTEGER, session TEXT, ts INTEGER,
                    dur INTEGER, message_start_ts INTEGER, provider TEXT, model TEXT, query_source TEXT,
                    request_id TEXT, prompt_tokens INTEGER, prompt_tokens_basis TEXT,
                    cache_read_tokens INTEGER, cache_write_tokens INTEGER,
                    cost_usd DOUBLE DEFAULT NULL, cost_input_usd DOUBLE DEFAULT NULL,
                    cost_output_usd DOUBLE DEFAULT NULL, cost_cache_read_usd DOUBLE DEFAULT NULL,
                    cost_cache_write_usd DOUBLE DEFAULT NULL);
                """)
                if has_sglang:
                    db.execute("INSERT INTO metadata VALUES ('trace_attribute.sglang_requests', '{}', NULL)")
                captures = sorted({m[1] for m in messages})
                for cid in captures:
                    db.execute("INSERT INTO dev_agentprof_capture_hierarchy VALUES (?, ?)", (cid, cid))
                    db.execute("INSERT INTO dev_agentprof_capture_runs VALUES (?, 'pi', ?, NULL, NULL, NULL, 0, 1000000000000)",
                               (cid, f"s{cid}"))
                db.executemany(
                    "INSERT INTO dev_agentprof_messages(id, capture_id, session, ts, dur, message_start_ts, "
                    "provider, model, query_source, request_id, prompt_tokens, prompt_tokens_basis, "
                    "cache_read_tokens, cache_write_tokens) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    messages,
                )
                db.executemany(
                    "INSERT INTO dev_agentprof_slices VALUES (?,?,?,?,?,?,?,?,?)",
                    slices,
                )
                db.executemany("INSERT INTO flow VALUES (?, ?)", flows)
                db.executescript(body)
                db.row_factory = sqlite3.Row
                cache_rows = {r["event_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_context_cache")}
                comp_rows = {r["event_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_compactions")}
                obs_rows = {r["event_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_context_observations")}
                return cache_rows, comp_rows, obs_rows

        def msg(eid, cid, ts, dur, model, prompt, cache_read, cache_write=0, query_source=None, request_id=None):
            return (eid, cid, f"s{cid}", ts, dur, ts, "p", model, query_source, request_id,
                    prompt, "recorded" if prompt is not None else None, cache_read, cache_write)

        # 1. Model switch A -> B -> A (same query_source), plus skipped usage-less response.
        rows, _, _ = run_case([
            msg(1, 1, 10 * sec, 1 * sec, "model-a", 10000, 0, 10000),
            msg(2, 1, 12 * sec, 1 * sec, "model-a", None, None, None),  # skipped
            msg(3, 1, 15 * sec, 1 * sec, "model-b", 12000, 0, 12000),
            msg(4, 1, 20 * sec, 1 * sec, "model-b", 13000, 12000, 1000),
            msg(5, 1, 25 * sec, 1 * sec, "model-a", 15000, 1000, 14000),
        ])
        self.assertNotIn(2, rows)
        self.assertEqual((None, None), (rows[1]["lost_tokens"], rows[1]["cache_loss_cause"]))
        self.assertEqual((None, "model_change"), (rows[3]["lost_tokens"], rows[3]["cache_loss_cause"]))
        self.assertEqual((0, None), (rows[4]["lost_tokens"], rows[4]["cache_loss_cause"]))
        self.assertEqual((9000, "unexplained"), (rows[5]["lost_tokens"], rows[5]["cache_loss_cause"]))

        # 2. Session that never reports cache use, and first cached write (pi-codemode #22 style).
        rows, _, _ = run_case([
            msg(1, 1, 10 * sec, 1 * sec, "m", 2000, 0, 0),
            msg(2, 1, 15 * sec, 1 * sec, "m", 3000, 0, 0),
            msg(3, 1, 20 * sec, 1 * sec, "m", 4000, 0, 4000),  # own write must not count as prior cache
            msg(4, 1, 25 * sec, 1 * sec, "m", 4500, 0, 0),     # now prior cache WAS seen -> real loss!
        ])
        self.assertEqual((None, None, 0), (rows[1]["lost_tokens"], rows[1]["cache_loss_cause"], rows[1]["prior_cache_seen"]))
        self.assertEqual((None, "no_cache_seen", 0), (rows[2]["lost_tokens"], rows[2]["cache_loss_cause"], rows[2]["prior_cache_seen"]))
        self.assertEqual((None, "no_cache_seen", 0), (rows[3]["lost_tokens"], rows[3]["cache_loss_cause"], rows[3]["prior_cache_seen"]))
        self.assertEqual((4000, "unexplained", 1), (rows[4]["lost_tokens"], rows[4]["cache_loss_cause"], rows[4]["prior_cache_seen"]))

        # 3. Helper model interleaved between two main responses (with separate query_source).
        rows, _, _ = run_case([
            msg(1, 1, 10 * sec, 1 * sec, "main-m", 22000, 0, 22000, query_source="repl_main_thread"),
            msg(2, 1, 15 * sec, 1 * sec, "helper-m", 800, 0, 0, query_source="compact_helper"),
            msg(3, 1, 20 * sec, 1 * sec, "main-m", 25000, 1300, 23700, query_source="repl_main_thread"),
        ])
        self.assertEqual((None, None), (rows[2]["lost_tokens"], rows[2]["cache_loss_cause"]))
        self.assertEqual((20700, "unexplained"), (rows[3]["lost_tokens"], rows[3]["cache_loss_cause"]))
        self.assertEqual(3000, rows[3]["new_tokens"])

        # 4. Compactions: Pi (reason+tokens only), Claude skipped, precompute, failed, and incomplete.
        comp_slices = [
            # Pi compaction between #1 (end=11s) and #2 (start=20s): no skipped/success/trigger args.
            (100, 1, "s1", 12 * sec, 2 * sec, "compact", "compaction", 0, 100),
            # Skipped Claude compaction between #2 (end=21s) and #3 (start=30s).
            (101, 1, "s1", 22 * sec, 1 * sec, "compact", "compaction", 0, 101),
            # Precompute Claude compaction between #3 (end=31s) and #4 (start=40s).
            (102, 1, "s1", 32 * sec, 1 * sec, "precompute", "compaction", 0, 102),
            # Failed Pi compaction between #4 (end=41s) and #5 (start=50s).
            (103, 1, "s1", 42 * sec, 1 * sec, "compact", "compaction", 0, 103),
            # Incomplete compaction between #5 (end=51s) and #6 (start=60s).
            (104, 1, "s1", 52 * sec, -1, "compact", "compaction", 1, 104),
        ]
        comp_args = {
            100: {"debug.reason": "threshold", "debug.tokens_before": 30000, "debug.tokens_after": 6000},
            101: {"debug.trigger": "auto", "debug.skipped": 1, "debug.success": 1},
            102: {"debug.trigger": "precompute", "debug.success": 1},
            103: {"debug.status": "failed"},
            104: {"debug.trigger": "auto"},
        }
        rows, comps, _ = run_case([
            msg(1, 1, 10 * sec, 1 * sec, "m", 30000, 0, 30000),
            msg(2, 1, 20 * sec, 1 * sec, "m", 6000, 1000, 5000),   # after Pi compaction: reusable=min(30000,6000)=6000, lost=5000
            msg(3, 1, 30 * sec, 1 * sec, "m", 7000, 1000, 6000),   # after skipped compaction -> unexplained
            msg(4, 1, 40 * sec, 1 * sec, "m", 8000, 1000, 7000),   # after precompute -> unexplained
            msg(5, 1, 50 * sec, 1 * sec, "m", 9000, 1000, 8000),   # after failed compaction -> unexplained
            msg(6, 1, 60 * sec, 1 * sec, "m", 10000, 1000, 9000),  # after incomplete compaction -> unexplained
        ], slices=comp_slices, arg_sets=comp_args)
        self.assertEqual((None, None, None), (comps[100]["trigger"], comps[100]["skipped"], comps[100]["success"]))
        self.assertEqual((1, 1), (comps[101]["skipped"], comps[101]["success"]))
        self.assertEqual(0, comps[103]["success"])
        self.assertEqual((6000, 5000, "compaction"),
                         (rows[2]["reusable_tokens"], rows[2]["lost_tokens"], rows[2]["cache_loss_cause"]))
        self.assertEqual((5000, "unexplained"), (rows[3]["lost_tokens"], rows[3]["cache_loss_cause"]))
        self.assertEqual((6000, "unexplained"), (rows[4]["lost_tokens"], rows[4]["cache_loss_cause"]))
        self.assertEqual((7000, "unexplained"), (rows[5]["lost_tokens"], rows[5]["cache_loss_cause"]))
        self.assertEqual((8000, "unexplained"), (rows[6]["lost_tokens"], rows[6]["cache_loss_cause"]))

        # 5. Session that used cache (read-only, no cache_write) and then stopped caching; plus 256-token threshold.
        rows, _, _ = run_case([
            msg(1, 1, 10 * sec, 1 * sec, "m", 25712, 0, 0),
            msg(2, 1, 15 * sec, 1 * sec, "m", 26103, 25585, 0),  # 127 gap -> lost=0
            msg(3, 1, 20 * sec, 1 * sec, "m", 27000, 25847, 0),  # 256 gap -> lost=0
            msg(4, 1, 25 * sec, 1 * sec, "m", 28000, 26743, 0),  # 257 gap -> lost=257
            msg(5, 1, 30 * sec, 1 * sec, "m", 29000, 0, 0),      # stopped caching -> lost=28000
        ])
        self.assertEqual((127, 0, None), (rows[2]["raw_cache_gap"], rows[2]["lost_tokens"], rows[2]["cache_loss_cause"]))
        self.assertEqual((256, 0, None), (rows[3]["raw_cache_gap"], rows[3]["lost_tokens"], rows[3]["cache_loss_cause"]))
        self.assertEqual((257, 257, "unexplained"), (rows[4]["raw_cache_gap"], rows[4]["lost_tokens"], rows[4]["cache_loss_cause"]))
        self.assertEqual((28000, "unexplained"), (rows[5]["lost_tokens"], rows[5]["cache_loss_cause"]))

        # 6. Idle gap >= 5 min: 'idle_gap' normally, 'unexplained' when SGLang metadata is present.
        idle_msgs = [
            msg(1, 1, 10 * sec, 1 * sec, "m", 10000, 0, 10000),
            msg(2, 1, 311 * sec, 1 * sec, "m", 12000, 0, 12000),  # 300s exact gap since end=11s
        ]
        rows_normal, _, _ = run_case(idle_msgs, has_sglang=False)
        rows_sglang, _, _ = run_case(idle_msgs, has_sglang=True)
        self.assertEqual((300000.0, 10000, "idle_gap"),
                         (rows_normal[2]["idle_gap_ms"], rows_normal[2]["lost_tokens"], rows_normal[2]["cache_loss_cause"]))
        self.assertEqual((300000.0, 10000, "unexplained"),
                         (rows_sglang[2]["idle_gap_ms"], rows_sglang[2]["lost_tokens"], rows_sglang[2]["cache_loss_cause"]))

        # 7. Deterministic snapshot-to-response links: same event_id, request_id,
        # provider-request flow, while prompt flow and unlinked snapshots stay NULL.
        link_msgs = [
            msg(10, 1, 10 * sec, 1 * sec, "m", 5000, 0, 5000),
            msg(20, 1, 20 * sec, 1 * sec, "m", 6000, 5000, 1000, request_id="req-20"),
            msg(30, 1, 30 * sec, 1 * sec, "m", 7000, 6000, 1000),
        ]
        link_slices = [
            (10, 1, "s1", 10 * sec, 1 * sec, "response", "assistant-message", 0, 10),
            (19, 1, "s1", 19 * sec, 1 * sec, "request", "provider-request", 0, 19),
            (29, 1, "s1", 29 * sec, 1 * sec, "request", "provider-request", 0, 29),
            (31, 1, "s1", 9 * sec, 30 * sec, "prompt", "prompt", 0, 31),
            (32, 1, "s1", 35 * sec, 1 * sec, "request", "provider-request", 0, 32),
        ]
        link_args = {
            10: {"debug.context.version": 1, "debug.context.estimated_tokens": 4000},
            19: {"debug.context.version": 1, "debug.context.estimated_tokens": 4800, "debug.request_id": "req-20"},
            29: {"debug.context.version": 1, "debug.context.estimated_tokens": 5500},
            31: {"debug.context.version": 1, "debug.context.estimated_tokens": 3000},
            32: {"debug.context.version": 1, "debug.context.estimated_tokens": 6000},
        }
        link_flows = [(29, 30), (31, 10)]  # 29 (provider-request) -> 30 valid; 31 (prompt) -> 10 must NOT link!
        _, _, obs = run_case(link_msgs, slices=link_slices, arg_sets=link_args, flows=link_flows)
        self.assertEqual(10, obs[10]["linked_response_id"])
        self.assertEqual(20, obs[19]["linked_response_id"])
        self.assertEqual(30, obs[29]["linked_response_id"])
        self.assertIsNone(obs[31]["linked_response_id"])
        self.assertIsNone(obs[32]["linked_response_id"])

    def test_sglang_step_kv_and_batch_semantics(self):
        def clean(name):
            text = (STDLIB_PKG_DIR / name).read_text()
            text = "\n".join(l for l in text.splitlines() if not l.strip().startswith("INCLUDE PERFETTO MODULE"))
            return text.replace("CREATE PERFETTO TABLE", "CREATE TABLE").replace("CREATE PERFETTO VIEW", "CREATE VIEW")

        sql = clean("inference.sql") + "\n" + clean("inference_links.sql") + "\n" + clean("inference_profile.sql")
        requests_json = json.dumps([
            # r1: valid exported cached_tokens wins over response_usage.
            {"rid": "r1", "request_id": "req1", "prompt_tokens": 4000, "completion_tokens": 50, "cached_tokens": 3500},
            # r2: exported cached_tokens > prompt_tokens -> NULL (never clamped), falls back to response_usage (0 confirmed by capture).
            {"rid": "r2", "request_id": "req2", "prompt_tokens": 1784, "completion_tokens": 20, "cached_tokens": 9999},
            # r3: capture 2 has NO cache_read > 0 and no exported cached_tokens -> prior_kv_only (mid-prefill recording).
            {"rid": "r3", "request_id": "req3", "prompt_tokens": 20000, "completion_tokens": 10},
        ])
        steps_json = json.dumps([
            # Step 1: shared EXTEND batch of 3 (r1 + two external clients not in dev_agentprof_messages).
            {"forward_id": 101, "stage": "EXTEND", "bs": 3, "reqs": [
                {"rid": "r1", "n_q": 500, "n_kv": 4000},
                {"rid": "ext1", "n_q": 100, "n_kv": 1000},
                {"rid": "ext2", "n_q": 200, "n_kv": 2000},
            ]},
            # Step 2: MIXED stage -> prior_kv_tokens populated.
            {"forward_id": 102, "stage": "MIXED", "bs": 1, "reqs": [{"rid": "r1", "n_q": 1, "n_kv": 4001}]},
            # Step 3: DECODE -> prior_kv_tokens NULL.
            {"forward_id": 103, "stage": "DECODE", "bs": 1, "reqs": [{"rid": "r1", "n_q": 1, "n_kv": 4002}]},
            # Step 4: VERIFY -> prior_kv_tokens NULL.
            {"forward_id": 104, "stage": "VERIFY", "bs": 1, "reqs": [{"rid": "r1", "n_q": 4, "n_kv": 4002}]},
            # Step 5: DRAFT -> prior_kv_tokens NULL.
            {"forward_id": 105, "stage": "DRAFT", "bs": 1, "reqs": [{"rid": "r1", "n_q": 1, "n_kv": 4002}]},
            # Step 6: mid-prefill EXTEND on r3 (capture 2 without cache reporting): prior_kv=16384, NOT a cache hit!
            {"forward_id": 106, "stage": "EXTEND", "bs": 1, "reqs": [{"rid": "r3", "n_q": 3616, "n_kv": 20000}]},
        ])
        with sqlite3.connect(":memory:") as db:
            arg_sets = {100 + i: {"debug.forward_id": 100 + i} for i in range(1, 7)}
            db.create_function("extract_arg", 2, lambda arg_set_id, key: arg_sets.get(arg_set_id, {}).get(key))
            db.executescript("""
              CREATE TABLE metadata(trace_id INTEGER, machine_id INTEGER, name TEXT, str_value TEXT);
              CREATE TABLE thread_track(id INTEGER, machine_id INTEGER, utid INTEGER);
              CREATE TABLE slice(id INTEGER, track_id INTEGER, ts INTEGER, dur INTEGER, name TEXT,
                category TEXT, arg_set_id INTEGER);
              CREATE TABLE flow(slice_out INTEGER, slice_in INTEGER);
              CREATE TABLE gpu_slice(id INTEGER, name TEXT, ts INTEGER, dur INTEGER, render_stage_category INTEGER);
              CREATE TABLE dev_agentprof_messages(id INTEGER, capture_id INTEGER, session TEXT, model TEXT,
                request_id TEXT, response_id TEXT, prompt_tokens INTEGER, cache_read_tokens INTEGER);
              CREATE TABLE _dev_agentprof_profile_captures(capture_id INTEGER, root_capture_id INTEGER);
              CREATE TABLE _org_pytorch_cpu_slices(id INTEGER, span_id INTEGER, ts INTEGER);
              CREATE TABLE org_pytorch_span_stats(span_id INTEGER, device_work INTEGER);
              CREATE TABLE dev_agentprof_step_stages(step_id INTEGER, stage TEXT, summed_gpu_ns INTEGER, first_ts INTEGER);
              CREATE TABLE dev_agentprof_stage_steps(step_id INTEGER, dur INTEGER);
              INSERT INTO thread_track VALUES (1, 1, 10);
              INSERT INTO org_pytorch_span_stats VALUES (1, 1000);
              INSERT INTO _dev_agentprof_profile_captures VALUES (1, 1), (2, 2);
              INSERT INTO dev_agentprof_messages VALUES
                (1, 1, 's1', 'm', 'req1', NULL, 4000, 3000),
                (2, 1, 's1', 'm', 'req2', NULL, 1784, 0),
                (3, 2, 's2', 'm', 'req3', NULL, 20000, 0);
            """)
            db.execute("INSERT INTO metadata VALUES (1, 1, 'trace_attribute.sglang_requests', ?)", (requests_json,))
            db.execute("INSERT INTO metadata VALUES (1, 1, 'trace_attribute.sglang_steps', ?)", (steps_json,))
            for i in range(1, 7):
                fid = 100 + i
                db.execute("INSERT INTO slice VALUES (?, 1, ?, 1000, 'sglang.step', 'user_annotation', ?)", (fid, i * 1000, fid))
                db.execute("INSERT INTO _org_pytorch_cpu_slices VALUES (?, 1, ?)", (fid, i * 1000))
                db.execute("INSERT INTO dev_agentprof_stage_steps VALUES (?, 1000)", (fid,))
                db.execute("INSERT INTO dev_agentprof_step_stages VALUES (?, 'attention', 500, ?)", (fid, i * 1000))
            db.executescript(sql)
            db.row_factory = sqlite3.Row

            inf = {r["message_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_message_inference")}
            # r1: sglang_request (3500) preferred over response_usage (3000).
            self.assertEqual((3500, 3500, "sglang_request"),
                             (inf[1]["exported_cached_tokens"], inf[1]["kv_cached_tokens"], inf[1]["kv_cache_source"]))
            # r2: exported 9999 > prompt 1784 -> NULL; capture 1 reported cache -> 0 confirmed via response_usage.
            self.assertEqual((None, 0, "response_usage"),
                             (inf[2]["exported_cached_tokens"], inf[2]["kv_cached_tokens"], inf[2]["kv_cache_source"]))
            # r3: capture 2 never reported cache -> NULL + prior_kv_only (never infers 16384 as a cache hit).
            self.assertEqual((None, None, "prior_kv_only"),
                             (inf[3]["exported_cached_tokens"], inf[3]["kv_cached_tokens"], inf[3]["kv_cache_source"]))

            steps = {r["forward_id"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_profile_step_totals")}
            # Step 101: shared batch of 3 (1 linked + 2 external).
            self.assertEqual((3, 1, 500, 4000, 3500, 3, 800, 7000), (
                steps[101]["batch_size"], steps[101]["linked_requests"],
                steps[101]["query_tokens"], steps[101]["kv_tokens"], steps[101]["prior_kv_tokens"],
                steps[101]["batch_reqs"], steps[101]["batch_query_tokens"], steps[101]["batch_kv_tokens"],
            ))
            # prior_kv_tokens only on EXTEND and MIXED; NULL on DECODE, VERIFY, DRAFT.
            self.assertEqual(4000, steps[102]["prior_kv_tokens"])
            self.assertIsNone(steps[103]["prior_kv_tokens"])
            self.assertIsNone(steps[104]["prior_kv_tokens"])
            self.assertIsNone(steps[105]["prior_kv_tokens"])
            self.assertEqual(16384, steps[106]["prior_kv_tokens"])

    def test_muse_child_role_metadata_is_preserved(self):
        sessions_sql = (STDLIB_PKG_DIR / "sessions.sql").read_text()
        view_sql = sessions_sql[sessions_sql.index("CREATE PERFETTO VIEW dev_agentprof_child_launches"):]
        view_sql = view_sql[:view_sql.index(";") + 1].replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        with sqlite3.connect(":memory:") as db:
            args = {"debug.child_session": "child", "debug.role": "subagent"}
            db.create_function("EXTRACT_ARG", 2, lambda _, key: args.get(key))
            db.executescript("""
              CREATE TABLE dev_agentprof_slices(id INTEGER, capture_id INTEGER, session TEXT, ts INTEGER,
                name TEXT, incomplete INTEGER, dur INTEGER, arg_set_id INTEGER, category TEXT);
              INSERT INTO dev_agentprof_slices VALUES (1,1,'root',0,'delegate',0,1000000,1,'muse.workflow');
            """ + view_sql)
            db.row_factory = sqlite3.Row
            rows = [dict(row) for row in db.execute("SELECT * FROM dev_agentprof_child_launches")]
            self.assertEqual(1, len(rows))
            self.assertEqual("subagent", rows[0]["child_role"])
            self.assertEqual("child", rows[0]["child_session"])

    def test_runtime_units_and_terminal_zero_gauges(self):
        runtime_sql = (STDLIB_PKG_DIR / "runtime.sql").read_text()
        view_sql = runtime_sql[runtime_sql.index("CREATE PERFETTO VIEW dev_agentprof_runtime_summary"):]
        view_sql = view_sql[:view_sql.index(";") + 1].replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        with sqlite3.connect(":memory:") as db:
            db.executescript("""
              CREATE TABLE counter(track_id INTEGER, ts INTEGER, value DOUBLE);
              CREATE TABLE dev_agentprof_counter_tracks(id INTEGER, capture_id INTEGER,
                name TEXT, display_name TEXT);
              INSERT INTO dev_agentprof_counter_tracks VALUES
                (1,1,'runtime.rss','Resident memory'),
                (2,1,'runtime.cpu','CPU time (interval)'),
                (3,2,'runtime.rss','other capture');
              INSERT INTO counter VALUES (1,10,100),(1,20,200),(1,30,0),
                (2,10,1000),(2,20,2000),(2,30,0),(3,10,99999);
            """ + view_sql)
            db.row_factory = sqlite3.Row
            rows = [dict(row) for row in db.execute("SELECT * FROM dev_agentprof_runtime_summary WHERE capture_id = 1")]
            self.assertEqual(2, len(rows))
            self.assertEqual((100, 200), (rows[0]["minimum"], rows[0]["maximum"]))
            self.assertEqual("bytes", rows[0]["unit"])
            self.assertEqual(3000, rows[1]["sampled_cpu_us"])
            self.assertEqual("us consumed since previous sample", rows[1]["unit"])

    def test_system_sql_views_process_tree_threads_tools_and_host(self):
        system_sql = (STDLIB_PKG_DIR / "system.sql").read_text()
        body = "\n".join(
            line for line in system_sql.splitlines()
            if not line.strip().startswith("INCLUDE PERFETTO MODULE")
        )
        body = body.replace("CREATE PERFETTO TABLE", "CREATE TABLE")
        body = body.replace("CREATE PERFETTO VIEW", "CREATE VIEW")
        body = body.replace("CREATE PERFETTO INDEX", "CREATE INDEX")
        with sqlite3.connect(":memory:") as db:
            db.executescript("""
              CREATE TABLE dev_agentprof_capture_runs(capture_id INTEGER, start_ts INTEGER, end_ts INTEGER);
              CREATE TABLE dev_agentprof_capture_hierarchy(capture_id INTEGER, root_capture_id INTEGER);
              CREATE TABLE dev_agentprof_track_process(track_id INTEGER, upid INTEGER, capture_id INTEGER);
              CREATE TABLE dev_agentprof_tool_calls(id INTEGER, capture_id INTEGER, name TEXT, ts INTEGER, dur INTEGER);
              CREATE TABLE process(upid INTEGER, parent_upid INTEGER, pid INTEGER, name TEXT,
                cmdline TEXT, machine_id INTEGER, start_ts INTEGER, end_ts INTEGER);
              CREATE TABLE thread(utid INTEGER, upid INTEGER, tid INTEGER, name TEXT,
                is_main_thread INTEGER, machine_id INTEGER);
              CREATE TABLE sched(id INTEGER, ts INTEGER, dur INTEGER, cpu INTEGER, utid INTEGER);
              CREATE TABLE thread_state(id INTEGER, ts INTEGER, dur INTEGER, cpu INTEGER, utid INTEGER,
                state TEXT, io_wait INTEGER, blocked_function TEXT);
              CREATE TABLE process_counter_track(id INTEGER, name TEXT, type TEXT, upid INTEGER, machine_id INTEGER);
              CREATE TABLE cpu_counter_track(id INTEGER, name TEXT, type TEXT, cpu INTEGER, machine_id INTEGER);
              CREATE TABLE counter_track(id INTEGER, name TEXT, type TEXT, machine_id INTEGER);
              CREATE TABLE counter(id INTEGER, ts INTEGER, track_id INTEGER, value DOUBLE);
              CREATE TABLE perf_sample(id INTEGER, ts INTEGER, utid INTEGER, cpu INTEGER);

              INSERT INTO dev_agentprof_capture_runs VALUES (1, 10000000, 30000000);
              INSERT INTO dev_agentprof_capture_hierarchy VALUES (1, 1);
              INSERT INTO dev_agentprof_track_process VALUES (10, 100, 1);
              INSERT INTO dev_agentprof_tool_calls VALUES
                (50, 1, 'bash', 12000000, 8000000),
                (51, 1, 'read', 15000000, 2000000);

              -- Harness (upid 100) -> bash (upid 101) -> rg (upid 102); unrelated (upid 103); stale ended child (upid 104)
              INSERT INTO process VALUES
                (100, 1, 500, 'pi', 'pi', 1, 0, NULL),
                (101, 100, 501, 'bash', 'bash -c rg', 1, 12500000, 19500000),
                (102, 101, 502, 'rg', 'rg foo', 1, 13000000, 19000000),
                (103, 1, 999, 'other', 'other', 1, 0, NULL),
                (104, 100, 504, 'old-child', 'old', 1, 1000000, 5000000);
              INSERT INTO thread VALUES
                (1, 100, 500, 'pi', 1, 1),
                (2, 102, 502, 'rg', 1, 1);
              INSERT INTO sched VALUES (1, 13000000, 4000000, 0, 2);
              INSERT INTO thread_state VALUES
                (1, 11000000, 3000000, 0, 1, 'Running', 0, NULL),
                (2, 14000000, 1000000, NULL, 1, 'R', 0, NULL),
                (3, 13000000, 4000000, 1, 2, 'Running', 0, NULL),
                (4, 17000000, 2000000, NULL, 2, 'D', 1, 'ext4_sync_file');
              INSERT INTO process_counter_track VALUES (1, 'mem.rss', 'process_memory', 100, 1),
                (2, 'mem.rss', 'process_memory', 102, 1);
              INSERT INTO counter VALUES (1, 15000000, 1, 50000000), (2, 15000000, 2, 20000000);
              INSERT INTO cpu_counter_track VALUES
                (10, 'cpu.times.user_ns', 'cpustat', 0, 1),
                (11, 'cpu.times.idle_ns', 'cpustat', 0, 1);
              INSERT INTO counter VALUES
                (10, 10000000, 10, 1000), (11, 20000000, 10, 6000),
                (12, 10000000, 11, 2000), (13, 20000000, 11, 7000);
              INSERT INTO counter_track VALUES
                (10, 'cpu.times.user_ns', 'cpustat', 1),
                (11, 'cpu.times.idle_ns', 'cpustat', 1),
                (20, 'MemTotal', 'meminfo', 1),
                (21, 'MemAvailable', 'meminfo', 1),
                (22, 'pgmajfault', 'vmstat', 1);
              INSERT INTO counter VALUES
                (20, 15000000, 20, 1000), (21, 15000000, 21, 600),
                (22, 10000000, 22, 10), (23, 20000000, 22, 14);
            """ + body)
            db.row_factory = sqlite3.Row
            cov = dict(db.execute("SELECT * FROM dev_agentprof_system_coverage").fetchone())
            self.assertEqual((1, 1, 1, 1, 1, 0), (
                cov["has_system_data"], cov["has_sched"], cov["has_thread_state"],
                cov["has_process_stats"], cov["has_sys_stats"], cov["unaligned_system_machine"],
            ))
            self.assertEqual((3, 2), (cov["process_tree_count"], cov["child_process_count"]))

            prof = dict(db.execute("SELECT * FROM dev_agentprof_system_profile_summary").fetchone())
            self.assertAlmostEqual(3.0, prof["harness_cpu_ms"])
            self.assertAlmostEqual(4.0, prof["child_cpu_ms"])
            self.assertAlmostEqual(1.0, prof["runnable_delay_ms"])
            self.assertAlmostEqual(2.0, prof["io_wait_ms"])
            self.assertAlmostEqual(7.0, prof["total_cpu_ms"])
            self.assertAlmostEqual(3.0, prof["wait_ms"])
            self.assertEqual(2, prof["child_processes"])
            self.assertEqual(70000000, prof["peak_tree_rss_bytes"])
            self.assertAlmostEqual(50.0, prof["host_cpu_busy_pct"])
            self.assertAlmostEqual(60.0, prof["min_mem_available_pct"])
            self.assertEqual(4, prof["major_page_faults"])

            groups = {r["process_group_key"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_system_process_groups")}
            self.assertEqual(1, groups["harness:pi"]["instances"])
            self.assertAlmostEqual(3.0, groups["harness:pi"]["running_ms"])
            self.assertEqual(1, groups["child:bash"]["instances"])
            self.assertIsNone(groups["child:bash"]["running_ms"])
            self.assertEqual(1, groups["descendant:rg"]["instances"])
            self.assertAlmostEqual(4.0, groups["descendant:rg"]["running_ms"])
            self.assertEqual(20000000, groups["descendant:rg"]["peak_rss_bytes"])

            tools = {r["tool"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_tool_system_activity")}
            self.assertEqual(1, tools["bash"]["concurrent_tools"])
            self.assertEqual(2, tools["bash"]["spawned_children"])
            self.assertAlmostEqual(4.0, tools["bash"]["child_running_ms"])
            self.assertAlmostEqual(2.0, tools["bash"]["uninterruptible_ms"])

            tool_sum = {r["tool"]: dict(r) for r in db.execute("SELECT * FROM dev_agentprof_tool_system_summary")}
            self.assertEqual(1, tool_sum["bash"]["concurrent_calls"])
            self.assertAlmostEqual(6.0, tool_sum["bash"]["cpu_ms"])
            self.assertEqual(2, tool_sum["bash"]["spawned_children"])

            sess_sum = dict(db.execute("SELECT * FROM dev_agentprof_session_system_summary").fetchone())
            self.assertAlmostEqual(7.0, sess_sum["total_cpu_ms"])
            self.assertEqual(70000000, sess_sum["peak_tree_rss_bytes"])


class PyTorchWorkflowSqlTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.empty = Path(temporary.name) / "empty.json"
        self.empty.write_text('{"traceEvents": []}')

    def query(self, sql, trace=None):
        if not BINARY:
            self.skipTest("PERFETTO_TRACE_PROCESSOR not set")
        result = subprocess.run(
            [BINARY, "query", "--add-sql-package", PYTORCH_PACKAGE_ARG, str(trace or self.empty)],
            input=sql, text=True, capture_output=True, timeout=60,
        )
        self.assertEqual(0, result.returncode, result.stderr[-4000:])
        return result.stdout

    def test_pytorch_workflow_queries_on_empty_trace(self):
        self.assertGreaterEqual(len(PYTORCH_WORKFLOW_QUERIES), 10)
        for label, sql in PYTORCH_WORKFLOW_QUERIES:
            with self.subTest(query=label):
                self.query(sql)

    def test_pytorch_modules_on_synthetic_fixture(self):
        fixture = ROOT / "artifacts/examples/pytorch-synthetic.pftrace"
        if not fixture.is_file():
            self.skipTest("run npm run trace:fixture to build pytorch-synthetic.pftrace")
        out = self.query(
            """
            INCLUDE PERFETTO MODULE org.pytorch.spans;
            INCLUDE PERFETTO MODULE org.pytorch.accelerators;
            INCLUDE PERFETTO MODULE org.pytorch.kernels;
            INCLUDE PERFETTO MODULE org.pytorch.memory;
            INCLUDE PERFETTO MODULE org.pytorch.operators;
            INCLUDE PERFETTO MODULE org.pytorch.ranks;
            INCLUDE PERFETTO MODULE org.pytorch.steps;
            INCLUDE PERFETTO MODULE org.pytorch.tensors;
            INCLUDE PERFETTO MODULE org.pytorch.workload;
            SELECT CASE WHEN
              (SELECT count(*) FROM org_pytorch_spans) = 1
              AND (SELECT count(*) FROM org_pytorch_step_markers) = 2
              AND (SELECT count(*) FROM org_pytorch_functions) = 1
              AND (SELECT count(*) FROM org_pytorch_operators) = 1
              AND (SELECT count(*) FROM org_pytorch_memory_summary) = 1
              AND (SELECT count(*) FROM org_pytorch_accelerator_devices) = 1
              AND (SELECT count(*) FROM org_pytorch_kernels) = 1
              AND (SELECT count(*) FROM org_pytorch_span_labels WHERE label IS NOT NULL) = 1
            THEN 'PYTORCH_SQL_OK' ELSE 'FAILED' END AS result;
            """,
            trace=fixture,
        )
        self.assertIn("PYTORCH_SQL_OK", out, out[-1000:])

    def test_tensor_shapes_group_the_inputs_of_calls(self):
        fixture = ROOT / "artifacts/examples/pytorch-synthetic.pftrace"
        if not fixture.is_file():
            self.skipTest("run npm run trace:fixture to build pytorch-synthetic.pftrace")
        # Calls 1 and 2 have the same inputs, in another order. Call 3 has a scalar,
        # call 4 only a type, and call 5 a list of tensors.
        out = self.query("""
            INCLUDE PERFETTO MODULE org.pytorch.spans;
            CREATE TEMP TABLE _org_pytorch_cpu_slices AS
            SELECT 1 AS span_id, column1 AS id, 'cpu_op' AS category, column2 AS name, column1 AS arg_set_id
            FROM (VALUES (1, 'mm'), (2, 'mm'), (3, 'mm'), (4, NULL), (5, 'cat'));
            CREATE TEMP TABLE args AS
            SELECT column1 AS arg_set_id, 'kineto.inputs[' || column2 AS key, column3 AS display_value, 'string' AS value_type
            FROM (VALUES
              (1, '10].dtype', 'SCALAR_TYPE_FLOAT'), (1, '10].dims[0]', '9007199254740993'), (1, '10].dims[1]', '5'),
              (1, '10].strides[0]', '5'), (1, '10].strides[1]', '1'), (1, '10].present', 'true'),
              (2, '10].dims[1]', '5'), (2, '10].dims[0]', '9007199254740993'), (2, '10].strides[1]', '1'),
              (2, '10].strides[0]', '5'), (2, '10].dtype', 'SCALAR_TYPE_FLOAT'), (2, '1].scalar_value.int_value', '7'),
              (3, '10].dtype', 'SCALAR_TYPE_FLOAT'), (3, '10].dims', '[]'), (3, '10].strides', '[]'),
              (4, '0].dtype', 'SCALAR_TYPE_INT'),
              (5, '0].tensor_list.tensors[11].dims[0]', '3'));
            INCLUDE PERFETTO MODULE org.pytorch.tensor_shapes;
            SELECT group_concat(line, ' ; ') AS result FROM (
              SELECT concat_ws(' ', operator, input, ifnull(tensor, '-'), ifnull(dtype, '-'),
                replace(ifnull(dims, '-'), '"', ''), replace(ifnull(strides, '-'), '"', ''), calls) AS line
              FROM org_pytorch_tensor_shapes ORDER BY calls DESC, operator, input);
        """, trace=fixture)
        self.assertIn("mm 10 - FLOAT [9007199254740993,5] [5,1] 2 ; Unnamed operator 0 - INT - - 1 ; "
                      "cat 0 11 - [3] - 1 ; mm 10 - FLOAT [] [] 1", out, out[-1000:])

    def test_rank_summary_splits_kernel_time(self):
        fixture = ROOT / "artifacts/examples/pytorch-synthetic.pftrace"
        if not fixture.is_file():
            self.skipTest("run npm run trace:fixture to build pytorch-synthetic.pftrace")
        out = self.query("""
            INCLUDE PERFETTO MODULE org.pytorch.ranks;
            INCLUDE PERFETTO MODULE org.pytorch.operators;
            SELECT CASE WHEN
              (SELECT group_concat(org_pytorch_is_collective_kernel(column1)) FROM (VALUES
                ('ncclDevKernel_AllReduce'), ('rccl_x'), ('hccl_x'), ('aiter::ar_x'), ('all_to_all'),
                ('crossDeviceReduce'), ('moeA2A'), ('ep_dispatch'), ('sem_wait'))) = '1,1,1,1,1,1,1,1,1'
              AND (SELECT group_concat(org_pytorch_is_collective_kernel(column1)) FROM (VALUES
                ('gemm_bf16'), ('aten::reduce'), (NULL))) = '0,0,0'
              AND (SELECT group_concat(rank || ':' || rank_recorded || ':' || device_index || ':' || step_count)
                FROM org_pytorch_rank_summary) = '0:0:0:2'
              AND (SELECT kernel_time > 0 AND compute_kernel_time = kernel_time
                AND collective_kernel_time = 0 FROM org_pytorch_rank_summary)
              AND (SELECT operator_kernel_time <= kernel_time FROM org_pytorch_operator_kernel_coverage)
            THEN 'PYTORCH_SQL_OK' ELSE 'FAILED' END AS result;
            """, trace=fixture)
        self.assertIn("PYTORCH_SQL_OK", out, out[-1000:])


if __name__ == "__main__":
    unittest.main()

// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {INCLUDE_CORE_MODULES_SQL, STDLIB_PACKAGE_ARG} from './stdlib-sql.ts';

const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const temporary = await mkdtemp(resolve(tmpdir(), 'agentprof-harness-examples-'));
try {
  const query = resolve(temporary, 'check.sql');
  await writeFile(query, `${INCLUDE_CORE_MODULES_SQL}
    INCLUDE PERFETTO MODULE dev.agentprof.system;
    SELECT JSON_OBJECT(
      'sessions', (SELECT COUNT(*) FROM dev_agentprof_capture_runs),
      'recording', (SELECT JSON_OBJECT(
        'sessionId',session,'harness',harness,'provider',provider,'model',model,'effort',effort,
        'inputTokens',input_tokens,'outputTokens',output_tokens,'responses',responses,'turns',turns,'tools',tools,
        'contextWindowTokens',context_window_tokens,'peakContext',peak_context,'incomplete',incomplete,
        'startNs',CAST(start_ts AS TEXT),'endNs',CAST(end_ts AS TEXT),
        'scripts',(SELECT COUNT(*) FROM dev_agentprof_tool_calls WHERE kind='script'),
        'nestedTools',(SELECT COUNT(*) FROM dev_agentprof_script_children),'flows',(SELECT COUNT(*) FROM flow)
      ) FROM dev_agentprof_capture_runs),
      'prompt',(SELECT EXTRACT_ARG(arg_set_id,'debug.text') FROM dev_agentprof_slices WHERE kind='prompt' LIMIT 1),
      'errors',(SELECT COUNT(*) FROM stats WHERE severity='error' AND value>0),
      'local_paths',(SELECT COUNT(*) FROM args WHERE string_value GLOB '*/home/*'),
      'counter_tracks',(SELECT COUNT(*) FROM counter_track WHERE unit='tokens'
        AND name IN ('Input tokens','Output tokens','Context size','Context window')),
      'nonzero_ends',(SELECT COUNT(*) FROM (
        SELECT c.value, ROW_NUMBER() OVER(PARTITION BY c.track_id ORDER BY c.ts DESC) AS n
        FROM counter c JOIN dev_agentprof_counter_tracks t ON t.id = c.track_id
      ) WHERE n=1 AND value!=0),
      'missing_arguments',(SELECT COUNT(*) FROM dev_agentprof_tool_call_details WHERE arguments IS NULL),
      'categories',(SELECT JSON_GROUP_ARRAY(category) FROM (SELECT DISTINCT category FROM dev_agentprof_slices)),
      'system',(SELECT JSON_OBJECT(
        'has_system_data',has_system_data,'has_sched',has_sched,'has_thread_state',has_thread_state,
        'has_process_stats',has_process_stats,'has_sys_stats',has_sys_stats,
        'has_perf_samples',has_perf_samples,'child_processes',child_processes
      ) FROM dev_agentprof_system_profile_summary LIMIT 1)
    ) AS result;`);

  for (const name of ['claude', 'codex', 'antigravity']) {
    const source = resolve(`examples/${name}-coding`);
    const manifest = JSON.parse(await readFile(resolve(source, 'recording.json'), 'utf8'));
    const bytes = await readFile(resolve(source, manifest.bundledFile));
    const bundled = resolve(`artifacts/examples/agentprof-${name}-example.pftrace`);
    const bundledBytes = await readFile(bundled);
    const prompt = await readFile(resolve(source, 'prompt.txt'), 'utf8');
    assert.equal(sha256(bytes), manifest.sha256);
    if (manifest.bundle === 'tar') {
      assert.equal(sha256(bundledBytes), manifest.tarSha256);
      const sysFile = manifest.bundledFiles.find((f: string) => f.endsWith('.system.pftrace'));
      if (sysFile && manifest.systemTraceSha256) {
        assert.equal(sha256(await readFile(resolve(source, sysFile))), manifest.systemTraceSha256);
      }
    } else {
      assert.deepEqual(bundledBytes, bytes);
    }
    assert.equal(sha256(prompt), manifest.promptSha256);
    for (const [file, hash] of Object.entries(manifest.resultSha256))
      assert.equal(sha256(await readFile(resolve(source, 'result', file))), hash);
    assert.deepEqual(await readFile(resolve(source, 'result/intervals.test.mjs')),
      await readFile('examples/pi-opus-5/task/intervals.test.mjs'), 'Original tests were not edited');
    const tests = spawnSync('node', ['--test', '--test-reporter=tap'], {cwd: resolve(source, 'result'), encoding: 'utf8'});
    assert.equal(tests.status, 0, tests.stdout + tests.stderr);
    assert.match(tests.stdout, new RegExp(`# tests ${manifest.validation.testCount}\\b`));

    const result = spawnSync(process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor'),
      ['--add-sql-package', STDLIB_PACKAGE_ARG, bundled, '-q', query], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout.trim().split('\n').at(-1)!.slice(1, -1));
    assert.equal(data.sessions, 1);
    assert.deepEqual(data.recording, manifest.recording);
    assert.equal(data.recording.incomplete, 0);
    assert.equal(data.prompt.trim(), prompt.trim());
    assert.equal(data.errors, 0);
    assert.equal(data.local_paths, 0);
    assert.equal(data.counter_tracks, manifest.recording.contextWindowTokens === null ? 3 : 4);
    assert.equal(data.nonzero_ends, 0);
    assert.equal(data.missing_arguments, 0);
    assert.ok(data.categories.every((category: string) =>
      name === 'antigravity' ? category.startsWith('agentprof.') : category.startsWith(`${name}.`)));
    if (manifest.systemTraceSha256) {
      assert.deepEqual(data.system, {
        has_system_data: 1,
        has_sched: 1,
        has_thread_state: 1,
        has_process_stats: 1,
        has_sys_stats: 1,
        has_perf_samples: manifest.systemTraceHasPerf ? 1 : 0,
        child_processes: manifest.systemTraceChildProcesses ?? 7,
      });
    }
  }
  console.log('PASS harness examples: reviewed traces, usage, context, scripts, clocks, import health and completed coding tasks');
} finally {await rm(temporary, {recursive: true, force: true});}

// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {OVERVIEW_SELECTS as Q} from '../third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/overview_queries.ts';
import {INCLUDE_CORE_MODULES_SQL, STDLIB_PACKAGE_ARG} from './stdlib-sql.ts';
import {packTar, unpackTar} from './tar.ts';

const source = resolve('examples/harness-comparison');
const manifest = JSON.parse(await readFile(resolve(source, 'recording.json'), 'utf8'));
const prompt = await readFile(resolve(source, 'prompt.txt'), 'utf8');
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
// The bundled example is one TAR archive whose members are the two
// recordings (one per capture). The manifest lists the members; the
// artifact must be exactly those members packed deterministically, and
// each member must be the reviewed recording file on disk.
assert.equal(manifest.bundle, 'tar');
const expectedMembers = manifest.systemTraceFile
  ? ['pi-codemode.pftrace', 'claude-code.pftrace', manifest.systemTraceFile]
  : ['pi-codemode.pftrace', 'claude-code.pftrace'];
assert.deepEqual(manifest.bundledFiles, expectedMembers);
const members = [];
for (const file of manifest.bundledFiles) {
  members.push({name: file, bytes: new Uint8Array(await readFile(resolve(source, file)))});
}
const bytes = packTar(members);
const bundled = resolve('artifacts/examples/agentprof-comparison-example.pftrace');
assert.equal(sha256(bytes), manifest.tarSha256);
assert.deepEqual(new Uint8Array(await readFile(bundled)), bytes, 'Preserve the reviewed TAR bundle');
for (const member of unpackTar(bytes)) {
  if (manifest.systemTraceFile && member.name === manifest.systemTraceFile) {
    assert.equal(sha256(member.bytes), manifest.systemTraceSha256, `Member ${member.name} is not the reviewed system trace`);
    continue;
  }
  const expected = manifest.recordings.find((r: any) => r.file === member.name);
  assert.ok(expected, `Unexpected TAR member ${member.name}`);
  assert.equal(sha256(member.bytes), expected.sha256, `Member ${member.name} is not the reviewed recording`);
}
assert.equal(sha256(prompt), manifest.promptSha256);
assert.equal(manifest.recordings.length, 2);
assert.equal(new Set(manifest.recordings.map((r: any) => r.sessionId)).size, 2);
assert.deepEqual(new Set(manifest.recordings.map((r: any) => r.variant)),
  new Set(['pi-codemode', 'claude-code']));

const rawSql = `${INCLUDE_CORE_MODULES_SQL}
  CREATE PERFETTO TABLE runs AS ${Q.runs};
  SELECT JSON_OBJECT(
    'runs', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT('session',session,'harness',harness,
      'model',model,'provider',provider,'responses',responses,'turns',turns,'tools',tools,
      'input_tokens',input_tokens,'output_tokens',output_tokens,'duration_ms',duration_ms,
      'incomplete',incomplete,'subagents',subagents,'prompt',prompt_text,'labels',session_labels)) FROM runs),
    'usage', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT('session',session,'cache_read_tokens',cache_read_tokens,
      'cache_write_tokens',cache_write_tokens)) FROM (SELECT session,SUM(cache_read_tokens) AS cache_read_tokens,
      SUM(COALESCE(EXTRACT_ARG(arg_set_id,'debug.cache_write_tokens'),0)) AS cache_write_tokens
      FROM agentprof_messages GROUP BY session)),
    'tools', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT('session',session,'calls',calls,'scripts',scripts,'nested',nested))
      FROM (SELECT session,SUM(kind != 'model-call') AS calls,SUM(kind='script') AS scripts,
        SUM(parent_call_id IS NOT NULL AND kind != 'model-call') AS nested FROM agentprof_tool_calls GROUP BY session)),
    'model_calls', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT('session',m.session,'name',c.name,'provider',c.provider,
      'model',c.model,'stop_reason',c.stop_reason,'total_tokens',c.total_tokens,'answers',c.classifier_answers,
      'start_not_recorded',c.start_not_recorded)) FROM agentprof_model_calls c
      JOIN agentprof_capture_runs m ON m.capture_id = c.capture_id),
    'categories', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT('session',session,'category',category))
      FROM (SELECT DISTINCT session,category FROM agentprof_slices)),
    'script_children', (SELECT COUNT(*) FROM agentprof_script_children),
    'script_flows', (SELECT COUNT(*) FROM flow f JOIN agentprof_tool_calls a ON a.id=f.slice_out
      JOIN agentprof_slices b ON b.id=f.slice_in WHERE a.kind='script' AND b.name='tool-preflight'),
    'tool_flows', (SELECT COUNT(*) FROM flow f JOIN agentprof_slices a ON a.id=f.slice_out
      JOIN agentprof_tool_calls b ON b.id=f.slice_in WHERE a.name='tool-preflight' AND b.parent_call_id IS NOT NULL),
    'missing_arguments', (SELECT COUNT(*) FROM dev_agentprof_tool_call_details WHERE arguments IS NULL),
    'invalid_scripts', (SELECT COUNT(*) FROM agentprof_tool_calls WHERE kind='script'
      AND (language IS NOT 'JavaScript' OR line_count IS NULL OR line_count < 1)),
    'errors', (SELECT JSON_GROUP_ARRAY(name) FROM stats WHERE severity='error' AND value>0),
    'capture_loss', (SELECT COUNT(*) FROM counter c JOIN agentprof_counter_tracks t ON t.id=c.track_id
      WHERE t.name IN ('tracing.droppedEvents','tracing.laneOverflows') AND c.value>0)
  ) AS result;`;
const sql = rawSql.replace(/(?<!debug\.|dev_)\bagentprof_/g, 'dev_agentprof_');
const temporary = await mkdtemp(resolve(tmpdir(), 'agentprof-comparison-check-'));
try {
  // Each member file is exactly one capture for its own session and
  // harness; splitting the merged recording must not have merged or
  // dropped captures.
  const processor = process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor');
  for (const expected of manifest.recordings) {
    const memberPath = resolve(temporary, expected.file);
    await writeFile(memberPath, members.find((m) => m.name === expected.file)!.bytes);
    const memberSql = `${INCLUDE_CORE_MODULES_SQL}
SELECT JSON_OBJECT('captures', COUNT(*), 'session', session, 'harness', harness) AS result FROM dev_agentprof_root_sessions;`;
    const memberQuery = resolve(temporary, `member-${expected.file}.sql`);
    await writeFile(memberQuery, memberSql);
    const memberResult = spawnSync(processor,
      ['--add-sql-package', STDLIB_PACKAGE_ARG, memberPath, '-q', memberQuery], {encoding: 'utf8'});
    assert.equal(memberResult.status, 0, memberResult.stderr);
    const memberRow = JSON.parse(memberResult.stdout.trim().split('\n').at(-1)!.slice(1, -1));
    assert.equal(memberRow.captures, 1, `${expected.file} must contain exactly one root session`);
    assert.equal(memberRow.session, expected.sessionId, `${expected.file} session mismatch`);
    assert.equal(memberRow.harness, expected.harness, `${expected.file} harness mismatch`);
  }
  const query = resolve(temporary, 'checks.sql');
  await writeFile(query, sql);
  const result = spawnSync(process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor'),
    ['--add-sql-package', STDLIB_PACKAGE_ARG, bundled, '-q', query], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout.trim().split('\n').at(-1)!.slice(1, -1));
  assert.equal(data.runs.length, 2);
  let nested = 0;
  for (const expected of manifest.recordings) {
    assert.equal(expected.correct, true);
    assert.equal(expected.testCount, 12);
    assert.deepEqual(expected.protocolIssues, []);
    assert.equal(expected.promptSha256, manifest.promptSha256);
    const run = data.runs.find((r: any) => r.session === expected.sessionId);
    assert.ok(run, `Missing session ${expected.sessionId}`);
    assert.equal(run.harness, expected.harness);
    const categories = data.categories.filter((c: any) => c.session === expected.sessionId);
    const prefix = expected.harness === 'pi' ? 'pi.' : 'claude.';
    assert.ok(categories.length > 0);
    assert.ok(categories.every((c: any) => c.category.split(',').every((value: string) => value.startsWith(prefix))),
      `${expected.harness} events use ${prefix} categories`);
    assert.ok(run.model === manifest.model || (expected.harness === 'pi' && run.model === manifest.piModel),
      `Unexpected model ${run.model} for ${expected.harness}`);
    assert.equal(run.provider, 'anthropic');
    assert.equal(run.responses, expected.primaryResponses);
    assert.equal(run.turns, 1);
    assert.equal(run.tools, expected.primaryExecutedCalls - expected.scriptCalls);
    assert.equal(run.input_tokens, expected.usage.input_tokens);
    assert.equal(run.output_tokens, expected.usage.output_tokens);
    assert.ok(Math.abs(run.duration_ms / 1000 - expected.wallSeconds) < 1e-6);
    assert.equal(run.incomplete, 0);
    assert.equal(run.subagents, 0);
    assert.equal(run.prompt.trim(), prompt.trim());
    assert.deepEqual(JSON.parse(run.labels ?? '[]'), expected.variant === 'pi-codemode' ? ['codemode'] : []);
    const usage = data.usage.find((r: any) => r.session === expected.sessionId);
    assert.equal(usage.cache_read_tokens, expected.usage.cache_read_tokens);
    assert.equal(usage.cache_write_tokens, expected.usage.cache_write_tokens);
    assert.deepEqual(data.tools.find((r: any) => r.session === expected.sessionId), {
      session: expected.sessionId, calls: expected.primaryExecutedCalls,
      scripts: expected.scriptCalls, nested: expected.nestedToolCalls,
    });
    const modelCalls = (data.model_calls ?? []).filter((r: any) => r.session === expected.sessionId);
    // Recordings predating the classification step (no classificationModel
    // in the manifest) have no model-call spans; only recordings made
    // with the Luna classification step must show them.
    const requiresLuna = manifest.classificationModel === 'openai/gpt-6-luna';
    if (expected.variant === 'pi-codemode' && requiresLuna) {
      assert.ok(modelCalls.length >= 1, 'Pi codemode session recorded Luna model calls');
      assert.ok(modelCalls.every((c: any) => c.provider === 'openai' && c.model === 'gpt-6-luna'),
        'Pi classification used openai/gpt-6-luna');
      assert.ok(modelCalls.every((c: any) => c.stop_reason === 'stop'),
        'Luna classifications completed');
    } else if (!requiresLuna) {
      assert.equal(modelCalls.length, 0, 'Pre-classification recording has no model-call spans');
    }
    nested += expected.nestedToolCalls;
  }
  assert.ok(nested > 0, 'The comparison includes calls executed by scripts');
  for (const key of ['script_children', 'script_flows', 'tool_flows']) assert.equal(data[key], nested, key);
  for (const key of ['missing_arguments', 'invalid_scripts', 'capture_loss']) assert.equal(data[key], 0, key);
  assert.deepEqual(data.errors, []);
} finally {
  await rm(temporary, {recursive: true, force: true});
}
console.log('PASS harness comparison: two sessions, prompts, identity, usage, scripts, nested tools, flows and capture health');

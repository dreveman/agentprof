// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {INCLUDE_CORE_MODULES_SQL, STDLIB_PACKAGE_ARG} from './stdlib-sql.ts';

const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const source = resolve('examples/pi-review-cost');
const manifest = JSON.parse(await readFile(resolve(source, 'recording.json'), 'utf8'));
const bundled = resolve('artifacts/examples/agentprof-review-cost-example.pftrace');
const bundledBytes = await readFile(bundled);

assert.equal(sha256(bundledBytes), manifest.tarSha256);
assert.equal(sha256(await readFile(resolve(source, 'prompt.txt'), 'utf8')), manifest.promptSha256);
for (const rec of manifest.recordings) {
  assert.equal(sha256(await readFile(resolve(source, rec.file))), rec.sha256);
}

const temporary = await mkdtemp(resolve(tmpdir(), 'agentprof-review-cost-'));
try {
  const query = resolve(temporary, 'check.sql');
  await writeFile(query, `${INCLUDE_CORE_MODULES_SQL}
    SELECT JSON_OBJECT(
      'errors', (SELECT COUNT(*) FROM stats WHERE severity='error' AND value>0),
      'local_paths', (SELECT COUNT(*) FROM args WHERE string_value GLOB '*/home/*'),
      'runs', (SELECT JSON_GROUP_ARRAY(JSON_OBJECT(
        'session', session, 'labels', session_labels, 'harness', harness, 'provider', provider, 'model', model,
        'responses', responses, 'tools', tools, 'turns', turns,
        'promptTokens', CAST(prompt_tokens AS INTEGER), 'cacheReadTokens', CAST(cache_read_tokens AS INTEGER),
        'outputTokens', CAST(output_tokens AS INTEGER), 'peakContext', CAST(peak_context AS INTEGER),
        'costUsd', ROUND(cost_usd, 6)
      )) FROM (SELECT * FROM dev_agentprof_root_sessions ORDER BY capture_id))
    ) AS result;`);
  const result = spawnSync(
    process.env.PERFETTO_TRACE_PROCESSOR ?? resolve('third_party/src/perfetto/tools/trace_processor'),
    ['--add-sql-package', STDLIB_PACKAGE_ARG, bundled, '-q', query],
    {encoding: 'utf8'},
  );
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout.trim().split('\n').at(-1)!.slice(1, -1));
  assert.equal(data.errors, 0);
  assert.equal(data.local_paths, 0);
  assert.equal(data.runs.length, 2);

  for (let i = 0; i < manifest.recordings.length; i++) {
    const exp = manifest.recordings[i];
    const got = data.runs[i];
    assert.equal(got.session, exp.sessionId);
    assert.equal(got.harness, manifest.harness);
    assert.equal(got.provider, manifest.provider);
    assert.equal(got.model, manifest.model);
    assert.equal(got.responses, exp.responses);
    assert.equal(got.tools, exp.tools);
    assert.equal(got.promptTokens, exp.promptTokens);
    assert.equal(got.cacheReadTokens, exp.cacheReadTokens);
    assert.equal(got.outputTokens, exp.outputTokens);
    assert.equal(got.peakContext, exp.peakContext);
    assert.ok(Math.abs(got.costUsd - exp.costUsd) < 1e-6, `${got.costUsd} != ${exp.costUsd}`);
  }
  console.log('PASS review-cost example: baseline vs winner traces, costs, tokens, and import health');
} finally {
  await rm(temporary, {recursive: true, force: true});
}

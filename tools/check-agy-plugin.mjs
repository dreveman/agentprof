// SPDX-License-Identifier: Apache-2.0
// Credential-free native Antigravity plugin structure, strict validation, and runtime checks.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {accessSync, constants as fsConstants, existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const pluginDir = resolve('packages/agy-tracing');
const manifest = JSON.parse(readFileSync(resolve(pluginDir, 'plugin.json'), 'utf8'));
assert.equal(manifest.$schema, 'https://antigravity.google/schemas/v1/plugin.json');
assert.equal(manifest.name, 'agentprof');
assert.equal(manifest.license, 'Apache-2.0');
assert.ok(existsSync(resolve(pluginDir, manifest.logo)), 'plugin logo file must exist');

const hooks = JSON.parse(readFileSync(resolve(pluginDir, 'hooks.json'), 'utf8'));
assert.ok(hooks.agentprof, 'hooks.json must define the agentprof hook group');
for (const event of ['SessionStart', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop']) {
  assert.ok(Array.isArray(hooks.agentprof[event]) && hooks.agentprof[event].length > 0, `hooks.json missing ${event}`);
}

const mcpConfig = JSON.parse(readFileSync(resolve(pluginDir, 'mcp_config.json'), 'utf8'));
assert.equal(mcpConfig.mcpServers?.agentprof?.command, 'node');

const bundle = resolve(pluginDir, 'scripts/agy-tracing.mjs');
accessSync(bundle, fsConstants.X_OK);

const help = spawnSync(process.execPath, [bundle, '--help'], {encoding: 'utf8'});
assert.equal(help.status, 0, help.stderr || help.stdout);
assert.ok(help.stdout.includes('agentprof-agy'));

const whichAgy = spawnSync('which', ['agy'], {encoding: 'utf8'});
const requireAgy = process.argv.includes('--require-agy');
if (whichAgy.status === 0) {
  const validate = spawnSync('agy', ['plugin', 'validate', '--strict', pluginDir], {encoding: 'utf8', timeout: 30_000});
  assert.equal(validate.status, 0, validate.stderr || validate.stdout || String(validate.error));
  console.log('PASS Antigravity native plugin manifest, hooks, MCP config, bundle, and `agy plugin validate --strict`');
} else if (requireAgy) {
  throw new Error('`agy` CLI is required with --require-agy but was not found on PATH');
} else {
  console.log('PASS Antigravity native plugin manifest, hooks, MCP config, and bundle (agy CLI not installed; skipped --strict)');
}

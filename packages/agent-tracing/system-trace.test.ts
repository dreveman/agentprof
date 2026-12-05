// SPDX-License-Identifier: Apache-2.0
import {afterEach, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {defaultConfig} from '../pi-tracing/extensions/pi-tracing/config.ts';
import {currentMachineIdentity} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {Recorder} from '../pi-tracing/extensions/pi-tracing/tracer.ts';
import {
  buildSystemTraceConfig,
  companionSystemTracePath,
  discoverSystemTraceCollector,
  probeSystemTraceCapabilities,
  resolveTiers,
  startDetachedSystemTraceSync,
  stopDetachedSystemTraceSync,
  systemTraceEnabled,
  systemTracePerfEnabled,
} from './system-trace.ts';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, {recursive: true, force: true});
});

test('systemTraceEnabled defaults to true and honors explicit opt-out values', () => {
  expect(systemTraceEnabled({})).toBe(true);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: ''})).toBe(true);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: '1'})).toBe(true);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: 'true'})).toBe(true);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: '0'})).toBe(false);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: 'false'})).toBe(false);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: 'OFF'})).toBe(false);
  expect(systemTraceEnabled({AGENTPROF_SYSTEM_TRACE: 'no'})).toBe(false);
  // CPU callstack sampling is opt-in.
  expect(systemTracePerfEnabled({})).toBe(false);
  expect(systemTracePerfEnabled({AGENTPROF_SYSTEM_TRACE_PERF: '0'})).toBe(false);
  expect(systemTracePerfEnabled({AGENTPROF_SYSTEM_TRACE_PERF: '1'})).toBe(true);
  expect(systemTracePerfEnabled({AGENTPROF_SYSTEM_TRACE_PERF: 'true'})).toBe(true);
});

test('companionSystemTracePath places .system.pftrace beside the agent trace', () => {
  expect(companionSystemTracePath('/tmp/run.pftrace')).toBe('/tmp/run.system.pftrace');
  expect(companionSystemTracePath('/tmp/run.system.pftrace')).toBe('/tmp/run.system.pftrace');
  expect(companionSystemTracePath('/tmp/run')).toBe('/tmp/run.system.pftrace');
});

test('probeSystemTraceCapabilities detects unsupported platforms and Linux capability tiers', () => {
  const mac = probeSystemTraceCapabilities({platform: 'darwin'});
  expect(mac.supported).toBe(false);
  expect(mac.reason).toContain('Linux only');

  const missing = probeSystemTraceCapabilities({
    platform: 'linux',
    discover: () => null,
  });
  expect(missing.supported).toBe(false);
  expect(missing.reason).toContain('tracebox');

  const unpriv = probeSystemTraceCapabilities({
    platform: 'linux',
    discover: () => ({path: '/usr/bin/tracebox', kind: 'tracebox'}),
    checkWritable: () => false,
    readText: () => '1\n',
    getuid: () => 1000,
  });
  expect(unpriv.supported).toBe(true);
  expect(unpriv.ftraceWritable).toBe(false);
  expect(unpriv.perfAvailable).toBe(false);
  expect(resolveTiers(unpriv, {enableIo: true})).toEqual({
    processStats: true,
    sysStats: true,
    ftraceSched: false,
    ftraceIo: false,
    perfCallstacks: false,
  });

  const priv = probeSystemTraceCapabilities({
    platform: 'linux',
    discover: () => ({path: '/usr/bin/tracebox', kind: 'tracebox'}),
    checkWritable: p => p === '/sys/kernel/tracing/tracing_on',
    readText: () => '0\n',
    getuid: () => 1000,
  });
  expect(priv.supported).toBe(true);
  expect(priv.tracefsPath).toBe('/sys/kernel/tracing');
  expect(priv.ftraceWritable).toBe(true);
  expect(priv.perfAvailable).toBe(true);
  // perfCallstacks stays off by default even when perfAvailable is true, and enables when opted in.
  expect(resolveTiers(priv, {enableIo: true})).toEqual({
    processStats: true,
    sysStats: true,
    ftraceSched: true,
    ftraceIo: true,
    perfCallstacks: false,
  });
  expect(resolveTiers(priv, {enablePerf: true}).perfCallstacks).toBe(true);
});

test('buildSystemTraceConfig emits CLOCK_BOOTTIME primary clock and requested data sources', () => {
  const base = buildSystemTraceConfig();
  expect(base).toContain('primary_trace_clock: BUILTIN_CLOCK_BOOTTIME');
  expect(base).toContain('name: "linux.process_stats"');
  expect(base).toContain('name: "linux.sys_stats"');
  expect(base).not.toContain('name: "linux.ftrace"');
  expect(base).not.toContain('name: "linux.perf"');

  const full = buildSystemTraceConfig({
    enableFtrace: true,
    enableIo: true,
    enablePerf: true,
    targetPid: 12345,
  });
  expect(full).toContain('name: "linux.ftrace"');
  expect(full).toContain('ftrace_events: "sched/sched_switch"');
  expect(full).toContain('ftrace_events: "sched/sched_process_exec"');
  expect(full).toContain('ftrace_events: "block/block_rq_issue"');
  expect(full).toContain('compact_sched: {');
  expect(full).toContain('name: "linux.perf"');
  expect(full).toContain('timestamp_clock: PERF_CLOCK_BOOTTIME');
  expect(full).toContain('target_pid: 12345');

  const bounded = buildSystemTraceConfig({durationMs: 60_000});
  expect(bounded).toContain('duration_ms: 60000');
});

test('discoverSystemTraceCollector uses explicit config or PATH only and ignores cwd ancestors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentprof-untrusted-repo-'));
  dirs.push(dir);
  const fakeBinDir = join(dir, 'third_party/src/perfetto/out/agentprof-native');
  const fakeBin = join(fakeBinDir, 'tracebox');
  await import('node:fs/promises').then(async fs => {
    await fs.mkdir(fakeBinDir, {recursive: true});
    await fs.writeFile(fakeBin, '#!/bin/sh\nexit 0\n', {mode: 0o755});
  });
  const savedCwd = process.cwd();
  try {
    process.chdir(dir);
    expect(discoverSystemTraceCollector({PATH: ''})).toBeNull();
    expect(discoverSystemTraceCollector({PATH: '', AGENTPROF_TRACEBOX: fakeBin})).toEqual({
      path: fakeBin,
      kind: 'tracebox',
    });
  } finally {
    process.chdir(savedCwd);
  }
});

const builtTracebox = resolve('third_party/src/perfetto/out/agentprof-native/tracebox');
const integrationEnv: NodeJS.ProcessEnv = existsSync(builtTracebox)
  ? {...process.env, AGENTPROF_TRACEBOX: process.env.AGENTPROF_TRACEBOX || builtTracebox}
  : process.env;
const tracebox = process.platform === 'linux' ? discoverSystemTraceCollector(integrationEnv) : null;
const traceProcessor = process.env.PERFETTO_TRACE_PROCESSOR ||
  resolve('third_party/src/perfetto/out/agentprof-native/trace_processor_shell');
const integrationTest = tracebox && existsSync(traceProcessor) ? test : test.skip;

integrationTest('real tracebox companion trace merges onto the same machine, upid, and BOOTTIME clock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentprof-systrace-merge-'));
  dirs.push(dir);
  const savedTracebox = process.env.AGENTPROF_TRACEBOX;
  if (!savedTracebox && tracebox) process.env.AGENTPROF_TRACEBOX = tracebox.path;
  try {
  const machineId = currentMachineIdentity().id;
  const agentPath = join(dir, 'run.pftrace');
  const systemPath = companionSystemTracePath(agentPath);

  // Recorder starts the companion system trace automatically by default when
  // supported on Linux and publishes <base>.system.pftrace alongside <base>.pftrace.
  const config = defaultConfig();
  config.sampleHz = 0;
  const recorder = new Recorder({
    config,
    outDir: dir,
    sessionTag: 'systrace-test',
    identity: {
      pid: process.pid,
      processName: 'bun-test',
      labels: ['session:systrace-merge'],
      mainThread: {tid: process.pid, name: 'bun-test'},
    },
    machineId,
    collectChildren: true,
  });
  const recStart = await recorder.start('systrace-merge', agentPath);
  expect(recStart.started, recStart.message).toBe(true);
  const span = recorder.beginSlice({
    cat: 'agent',
    trackUuid: recorder.trackSet()!.sessionUuid,
    name: 'agent-work',
  });
  await new Promise(r => setTimeout(r, 600));
  if (span !== null) recorder.emitEnd(span);
  const manifest = await recorder.stop('done');
  expect(manifest?.path).toBe(agentPath);
  expect(manifest?.systemTracePath).toBe(systemPath);
  expect(existsSync(systemPath)).toBe(true);

  const archive = join(dir, 'combined.tar');
  const tar = spawnSync('tar', ['-cf', archive, '-C', dir, basename(agentPath), basename(systemPath)], {encoding: 'utf8'});
  expect(tar.status).toBe(0);

  const sql = `
    SELECT CASE WHEN
      (SELECT COUNT(*) FROM __intrinsic_trace_file WHERE trace_type = 'proto') = 2 AND
      (SELECT COUNT(*) FROM machine) = 1 AND
      (SELECT int_value FROM metadata WHERE name = 'trace_time_clock_id') = 6 AND
      (SELECT COUNT(*) FROM process WHERE pid = ${process.pid}) = 1 AND
      (SELECT COUNT(*) FROM slice WHERE name = 'agent-work') = 1 AND
      (SELECT COUNT(*) FROM counter) > 0 AND
      COALESCE((
        SELECT SUM(value) FROM stats WHERE name IN (
          'clock_sync_unrelatable_clock_domains',
          'clock_sync_failure_no_path',
          'clock_sync_failure_undeferrable_packet_loss',
          'trace_sorter_negative_timestamp_dropped'
        )
      ), 0) = 0
    THEN 'SYSTEM_MERGE_OK' ELSE 'SYSTEM_MERGE_BAD' END AS result;
  `;
  const tp = spawnSync(traceProcessor, [archive, '-Q', sql], {encoding: 'utf8'});
  expect(tp.status, `${tp.stdout}\n${tp.stderr}`).toBe(0);
  if (!tp.stdout.includes('SYSTEM_MERGE_OK')) {
    const diag = spawnSync(traceProcessor, [archive, '-Q', `
      SELECT
        (SELECT GROUP_CONCAT(id || ':' || COALESCE(raw_id, -1)) FROM machine) AS machines,
        (SELECT COUNT(*) FROM process WHERE pid = ${process.pid}) AS matching_procs,
        (SELECT int_value FROM metadata WHERE name = 'trace_time_clock_id') AS clock_id,
        (SELECT GROUP_CONCAT(name || ':' || value) FROM stats WHERE value != 0 AND name GLOB '*clock*') AS clock_errors;
    `], {encoding: 'utf8'});
    throw new Error(`Expected SYSTEM_MERGE_OK, got:\n${tp.stdout}\n${diag.stdout}`);
  }
  } finally {
    if (savedTracebox === undefined) delete process.env.AGENTPROF_TRACEBOX;
    else process.env.AGENTPROF_TRACEBOX = savedTracebox;
  }
});

integrationTest('detached companion tracebox starts, replaces prior pid cleanly, stops, stamps machine_id, and cleans up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentprof-detached-sys-'));
  dirs.push(dir);
  const stateDir = join(dir, 'capture');
  const outputPath = join(dir, 'detached.system.pftrace');
  const env = {...integrationEnv, AGENTPROF_SYSTEM_TRACE: '1'};
  const first = startDetachedSystemTraceSync(stateDir, {
    machineId: currentMachineIdentity().id,
    targetPid: process.pid,
    durationMs: 30_000,
    env,
  });
  expect(first.started, first.warning).toBe(true);
  const second = startDetachedSystemTraceSync(stateDir, {
    machineId: currentMachineIdentity().id,
    targetPid: process.pid,
    durationMs: 30_000,
    env,
  });
  expect(second.started, second.warning).toBe(true);
  // Previous detached tracebox must have been stopped before replacing state
  // (it may remain as an unreaped zombie owned by this test process on Linux).
  let firstActive = false;
  try {
    process.kill(first.pid!, 0);
    const statText = (await import('node:fs')).readFileSync(`/proc/${first.pid!}/stat`, 'utf8');
    const stateChar = statText.slice(statText.lastIndexOf(')') + 1).trimStart()[0];
    firstActive = stateChar !== 'Z' && stateChar !== 'X';
  } catch {
    firstActive = false;
  }
  expect(firstActive).toBe(false);
  await new Promise(r => setTimeout(r, 800));
  const stopped = stopDetachedSystemTraceSync(stateDir, outputPath);
  expect(stopped?.saved, stopped?.warning).toBe(true);
  expect(stopped?.path).toBe(outputPath);
  expect(stopped?.bytes).toBeGreaterThan(0);
  expect(existsSync(outputPath)).toBe(true);
  expect(existsSync(join(stateDir, 'system-trace.json'))).toBe(false);
});

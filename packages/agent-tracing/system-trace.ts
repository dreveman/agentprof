// SPDX-License-Identifier: Apache-2.0
// Companion Linux system-trace collector backed by Perfetto tracebox.
// Captures CPU scheduling, process lifecycle, and host/process resource stats
// into a separate <base>.system.pftrace file on CLOCK_BOOTTIME with the host's
// boot-derived machine_id stamped onto every TracePacket.

import {spawn, type ChildProcess} from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {currentMachineIdentity} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {processStartMarker, sameProcess} from './process-identity.ts';
import {stampMachineIdFile, stampMachineIdInBytes} from './stamp-machine-id.ts';

export type CollectorKind = 'tracebox' | 'perfetto';

export interface SystemTraceTiers {
  processStats: boolean;
  sysStats: boolean;
  ftraceSched: boolean;
  ftraceIo: boolean;
  perfCallstacks: boolean;
}

export interface SystemTraceCapabilities {
  supported: boolean;
  platform: NodeJS.Platform;
  collector: string | null;
  collectorKind: CollectorKind | null;
  tracefsPath: string | null;
  ftraceWritable: boolean;
  perfEventParanoid: number | null;
  perfAvailable: boolean;
  reason?: string;
}

export interface SystemTraceConfigOptions {
  bufferSizeKb?: number;
  maxFileBytes?: number;
  durationMs?: number;
  fileWritePeriodMs?: number;
  processStatsPollMs?: number;
  sysStatsPollMs?: number;
  scanAllProcessesOnStart?: boolean;
  enableFtrace?: boolean;
  enableIo?: boolean;
  enablePerf?: boolean;
  perfFrequencyHz?: number;
  targetPid?: number;
}

export interface StartSystemTraceOptions {
  /** Final path for the companion .system.pftrace file (may also be supplied at stop()). */
  outputPath?: string;
  /** Convenience: derive outputPath via companionSystemTracePath(agentTracePath). */
  agentTracePath?: string;
  machineId?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  enableIo?: boolean;
  enablePerf?: boolean;
  requireSched?: boolean;
  scanAllProcessesOnStart?: boolean;
  targetPid?: number;
  bufferSizeKb?: number;
  maxFileBytes?: number;
  durationMs?: number;
  startupTimeoutMs?: number;
}

export interface SystemTraceStopResult {
  saved: boolean;
  path?: string;
  bytes?: number;
  packets?: number;
  stamped?: number;
  tiers: SystemTraceTiers;
  warning?: string;
}

export interface SystemTraceSession {
  readonly outputPath?: string;
  readonly tiers: SystemTraceTiers;
  readonly capabilities: SystemTraceCapabilities;
  readonly active: () => boolean;
  stop(options?: {outputPath?: string; timeoutMs?: number}): Promise<SystemTraceStopResult>;
  abort(): Promise<void>;
}

export interface StartSystemTraceResult {
  started: boolean;
  session?: SystemTraceSession;
  capabilities: SystemTraceCapabilities;
  tiers: SystemTraceTiers;
  warning?: string;
}

const TRUE_VALUES = new Set(['1', 'true', 'on', 'yes']);
const FALSE_VALUES = new Set(['0', 'false', 'off', 'no']);
const TRACEFS_CANDIDATES = ['/sys/kernel/tracing', '/sys/kernel/debug/tracing'];
const DEFAULT_DETACHED_DURATION_MS = 60 * 60 * 1000;

/** Companion system tracing is enabled by default whenever supported, and
 * disabled only when AGENTPROF_SYSTEM_TRACE is explicitly set to 0/false/off/no. */
export function systemTraceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AGENTPROF_SYSTEM_TRACE?.trim().toLowerCase();
  if (!raw) return true;
  return !FALSE_VALUES.has(raw);
}

/** CPU callstack sampling via linux.perf is opt-in (AGENTPROF_SYSTEM_TRACE_PERF=1
 * or --profile-cpu) to avoid per-CPU unwinding overhead and trace bloat when
 * scheduling and resource counters suffice. */
export function systemTracePerfEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AGENTPROF_SYSTEM_TRACE_PERF?.trim().toLowerCase();
  if (!raw) return false;
  return TRUE_VALUES.has(raw);
}

/** Derive the companion system trace path next to an agent trace path. */
export function companionSystemTracePath(agentTracePath: string): string {
  if (agentTracePath.endsWith('.system.pftrace')) return agentTracePath;
  if (agentTracePath.endsWith('.pftrace')) {
    return `${agentTracePath.slice(0, -'.pftrace'.length)}.system.pftrace`;
  }
  return `${agentTracePath}.system.pftrace`;
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isWritable(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string, pathEnv: string | undefined): string | null {
  if (!pathEnv) return null;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function discoverSystemTraceCollector(
  env: NodeJS.ProcessEnv = process.env,
): {path: string; kind: CollectorKind} | null {
  for (const key of ['AGENTPROF_TRACEBOX', 'PERFETTO_TRACEBOX'] as const) {
    const configured = env[key]?.trim();
    if (configured && isExecutable(configured)) {
      return {path: configured, kind: 'tracebox'};
    }
  }
  const onPath = findOnPath('tracebox', env.PATH);
  if (onPath) return {path: onPath, kind: 'tracebox'};
  const perfetto = findOnPath('perfetto', env.PATH);
  const consumerSock = env.PERFETTO_CONSUMER_SOCK_NAME?.trim() || '/tmp/perfetto-consumer';
  if (perfetto && existsSync(consumerSock)) {
    return {path: perfetto, kind: 'perfetto'};
  }
  return null;
}

export interface ProbeDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  discover?: typeof discoverSystemTraceCollector;
  checkWritable?: (path: string) => boolean;
  readText?: (path: string) => string;
  getuid?: () => number;
}

export function probeSystemTraceCapabilities(deps: ProbeDependencies = {}): SystemTraceCapabilities {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  if (platform !== 'linux') {
    return {
      supported: false,
      platform,
      collector: null,
      collectorKind: null,
      tracefsPath: null,
      ftraceWritable: false,
      perfEventParanoid: null,
      perfAvailable: false,
      reason: `companion system tracing via tracebox is currently supported on Linux only (host: ${platform})`,
    };
  }
  const discover = deps.discover ?? discoverSystemTraceCollector;
  const found = discover(env);
  if (!found) {
    return {
      supported: false,
      platform,
      collector: null,
      collectorKind: null,
      tracefsPath: null,
      ftraceWritable: false,
      perfEventParanoid: null,
      perfAvailable: false,
      reason: 'tracebox binary not found (install tracebox, build via `python3 tools/perfetto build-tracebox`, or set AGENTPROF_TRACEBOX)',
    };
  }
  const checkWritable = deps.checkWritable ?? isWritable;
  let tracefsPath: string | null = null;
  let ftraceWritable = false;
  for (const base of TRACEFS_CANDIDATES) {
    if (checkWritable(join(base, 'tracing_on'))) {
      tracefsPath = base;
      ftraceWritable = true;
      break;
    }
  }
  const readText = deps.readText ?? ((p: string) => readFileSync(p, 'utf8'));
  let perfEventParanoid: number | null = null;
  try {
    const raw = readText('/proc/sys/kernel/perf_event_paranoid').trim();
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed)) perfEventParanoid = parsed;
  } catch {
    // Procfs entry unavailable.
  }
  const uid = (deps.getuid ?? process.getuid)?.();
  // Perfetto's traced_perf opens per-CPU perf_event_open handles, which require
  // root (CAP_PERFMON) or perf_event_paranoid <= 0 on Linux.
  const perfAvailable = uid === 0 || (perfEventParanoid !== null && perfEventParanoid <= 0);
  return {
    supported: true,
    platform,
    collector: found.path,
    collectorKind: found.kind,
    tracefsPath,
    ftraceWritable,
    perfEventParanoid,
    perfAvailable,
  };
}

/** Build a Perfetto textproto TraceConfig for companion system tracing.
 * Always declares BUILTIN_CLOCK_BOOTTIME as primary_trace_clock so events share
 * one monotonic clock domain with AgentProf recordings. */
export function buildSystemTraceConfig(options: SystemTraceConfigOptions = {}): string {
  const bufferSizeKb = Math.max(4096, Math.round(options.bufferSizeKb ?? 32768));
  const maxFileBytes = Math.max(4 * 1024 * 1024, Math.round(options.maxFileBytes ?? 256 * 1024 * 1024));
  const durationMs = options.durationMs !== undefined && Number.isFinite(options.durationMs) && options.durationMs > 0
    ? Math.max(1000, Math.round(options.durationMs))
    : undefined;
  const fileWritePeriodMs = Math.max(200, Math.round(options.fileWritePeriodMs ?? 500));
  const processStatsPollMs = Math.max(100, Math.round(options.processStatsPollMs ?? 250));
  const sysStatsPollMs = Math.max(100, Math.round(options.sysStatsPollMs ?? 250));
  const scanAll = options.scanAllProcessesOnStart ?? true;
  const enableFtrace = options.enableFtrace ?? false;
  const enableIo = enableFtrace && (options.enableIo ?? false);
  const enablePerf = options.enablePerf ?? false;
  const perfFrequencyHz = Math.max(10, Math.min(1000, Math.round(options.perfFrequencyHz ?? 99)));

  const lines: string[] = [
    'buffers: {',
    `  size_kb: ${bufferSizeKb}`,
    '  fill_policy: RING_BUFFER',
    '}',
    ...(durationMs !== undefined ? [`duration_ms: ${durationMs}`] : []),
    'write_into_file: true',
    `file_write_period_ms: ${fileWritePeriodMs}`,
    `flush_period_ms: ${Math.max(500, fileWritePeriodMs * 2)}`,
    `max_file_size_bytes: ${maxFileBytes}`,
    'builtin_data_sources: {',
    '  primary_trace_clock: BUILTIN_CLOCK_BOOTTIME',
    '  snapshot_interval_ms: 5000',
    '}',
    'data_sources: {',
    '  config: {',
    '    name: "linux.process_stats"',
    '    process_stats_config: {',
    `      scan_all_processes_on_start: ${scanAll ? 'true' : 'false'}`,
    '      record_thread_names: false',
    `      proc_stats_poll_ms: ${processStatsPollMs}`,
    '    }',
    '  }',
    '}',
    'data_sources: {',
    '  config: {',
    '    name: "linux.sys_stats"',
    '    sys_stats_config: {',
    `      stat_period_ms: ${sysStatsPollMs}`,
    '      stat_counters: STAT_CPU_TIMES',
    '      stat_counters: STAT_FORK_COUNT',
    '      meminfo_period_ms: 500',
    '      vmstat_period_ms: 500',
    '      cpufreq_period_ms: 500',
    '    }',
    '  }',
    '}',
  ];

  if (enableFtrace) {
    const ftraceEvents = [
      'sched/sched_switch',
      'sched/sched_waking',
      'sched/sched_wakeup_new',
      'sched/sched_blocked_reason',
      'sched/sched_process_fork',
      'sched/sched_process_exec',
      'sched/sched_process_exit',
      'task/task_newtask',
      'task/task_rename',
    ];
    if (enableIo) {
      ftraceEvents.push(
        'block/block_rq_issue',
        'block/block_rq_complete',
        'filemap/mm_filemap_add_to_page_cache',
      );
    }
    lines.push(
      'data_sources: {',
      '  config: {',
      '    name: "linux.ftrace"',
      '    ftrace_config: {',
      ...ftraceEvents.map(ev => `      ftrace_events: "${ev}"`),
      '      compact_sched: {',
      '        enabled: true',
      '      }',
      '      buffer_size_kb: 2048',
      '      drain_period_ms: 250',
      '    }',
      '  }',
      '}',
    );
  }

  if (enablePerf) {
    lines.push(
      'data_sources: {',
      '  config: {',
      '    name: "linux.perf"',
      '    perf_event_config: {',
      '      timebase: {',
      `        frequency: ${perfFrequencyHz}`,
      '        timestamp_clock: PERF_CLOCK_BOOTTIME',
      '      }',
      '      callstack_sampling: {',
      ...(options.targetPid && Number.isInteger(options.targetPid) && options.targetPid > 0
        ? ['        scope: {', `          target_pid: ${options.targetPid}`, '        }']
        : []),
      '      }',
      '    }',
      '  }',
      '}',
    );
  }

  return `${lines.join('\n')}\n`;
}

export function resolveTiers(
  capabilities: SystemTraceCapabilities,
  options: {enableIo?: boolean; enablePerf?: boolean} = {},
): SystemTraceTiers {
  if (!capabilities.supported) {
    return {processStats: false, sysStats: false, ftraceSched: false, ftraceIo: false, perfCallstacks: false};
  }
  const ftraceSched = capabilities.ftraceWritable;
  return {
    processStats: true,
    sysStats: true,
    ftraceSched,
    ftraceIo: ftraceSched && options.enableIo === true,
    perfCallstacks: capabilities.perfAvailable && options.enablePerf === true,
  };
}

/** Start a companion Perfetto tracebox system trace. Never throws on missing
 * platform support or permissions unless requireSched is true; returns
 * {started: false, warning} so callers can continue agent tracing safely. */
export async function startSystemTrace(options: StartSystemTraceOptions = {}): Promise<StartSystemTraceResult> {
  const env = options.env ?? process.env;
  const capabilities = probeSystemTraceCapabilities({env, cwd: options.cwd});
  const tiers = resolveTiers(capabilities, {
    enableIo: options.enableIo,
    enablePerf: options.enablePerf ?? systemTracePerfEnabled(env),
  });
  if (!capabilities.supported || !capabilities.collector) {
    return {started: false, capabilities, tiers, warning: capabilities.reason};
  }
  if (options.requireSched && !tiers.ftraceSched) {
    return {
      started: false,
      capabilities,
      tiers,
      warning: 'kernel ftrace scheduling requested (--require-sched) but tracefs is not writable',
    };
  }

  const resolvedOutput = options.outputPath ??
    (options.agentTracePath ? companionSystemTracePath(options.agentTracePath) : undefined);
  if (resolvedOutput) {
    try {
      await lstat(resolvedOutput);
      return {started: false, capabilities, tiers, warning: `system trace already exists: ${resolvedOutput}`};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return {started: false, capabilities, tiers, warning: String(error)};
      }
    }
  }

  const workDir = await mkdtemp(join(tmpdir(), 'agentprof-systrace-'));
  const configPath = join(workDir, 'config.pbtxt');
  const rawPath = join(workDir, 'raw.pftrace');
  const configText = buildSystemTraceConfig({
    bufferSizeKb: options.bufferSizeKb,
    maxFileBytes: options.maxFileBytes,
    durationMs: options.durationMs,
    scanAllProcessesOnStart: options.scanAllProcessesOnStart,
    enableFtrace: tiers.ftraceSched,
    enableIo: tiers.ftraceIo,
    enablePerf: tiers.perfCallstacks,
    targetPid: options.targetPid,
  });
  await writeFile(configPath, configText, {mode: 0o600});

  const childEnv: NodeJS.ProcessEnv = {...env};
  if (capabilities.collectorKind === 'tracebox') {
    childEnv.PERFETTO_CONSUMER_SOCK_NAME = join(workDir, 'c.sock');
    childEnv.PERFETTO_PRODUCER_SOCK_NAME = join(workDir, 'p.sock');
  }

  const child: ChildProcess = spawn(
    capabilities.collector,
    ['--txt', '-c', configPath, '-o', rawPath],
    {env: childEnv, stdio: ['ignore', 'pipe', 'pipe']},
  );

  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let stderrTail = '';
  let readyResolve: (() => void) | undefined;
  let exitResolve: (() => void) | undefined;

  const exitPromise = new Promise<void>(resolveExit => {
    exitResolve = resolveExit;
  });
  const readyPromise = new Promise<void>(resolveReady => {
    readyResolve = resolveReady;
  });

  const appendStderr = (chunk: Buffer | string) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-4096);
    if (text.includes('Configured tracing session') || text.includes('starting tracing')) {
      readyResolve?.();
    }
  };
  child.stderr?.on('data', appendStderr);
  child.stdout?.on('data', appendStderr);
  child.once('error', err => {
    stderrTail = (stderrTail + `\n${String(err)}`).slice(-4096);
    exited = true;
    readyResolve?.();
    exitResolve?.();
  });
  child.once('exit', (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
    readyResolve?.();
    exitResolve?.();
  });

  const startupTimeoutMs = options.startupTimeoutMs ?? 1500;
  await Promise.race([
    readyPromise,
    new Promise<void>(r => setTimeout(r, startupTimeoutMs)),
  ]);

  if (exited) {
    await rm(workDir, {recursive: true, force: true}).catch(() => {});
    const detail = stderrTail.trim().split('\n').slice(-3).join(' | ');
    return {
      started: false,
      capabilities,
      tiers,
      warning: `system trace collector exited early (code=${exitCode}, signal=${exitSignal})${detail ? `: ${detail}` : ''}`,
    };
  }

  let stopped = false;
  const machineId = options.machineId ?? currentMachineIdentity().id;

  const cleanup = async () => {
    await rm(workDir, {recursive: true, force: true}).catch(() => {});
  };

  const session: SystemTraceSession = {
    outputPath: resolvedOutput,
    tiers,
    capabilities,
    active: () => !stopped && !exited,
    async abort() {
      if (stopped) return;
      stopped = true;
      if (!exited) {
        try {child.kill('SIGKILL');} catch {}
        await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, 1000))]);
      }
      await cleanup();
    },
    async stop(stopOptions = {}) {
      if (stopped) {
        return {saved: false, tiers, warning: 'system trace session already stopped'};
      }
      stopped = true;
      const finalPath = stopOptions.outputPath ?? resolvedOutput;
      const timeoutMs = stopOptions.timeoutMs ?? 6000;
      if (!exited) {
        try {child.kill('SIGTERM');} catch {}
        await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, timeoutMs))]);
        if (!exited) {
          try {child.kill('SIGKILL');} catch {}
          await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, 1000))]);
        }
      }
      try {
        if (!finalPath) {
          return {saved: false, tiers, warning: 'no output path provided for companion system trace'};
        }
        const rawStat = await stat(rawPath).catch(() => null);
        if (!rawStat || rawStat.size === 0) {
          const detail = stderrTail.trim().split('\n').slice(-2).join(' | ');
          return {
            saved: false,
            tiers,
            warning: `companion system trace produced no output${detail ? `: ${detail}` : ''}`,
          };
        }
        await mkdir(dirname(finalPath), {recursive: true});
        const stamped = await stampMachineIdFile(rawPath, finalPath, machineId);
        return {
          saved: true,
          path: finalPath,
          bytes: stamped.bytes,
          packets: stamped.packets,
          stamped: stamped.stamped,
          tiers,
        };
      } catch (error) {
        return {saved: false, tiers, warning: `failed to publish companion system trace: ${String(error)}`};
      } finally {
        await cleanup();
      }
    },
  };

  const warning = !tiers.ftraceSched
    ? 'tracefs is not writable; collecting process_stats and sys_stats without kernel CPU scheduling'
    : undefined;
  return {started: true, session, capabilities, tiers, warning};
}

interface DetachedSystemTraceState {
  pid: number;
  startMarker?: string;
  workDir: string;
  rawPath: string;
  machineId: number;
  tiers: SystemTraceTiers;
}

const DETACHED_STATE_FILE = 'system-trace.json';

function isZombieProcess(pid: number): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const statText = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = statText.lastIndexOf(')');
    if (close < 0) return false;
    const state = statText.slice(close + 1).trimStart()[0];
    return state === 'Z' || state === 'X';
  } catch {
    return false;
  }
}

function isDetachedProcessRunning(pid: number, startMarker?: string): boolean {
  return sameProcess(pid, startMarker) && !isZombieProcess(pid);
}

function sleepSync(ms: number): void {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

/** Start a detached companion tracebox process whose metadata is persisted in
 * stateDir/system-trace.json so a later hook or finalizer process can stop and
 * publish it cleanly. Non-fatal on unsupported hosts or errors. */
export function startDetachedSystemTraceSync(
  stateDir: string,
  options: Omit<StartSystemTraceOptions, 'outputPath' | 'agentTracePath' | 'startupTimeoutMs'> = {},
): {started: boolean; pid?: number; tiers: SystemTraceTiers; warning?: string} {
  const env = options.env ?? process.env;
  if (!systemTraceEnabled(env)) {
    return {
      started: false,
      tiers: {processStats: false, sysStats: false, ftraceSched: false, ftraceIo: false, perfCallstacks: false},
    };
  }
  const capabilities = probeSystemTraceCapabilities({env, cwd: options.cwd});
  const tiers = resolveTiers(capabilities, {
    enableIo: options.enableIo,
    enablePerf: options.enablePerf ?? systemTracePerfEnabled(env),
  });
  if (!capabilities.supported || !capabilities.collector) {
    return {started: false, tiers, warning: capabilities.reason};
  }
  let workDir: string | undefined;
  try {
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    const stateFile = join(stateDir, DETACHED_STATE_FILE);
    // Stop and clean up any prior detached collector recorded in stateDir so
    // restarting a capture never orphans a background tracebox process.
    if (existsSync(stateFile)) {
      let prior: DetachedSystemTraceState | undefined;
      try {prior = JSON.parse(readFileSync(stateFile, 'utf8')) as DetachedSystemTraceState;} catch {}
      try {unlinkSync(stateFile);} catch {}
      if (prior) {
        if (isDetachedProcessRunning(prior.pid, prior.startMarker)) {
          try {process.kill(prior.pid, 'SIGTERM');} catch {}
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline && isDetachedProcessRunning(prior.pid, prior.startMarker)) {
            sleepSync(25);
          }
          if (isDetachedProcessRunning(prior.pid, prior.startMarker)) {
            try {process.kill(prior.pid, 'SIGKILL');} catch {}
            const killDeadline = Date.now() + 500;
            while (Date.now() < killDeadline && isDetachedProcessRunning(prior.pid, prior.startMarker)) {
              sleepSync(20);
            }
          }
        }
        if (prior.workDir) {
          try {rmSync(prior.workDir, {recursive: true, force: true});} catch {}
        }
      }
    }
    workDir = mkdtempSync(join(tmpdir(), 'agentprof-systrace-'));
    const configPath = join(workDir, 'config.pbtxt');
    const rawPath = join(workDir, 'raw.pftrace');
    writeFileSync(
      configPath,
      buildSystemTraceConfig({
        bufferSizeKb: options.bufferSizeKb,
        maxFileBytes: options.maxFileBytes,
        durationMs: options.durationMs ?? DEFAULT_DETACHED_DURATION_MS,
        scanAllProcessesOnStart: options.scanAllProcessesOnStart,
        enableFtrace: tiers.ftraceSched,
        enableIo: tiers.ftraceIo,
        enablePerf: tiers.perfCallstacks,
        targetPid: options.targetPid,
      }),
      {mode: 0o600},
    );
    const childEnv: NodeJS.ProcessEnv = {...env};
    if (capabilities.collectorKind === 'tracebox') {
      childEnv.PERFETTO_CONSUMER_SOCK_NAME = join(workDir, 'c.sock');
      childEnv.PERFETTO_PRODUCER_SOCK_NAME = join(workDir, 'p.sock');
    }
    const child = spawn(
      capabilities.collector,
      ['--txt', '-c', configPath, '-o', rawPath],
      {env: childEnv, detached: true, stdio: 'ignore', windowsHide: true},
    );
    if (child.pid === undefined) {
      rmSync(workDir, {recursive: true, force: true});
      return {started: false, tiers, warning: 'failed to spawn detached tracebox collector'};
    }
    child.unref();
    const state: DetachedSystemTraceState = {
      pid: child.pid,
      startMarker: processStartMarker(child.pid),
      workDir,
      rawPath,
      machineId: options.machineId ?? currentMachineIdentity().id,
      tiers,
    };
    writeFileSync(join(stateDir, DETACHED_STATE_FILE), JSON.stringify(state), {mode: 0o600});
    return {
      started: true,
      pid: child.pid,
      tiers,
      warning: !tiers.ftraceSched
        ? 'tracefs is not writable; collecting process_stats and sys_stats without kernel CPU scheduling'
        : undefined,
    };
  } catch (error) {
    if (workDir) {
      try {rmSync(workDir, {recursive: true, force: true});} catch {}
    }
    return {started: false, tiers, warning: String(error)};
  }
}

/** Synchronously stop a detached companion system trace recorded in stateDir
 * and publish it atomically to outputPath with stamped machine_id. */
export function stopDetachedSystemTraceSync(
  stateDir: string,
  outputPath: string,
  timeoutMs = 5000,
): SystemTraceStopResult | undefined {
  const stateFile = join(stateDir, DETACHED_STATE_FILE);
  if (!existsSync(stateFile)) return undefined;
  let state: DetachedSystemTraceState;
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8')) as DetachedSystemTraceState;
  } catch {
    try {unlinkSync(stateFile);} catch {}
    return undefined;
  }
  try {unlinkSync(stateFile);} catch {}
  try {
    if (isDetachedProcessRunning(state.pid, state.startMarker)) {
      try {process.kill(state.pid, 'SIGTERM');} catch {}
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
        sleepSync(25);
      }
      if (isDetachedProcessRunning(state.pid, state.startMarker)) {
        try {process.kill(state.pid, 'SIGKILL');} catch {}
        const killDeadline = Date.now() + 500;
        while (Date.now() < killDeadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
          sleepSync(20);
        }
      }
    }
    if (!existsSync(state.rawPath) || statSync(state.rawPath).size === 0) {
      return {saved: false, tiers: state.tiers, warning: 'companion system trace produced no output'};
    }
    if (existsSync(outputPath)) {
      return {saved: false, tiers: state.tiers, warning: `system trace already exists: ${outputPath}`};
    }
    mkdirSync(dirname(outputPath), {recursive: true});
    const raw = readFileSync(state.rawPath);
    const stamped = stampMachineIdInBytes(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), state.machineId);
    const tempPath = `${outputPath}.part`;
    writeFileSync(tempPath, stamped, {flag: 'wx', mode: 0o600});
    try {
      linkSync(tempPath, outputPath);
    } finally {
      try {unlinkSync(tempPath);} catch {}
    }
    return {saved: true, path: outputPath, bytes: stamped.length, tiers: state.tiers};
  } catch (error) {
    return {saved: false, tiers: state.tiers, warning: `failed to publish companion system trace: ${String(error)}`};
  } finally {
    try {rmSync(state.workDir, {recursive: true, force: true});} catch {}
  }
}

/** Asynchronously stop a detached companion system trace recorded in stateDir
 * and stream-publish it atomically to outputPath with stamped machine_id. */
export async function stopDetachedSystemTrace(
  stateDir: string,
  outputPath: string,
  timeoutMs = 5000,
): Promise<SystemTraceStopResult | undefined> {
  const stateFile = join(stateDir, DETACHED_STATE_FILE);
  let state: DetachedSystemTraceState;
  try {
    state = JSON.parse(await readFile(stateFile, 'utf8')) as DetachedSystemTraceState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    await rm(stateFile, {force: true}).catch(() => {});
    return undefined;
  }
  await rm(stateFile, {force: true}).catch(() => {});
  try {
    if (isDetachedProcessRunning(state.pid, state.startMarker)) {
      try {process.kill(state.pid, 'SIGTERM');} catch {}
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
        await new Promise(r => setTimeout(r, 25));
      }
      if (isDetachedProcessRunning(state.pid, state.startMarker)) {
        try {process.kill(state.pid, 'SIGKILL');} catch {}
        const killDeadline = Date.now() + 500;
        while (Date.now() < killDeadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
          await new Promise(r => setTimeout(r, 20));
        }
      }
    }
    const rawStat = await stat(state.rawPath).catch(() => null);
    if (!rawStat || rawStat.size === 0) {
      return {saved: false, tiers: state.tiers, warning: 'companion system trace produced no output'};
    }
    await mkdir(dirname(outputPath), {recursive: true});
    const stamped = await stampMachineIdFile(state.rawPath, outputPath, state.machineId);
    return {
      saved: true,
      path: outputPath,
      bytes: stamped.bytes,
      packets: stamped.packets,
      stamped: stamped.stamped,
      tiers: state.tiers,
    };
  } catch (error) {
    return {saved: false, tiers: state.tiers, warning: `failed to publish companion system trace: ${String(error)}`};
  } finally {
    await rm(state.workDir, {recursive: true, force: true}).catch(() => {});
  }
}

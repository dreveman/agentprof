// SPDX-License-Identifier: Apache-2.0
// Standalone and wrapper CLI for recording a companion Linux system trace
// (separate .system.pftrace file on CLOCK_BOOTTIME with stamped machine_id).

import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {
  companionSystemTracePath,
  probeSystemTraceCapabilities,
  resolveTiers,
  startSystemTrace,
} from '../packages/agent-tracing/system-trace.ts';

function usage(): string {
  return [
    'Usage:',
    '  bun tools/record-system.ts --check',
    '  bun tools/record-system.ts --output OUTPUT.system.pftrace [--io] [--profile-cpu] [--require-sched] [-- COMMAND [ARGS...]]',
    '',
    'Records a companion Perfetto system trace (CPU scheduling, process lifecycle,',
    'and host/process resource stats) on CLOCK_BOOTTIME with the host machine_id.',
    'When COMMAND is given, records for the duration of COMMAND (setting',
    'AGENTPROF_SYSTEM_TRACE=0 in the child to avoid duplicate collectors) and',
    'exits with COMMAND\'s status. Without COMMAND, records until Ctrl+C.',
  ].join('\n');
}

const rawArgs = process.argv.slice(2);
const separator = rawArgs.indexOf('--');
const flagArgs = separator >= 0 ? rawArgs.slice(0, separator) : rawArgs;
const commandArgs = separator >= 0 ? rawArgs.slice(separator + 1) : [];

let outputPath: string | undefined;
let checkOnly = false;
let enableIo = false;
let enablePerf = false;
let requireSched = false;

for (let i = 0; i < flagArgs.length; i++) {
  const arg = flagArgs[i]!;
  if (arg === '-h' || arg === '--help') {
    console.log(usage());
    process.exit(0);
  } else if (arg === '--check') {
    checkOnly = true;
  } else if (arg === '--io') {
    enableIo = true;
  } else if (arg === '--profile-cpu') {
    enablePerf = true;
  } else if (arg === '--require-sched') {
    requireSched = true;
  } else if (arg === '-o' || arg === '--output') {
    outputPath = flagArgs[++i];
    if (!outputPath) {
      console.error('Missing path after --output');
      process.exit(2);
    }
  } else if (arg.startsWith('--output=')) {
    outputPath = arg.slice('--output='.length);
  } else {
    console.error(`Unknown argument: ${arg}\n\n${usage()}`);
    process.exit(2);
  }
}

if (checkOnly) {
  const caps = probeSystemTraceCapabilities();
  const tiers = resolveTiers(caps, {enableIo, enablePerf});
  console.log(JSON.stringify({capabilities: caps, tiers}, null, 2));
  process.exit(caps.supported ? 0 : 1);
}

if (!outputPath) {
  console.error(`Missing --output path.\n\n${usage()}`);
  process.exit(2);
}

const resolvedOutput = resolve(
  outputPath.endsWith('.pftrace') ? outputPath : companionSystemTracePath(outputPath),
);

const started = await startSystemTrace({
  outputPath: resolvedOutput,
  enableIo,
  enablePerf,
  requireSched,
});

if (!started.started || !started.session) {
  console.error(`Could not start system trace: ${started.warning ?? 'unsupported host'}`);
  process.exit(1);
}

const session = started.session;
const activeTierNames = Object.entries(started.tiers)
  .filter(([, enabled]) => enabled)
  .map(([name]) => name)
  .join(', ');
if (started.warning) console.error(`Note: ${started.warning}`);
console.error(`System trace recording (${activeTierNames}) -> ${resolvedOutput}`);

let exitCode = 0;
if (commandArgs.length > 0) {
  const [cmd, ...args] = commandArgs;
  const child = spawn(cmd!, args, {
    stdio: 'inherit',
    env: {...process.env, AGENTPROF_SYSTEM_TRACE: '0'},
  });
  const forward = (sig: NodeJS.Signals) => {
    try {child.kill(sig);} catch {}
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));
  exitCode = await new Promise<number>(resolveCode => {
    child.once('error', err => {
      console.error(`Failed to launch ${cmd}: ${String(err)}`);
      resolveCode(127);
    });
    child.once('exit', (code, signal) => {
      resolveCode(code ?? (signal ? 128 : 0));
    });
  });
} else {
  console.error('Press Ctrl+C to stop and save the companion system trace.');
  await new Promise<void>(resolveWait => {
    const done = () => resolveWait();
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
}

const stopped = await session.stop();
if (stopped.saved) {
  console.error(`Companion system trace saved: ${stopped.path} (${stopped.bytes} bytes, ${stopped.packets} packets)`);
} else {
  console.error(`Companion system trace warning: ${stopped.warning ?? 'not saved'}`);
  if (exitCode === 0) exitCode = 1;
}
process.exit(exitCode);

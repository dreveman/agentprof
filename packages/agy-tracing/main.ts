// SPDX-License-Identifier: Apache-2.0
// Standalone Node ESM entrypoint for the Antigravity Agent Profiler plugin:
// hook handler, stdio MCP server, detached exit watcher, recovery, and offline convert.
import {readFileSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {basename, dirname, resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {currentMachineIdentity} from '../pi-tracing/extensions/pi-tracing/machine.ts';
import {
  buildUserMarkdownHookResponse,
  object,
  parseControlPrompt,
  parseSessionLabels,
  string,
  validConversationId,
} from './control.ts';
import {convert} from './convert.ts';
import {
  atomicJson,
  clockSnapshot,
  control,
  dataDirectory,
  ensureWatcher,
  hook,
  nowNs,
  publishTraceFileAtomic,
  readJson,
  resolveCaptureContents,
  watch,
} from './record.ts';
import {readTranscriptFile} from './transcript.ts';

const tools = (['start', 'stop', 'status'] as const).map(action => ({
  name: `tracing_${action}`,
  description:
    action === 'start'
      ? 'Start recording this Antigravity session and its subagents. Returns the local Perfetto trace output path.'
      : action === 'stop'
        ? 'Stop recording and save this session’s Perfetto trace. Returns the saved file path.'
        : 'Get this session’s recording state and output path.',
  inputSchema: {
    type: 'object',
    properties: action === 'start'
      ? {output_path: {type: 'string', description: 'New .pftrace path, relative to the session working directory.'}}
      : {},
    additionalProperties: false,
  },
  annotations: {readOnlyHint: action === 'status', destructiveHint: false, openWorldHint: false},
}));

const script = fileURLToPath(import.meta.url);

function flagValue(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx < 0) return undefined;
  return argv.splice(idx, 2)[1];
}

function resolveMcpConversationId(params: Record<string, any>): string {
  const meta = object(params._meta);
  const candidates = [
    string(meta['antigravity.google/root_conversation_id']),
    string(meta['antigravity.google/conversation_id']),
    string(process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID),
    string(process.env.ANTIGRAVITY_CONVERSATION_ID),
  ];
  for (const id of candidates) {
    if (validConversationId(id)) return id;
  }
  return '';
}

async function mcp(data: string): Promise<void> {
  const lines = createInterface({input: process.stdin, crlfDelay: Infinity});
  const reply = (id: unknown, result: unknown) =>
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result}) + '\n');
  const replyError = (id: unknown, code: number, message: string) =>
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, error: {code, message}}) + '\n');

  for await (const line of lines) {
    if (!line.trim() || line.length > 1024 * 1024) continue;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    // Notifications have no id and must not receive a response.
    if (m.id === undefined) continue;
    if (m.method === 'initialize') {
      reply(m.id, {
        protocolVersion: '2024-11-05',
        capabilities: {tools: {}},
        serverInfo: {name: 'agentprof', version: '0.2.0'},
      });
      continue;
    }
    if (m.method === 'tools/list') {
      reply(m.id, {tools});
      continue;
    }
    if (m.method === 'ping') {
      reply(m.id, {});
      continue;
    }
    // Antigravity sends `server/discover` before `initialize`; replying with
    // -32601 immediately allows the client to proceed to standard initialize.
    if (m.method !== 'tools/call') {
      replyError(m.id, -32601, 'Method not found');
      continue;
    }
    try {
      const params = object(m.params);
      const name = string(params.name);
      const args = object(params.arguments);
      if (!tools.some(t => t.name === name)) throw new Error('Unknown tracing tool');
      if (
        Object.keys(args).some(k => name !== 'tracing_start' || k !== 'output_path') ||
        (args.output_path !== undefined && typeof args.output_path !== 'string')
      ) {
        throw new Error('Invalid tracing arguments');
      }
      const sessionId = resolveMcpConversationId(params);
      if (!sessionId) throw new Error('No Antigravity conversation ID found in MCP request metadata.');
      const result = await control(data, sessionId, name.slice(8), args.output_path);
      if (result.state === 'recording') await ensureWatcher(data, sessionId, script);
      reply(m.id, {content: [{type: 'text', text: JSON.stringify(result)}]});
    } catch (e) {
      reply(m.id, {isError: true, content: [{type: 'text', text: e instanceof Error ? e.message : String(e)}]});
    }
  }
}

async function convertOffline(data: string, args: string[]): Promise<void> {
  const noContent = args.includes('--no-content');
  const filtered = args.filter(a => a !== '--no-content');
  const pidArg = flagValue(filtered, '--pid');
  const sessionArg = flagValue(filtered, '--session');
  const [inputPath, outputPath] = filtered;
  if (!inputPath || !outputPath) {
    throw new Error('Usage: agentprof-agy convert <transcript_full.jsonl> <output.pftrace> [--session ID] [--pid N] [--no-content]');
  }
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  if (!absOut.endsWith('.pftrace')) throw new Error('Output path must end in .pftrace');
  const sessionId = sessionArg && validConversationId(sessionArg)
    ? sessionArg
    : basename(dirname(dirname(dirname(absIn)))) || randomUUID();
  const captureContents = await resolveCaptureContents(data, noContent);
  const session = await readTranscriptFile(absIn, sessionId, captureContents);
  const times = session.steps.flatMap(s => [
    ...(s.createdAtNs !== undefined ? [s.createdAtNs] : []),
    ...(s.completedAtNs !== undefined ? [s.completedAtNs] : []),
  ]);
  const start = times.length ? times.reduce((a, b) => a < b ? a : b) : BigInt(nowNs());
  const end = times.length ? times.reduce((a, b) => a > b ? a : b) : start;
  const pid = pidArg ? Number.parseInt(pidArg, 10) : process.pid;
  const labels = parseSessionLabels(process.env.AGENTPROF_TRACING_LABELS);
  const converted = convert(
    {
      id: randomUUID(),
      session: sessionId,
      pid: Number.isSafeInteger(pid) && pid > 0 ? pid : process.pid,
      machineId: currentMachineIdentity().id,
      start: start.toString(),
      end: (end > start ? end : start + 1_000_000n).toString(),
      clocks: [clockSnapshot()],
      ...(labels.length ? {sessionLabels: labels} : {}),
      capture_contents: captureContents,
    },
    [session],
    [],
  );
  await publishTraceFileAtomic(absOut, converted.trace);
  console.log(JSON.stringify({output_path: absOut, summary: converted.summary}, null, 2));
}

const args = process.argv.slice(2);
const action = args.shift();
const explicitData = flagValue(args, '--plugin-data');
const data = dataDirectory(explicitData);

try {
  if (action === 'hook') {
    const raw = readFileSync(0, 'utf8');
    const payload = raw.trim() ? object(JSON.parse(raw)) : {};
    try {
      const result = await hook(data, payload, process.ppid, rootId => ensureWatcher(data, rootId, script));
      process.stdout.write(JSON.stringify(result) + '\n');
    } catch (error) {
      const message = `Agent Profiler: ${error instanceof Error ? error.message : String(error)}`;
      const isControl =
        payload.hookEventName === 'PreInvocation' &&
        (payload.invocationNum === 0 || payload.invocationNum === undefined) &&
        parseControlPrompt(string(payload.lastUserInput)) !== undefined;
      process.stdout.write(JSON.stringify(buildUserMarkdownHookResponse(message, isControl)) + '\n');
    }
  } else if (action === 'mcp') {
    await mcp(data);
  } else if (action === 'watch') {
    const id = flagValue(args, '--session') ?? '';
    await watch(data, id);
  } else if (action === 'configure') {
    if (args.length !== 1 || !['--auto-start', '--manual', '--no-content', '--capture-content'].includes(args[0]!)) {
      throw new Error('Use configure --auto-start|--manual|--no-content|--capture-content');
    }
    await mkdir(data, {recursive: true, mode: 0o700});
    const previous = (await readJson(join(data, 'config.json'))) ?? {};
    const next = args[0] === '--auto-start'
      ? {auto_start: true}
      : args[0] === '--manual'
        ? {auto_start: false}
        : {capture_contents: args[0] === '--capture-content'};
    await atomicJson(join(data, 'config.json'), {...previous, ...next});
    console.log(`Antigravity tracing: ${args[0]}`);
  } else if (['start', 'stop', 'status', 'recover'].includes(action ?? '')) {
    const id = flagValue(args, '--session') ?? process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
    if (!id) throw new Error('Provide --session CONVERSATION_ID, or use the recording controls inside Antigravity.');
    const result = await control(data, id, action!, args[0]);
    if (result.state === 'recording') await ensureWatcher(data, id, script);
    console.log(JSON.stringify(result, null, 2));
  } else if (action === 'convert') {
    await convertOffline(data, args);
  } else {
    console.log(
      'Usage: agentprof-agy configure --auto-start|--manual|--no-content|--capture-content | start [OUTPUT.pftrace] --session ID | stop|status|recover --session ID | convert <transcript_full.jsonl> <output.pftrace>',
    );
    if (action && action !== '--help') process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}

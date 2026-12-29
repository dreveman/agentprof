// SPDX-License-Identifier: Apache-2.0
// Command line: node agentprof-report.mjs --trace TRACE --out REPORT PAGE
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {script, style} from './assets';
import {buildReport, ReportError} from './document';
import {recordingInDrive, uploadReportToDrive} from './drive';
import {ELEMENTS, listProfiles, ReportSource} from './elements';
import {RpcEngine} from './engine';
import {readLinkedState, readRecordingId} from './ui_state';

const USAGE = `Makes an evidence report from a trace and an HTML page with <ap-…> elements.

Usage: node agentprof-report.mjs --trace TRACE --out REPORT.html --out REPORT.md PAGE.html
       node agentprof-report.mjs --trace TRACE --profiles
       node agentprof-report.mjs --elements

  --trace FILE            Trace or recording archive to read
  --out FILE              Report to write: .html for people, one file that works
                          offline, or .md for agents. Can be given twice
  --include-content       Keep recorded prompts, replies, arguments and outputs
  --ui URL                Address of Agent Profiler for the links in the report
                          (default: https://ui.agentprof.dev, or with Google
                          Drive the uiOrigin in drive.json)
  --example NAME          The trace is this built-in example of Agent Profiler, so
                          readers don't need the file
  --drive-link            Upload the trace to your Google Drive, for the links in
                          the report. Only you can open it until you share it
  --drive-upload          Upload the generated HTML report privately to Google Drive
                          (implies --drive-link) and print a ui.agentprof.dev URL
                          to view it directly in the browser without downloading
  --drive-trace-id ID     The trace is in Google Drive already, with this file ID.
                          Links to it like --drive-link, without another upload
  --drive-config FILE     Path to drive.json (default: ~/.config/agentprof/drive.json)
  --trace-processor FILE  Trace processor to use (default: PERFETTO_TRACE_PROCESSOR,
                          the one of this skill, or trace_processor on the PATH)
  --stdlib DIR            Directory with the dev/ and org/ SQL packages
  --timeout SECONDS       Give up after this long (default 900)
  --profiles              List the agent and PyTorch profiles in the trace
  --elements              List the elements and their attributes
  --help                  Show this text
`;

function listElements(): string {
  return Object.entries(ELEMENTS).map(([name, {about, params, body}]) =>
    [`<ap-${name}>${body === 'sql' ? 'SQL' : ''}</ap-${name}>  ${about}`,
      ...Object.entries(params ?? {}).map(([key, text]) => `    ${key}: ${text}`)].join('\n')).join('\n');
}

function firstExisting(candidates: readonly string[]): string | undefined {
  return candidates.find((candidate) => existsSync(candidate));
}

const here = path.dirname(fileURLToPath(import.meta.url));

function traceProcessor(option: string | undefined): string[] {
  const file = option ?? process.env.PERFETTO_TRACE_PROCESSOR ??
    firstExisting([path.join(here, 'trace_processor')]) ?? 'trace_processor';
  // The launcher of the skill is a Python script, which Windows can't run directly.
  return process.platform === 'win32' && path.extname(file) === '' ? ['python', file] : [file];
}

function sqlPackages(option: string | undefined): string[] {
  const skill = path.resolve(here, '../workflows');
  const roots = option !== undefined
    ? {'dev.agentprof': path.join(option, 'dev/agentprof'), 'org.pytorch': path.join(option, 'org/pytorch')}
    : {
      'dev.agentprof': path.join(skill, 'agentprof/stdlib/dev/agentprof'),
      'org.pytorch': path.join(skill, 'pytorch/stdlib/org/pytorch'),
    };
  return Object.entries(roots).flatMap(([name, directory]) => {
    if (!existsSync(directory)) throw new ReportError([`SQL package not found: ${directory}. Use --stdlib DIR.`]);
    return ['--add-sql-package', `${directory}@${name}`];
  });
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const size = (bytes: number) => bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`;

async function main(): Promise<void> {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {
      'trace': {type: 'string'},
      'out': {type: 'string', multiple: true, default: []},
      'include-content': {type: 'boolean', default: false},
      'ui': {type: 'string'},
      'example': {type: 'string'},
      'drive-link': {type: 'boolean', default: false},
      'drive-upload': {type: 'boolean', default: false},
      'drive-trace-id': {type: 'string'},
      'drive-config': {type: 'string'},
      'trace-processor': {type: 'string'},
      'stdlib': {type: 'string'},
      'timeout': {type: 'string', default: '900'},
      'profiles': {type: 'boolean', default: false},
      'elements': {type: 'boolean', default: false},
      'help': {type: 'boolean', default: false},
    },
  });
  if (values.help) return void console.log(USAGE);
  if (values.elements) return void console.log(listElements());
  const [page, extra] = positionals;
  const {trace, out} = values;
  const making = page !== undefined && extra === undefined && out.length > 0;
  if (trace === undefined || !(making || values.profiles)) throw new ReportError([USAGE]);
  for (const file of making ? [page, trace] : [trace]) {
    if (!existsSync(file)) throw new ReportError([`File not found: ${file}`]);
  }
  if (making && out.some((file) => path.resolve(page) === path.resolve(file))) throw new ReportError(['--out must not be the page itself.']);
  const htmlOuts = out.filter((file) => !/\.(md|markdown)$/i.test(file));
  if (values['drive-upload'] && htmlOuts.length === 0) {
    throw new ReportError(['--drive-upload requires an HTML --out file (for example --out report.html).']);
  }

  if (values.ui !== undefined && !/^https?:\/\/[^/\s]+/i.test(values.ui)) {
    throw new ReportError([`--ui must be a web address such as https://ui.agentprof.dev, not ${values.ui}.`]);
  }
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) throw new ReportError([`--timeout must be a number of seconds, not ${values.timeout}.`]);

  const [command, ...prefix] = traceProcessor(values['trace-processor']);
  // Coding agents set variables that make the trace processor shorten results.
  const env = {...process.env};
  for (const name of ['AI_AGENT', 'CLAUDECODE']) delete env[name];
  // The skill's launcher may first download the trace processor, and says so on
  // stdout. Let that finish before stdout carries query results.
  const ready = spawnSync(command!, [...prefix, '--version'], {encoding: 'utf8', env, timeout: timeout * 1000});
  if (ready.status !== 0) {
    const reason = ready.error?.message ?? ready.stderr.trim().split('\n').at(-1);
    throw new ReportError([`Could not start ${command}: ${reason}`,
      'Set --trace-processor or PERFETTO_TRACE_PROCESSOR to a working trace processor.']);
  }
  const child = spawn(command!, [...prefix, 'server', ...sqlPackages(values.stdlib), '--quiet', '--no-progress', 'stdio', trace],
    {stdio: ['pipe', 'pipe', 'pipe'], env});
  const engine = new RpcEngine((data) => child.stdin.write(data));
  let messages = '';
  child.stderr.on('data', (data: Buffer) => {messages = (messages + data.toString()).slice(-4000);});
  child.stdout.on('data', (data: Buffer) => engine.receive(data));
  child.stdin.on('error', () => {});
  child.on('close', (code) => engine.fail(`The trace processor stopped (exit code ${code}). ${messages.trim()}`));
  const timer = setTimeout(() => engine.fail(`Gave up after ${timeout} seconds. Use --timeout for a large trace.`), timeout * 1000);
  try {
    const includeContent = values['include-content'];
    const recordingId = making ? await readRecordingId(engine) : '';
    const omitted = new Map<string, readonly string[]>();
    const source = new ReportSource(engine, includeContent, async (stateFile) => {
      const state = stateFile === undefined ? undefined
        : await readLinkedState(path.resolve(path.dirname(page!), stateFile), stateFile, recordingId, engine, includeContent);
      if (state && state.omitted.length > 0) omitted.set(stateFile!, state.omitted);
      return {state: state?.text, event: state?.event};
    });
    if (values.profiles) console.log(await listProfiles(source));
    if (!making) return;
    const report = await buildReport(source, readFileSync(page, 'utf8'), {script, style}, {
      trace: path.basename(trace),
      sha256: await sha256(trace),
      created: new Date().toISOString().slice(0, 10),
    }, async () => {
      const recording = {id: recordingId, file: path.basename(trace), example: values.example};
      const traceId = values['drive-trace-id']?.trim() || undefined;
      if (!values['drive-link'] && !values['drive-upload'] && traceId === undefined) return {ui: values.ui ?? 'https://ui.agentprof.dev', recording};
      const {id, ui, drive} = await recordingInDrive({tracePath: trace, traceId, ui: values.ui, configPath: values['drive-config']});
      if (traceId === undefined) console.log(`Uploaded ${recording.file} to Google Drive. To make this report again, use --drive-trace-id ${id} instead of --drive-link.`);
      return {ui, recording: {...recording, drive}};
    });
    console.log(report.log.join('\n'));
    for (const [file, what] of omitted) console.log(`Left out of ${file}: ${what.join(', ')}. --include-content keeps this.`);
    for (const file of out) {
      const text = /\.(md|markdown)$/i.test(file) ? report.markdown : report.html;
      writeFileSync(file, text);
      console.log(`Wrote ${file} (${size(Buffer.byteLength(text))})`);
    }
    if (values['drive-upload']) {
      for (const file of htmlOuts) {
        const uploaded = await uploadReportToDrive({
          reportPath: file,
          ui: values.ui,
          configPath: values['drive-config'],
        });
        console.log(`Uploaded ${uploaded.file.name} (${uploaded.file.id}) to Google Drive`);
        console.log(`Open report in UI: ${uploaded.link}`);
      }
    }
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

main().then(() => process.exit(0), (error: unknown) => {
  if (error instanceof ReportError) console.error(error.message);
  else console.error(error);
  process.exit(1);
});

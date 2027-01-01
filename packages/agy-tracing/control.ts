// SPDX-License-Identifier: Apache-2.0
import {readFileSync} from 'node:fs';

export const object = (v: unknown): Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};

export const string = (v: unknown): string => typeof v === 'string' ? v : '';

export const integer = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export const nonNegativeNumber = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Conversation IDs are UUIDs or safe token strings without path separators. */
export function validConversationId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/.test(id);
}

export type ControlCommand =
  | {kind: 'control'; action: 'start' | 'stop' | 'status'; outputPath?: string}
  | {kind: 'drive'; subcommand: 'status' | 'dismiss'};

const CONTROL_RE = /^(?:\/)?tracing[ \t]+(start|stop|status)(?:[ \t]+([^\r\n]+))?$/;
const DRIVE_RE = /^(?:\/)?tracing[ \t]+drive(?:[ \t]+(status|dismiss))?$/;

export function parseControlPrompt(text: string): ControlCommand | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return undefined;
  const drive = DRIVE_RE.exec(trimmed);
  if (drive) {
    return {kind: 'drive', subcommand: (drive[1] as 'status' | 'dismiss' | undefined) ?? 'status'};
  }
  const match = CONTROL_RE.exec(trimmed);
  if (!match) return undefined;
  const action = match[1] as 'start' | 'stop' | 'status';
  const rawOutput = match[2]?.trim();
  if (action !== 'start' && rawOutput) return undefined;
  return {kind: 'control', action, ...(rawOutput ? {outputPath: rawOutput} : {})};
}

export function controlPrompt(text: string): boolean {
  return parseControlPrompt(text) !== undefined;
}

export function controlTool(name: string, args?: unknown): boolean {
  if (/(?:^|[._:/-])tracing_(start|stop|status)$/.test(name)) return true;
  if (name === 'call_mcp_tool') {
    const toolName = string(object(args).ToolName);
    if (/(?:^|[._:/-])tracing_(start|stop|status)$/.test(toolName)) return true;
  }
  return false;
}

export function parseSessionLabels(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of raw.split(',')) {
    const label = part.trim();
    if (!label || label.length > 100 || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 32) break;
  }
  return labels;
}

/** Build a strict camelCase protojson response for Antigravity hooks. */
export function buildUserMarkdownHookResponse(markdown: string, terminate = false): Record<string, unknown> {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: '',
          metadata: {
            user_markdown: markdown,
          },
        },
      },
    ],
    ...(terminate ? {terminationBehavior: 'terminate'} : {}),
  };
}

const SHELL_WRAPPERS = new Set(['sh', 'bash', 'dash', 'zsh', 'ash', 'ksh']);

/** Parse comm and ppid from Linux /proc/<pid>/stat. */
export function parseLinuxProcStat(statText: string): {comm: string; ppid: number} | undefined {
  const open = statText.indexOf('(');
  const close = statText.lastIndexOf(')');
  if (open < 0 || close <= open) return undefined;
  const comm = statText.slice(open + 1, close);
  const fields = statText.slice(close + 1).trim().split(/\s+/);
  const ppid = Number.parseInt(fields[1] ?? '', 10);
  if (!Number.isSafeInteger(ppid) || ppid < 0) return undefined;
  return {comm, ppid};
}

/** Antigravity runs command hooks through `sh -c ...`. Walk past the shell
 * wrapper on Linux so the trace and exit watcher anchor on the host `agy` /
 * language-server PID rather than a short-lived shell. */
export function resolveHostPid(
  ppid = process.ppid,
  platform = process.platform,
  read: (path: string, encoding: 'utf8') => string = (path, encoding) => readFileSync(path, encoding),
): number {
  if (platform !== 'linux' || !Number.isSafeInteger(ppid) || ppid <= 1) return ppid;
  let current = ppid;
  for (let hop = 0; hop < 4; hop++) {
    let parsed: {comm: string; ppid: number} | undefined;
    try {
      parsed = parseLinuxProcStat(read(`/proc/${current}/stat`, 'utf8'));
    } catch {
      return current;
    }
    if (!parsed || !SHELL_WRAPPERS.has(parsed.comm) || parsed.ppid <= 1) return current;
    current = parsed.ppid;
  }
  return current;
}

export function inferProvider(model: string): string {
  const lower = model.trim().toLowerCase();
  if (!lower) return '';
  if (lower.startsWith('gemini') || lower.startsWith('gemma') || lower.startsWith('orchestrator')) return 'google';
  if (lower.startsWith('claude')) return 'anthropic';
  if (lower.startsWith('gpt-') || /^o[134](?:$|[-_])/.test(lower) || lower.startsWith('codex')) return 'openai';
  return '';
}

// SPDX-License-Identifier: Apache-2.0
// Bounded parser for Antigravity transcript_full.jsonl files.
// Retains only profiling measurements and bounded annotations; never copies
// model thinking/reasoning text.
import {readFile, stat} from 'node:fs/promises';
import {
  correlationId,
  responseTextLimit,
  toolOutputLimit,
  usageCostAnnotations,
} from '../pi-tracing/extensions/pi-tracing/annotations.ts';
import {
  controlPrompt,
  inferProvider,
  integer,
  nonNegativeNumber,
  object,
  string,
  validConversationId,
} from './control.ts';

export const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;

export interface TranscriptToolCall {
  id?: string;
  name: string;
  args?: unknown;
  argsChars: number;
}

export interface SubagentLink {
  conversationId: string;
  logUri?: string;
}

export interface TranscriptStep {
  stepIndex: number;
  source: string;
  type: string;
  status: string;
  createdAtNs?: bigint;
  completedAtNs?: bigint;
  // USER_INPUT
  prompt?: string;
  promptLength?: number;
  controlPrompt?: boolean;
  // SYSTEM_MESSAGE
  sender?: string;
  messageText?: string;
  // PLANNER_RESPONSE
  model?: string;
  provider?: string;
  responseId?: string;
  requestId?: string;
  traceId?: string;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  costInputUsd?: number;
  costOutputUsd?: number;
  costCacheReadUsd?: number;
  costCacheWriteUsd?: number;
  toolCalls?: TranscriptToolCall[];
  replyText?: string;
  // GENERIC / tool output
  exitCode?: number;
  output?: string;
  subagentLink?: SubagentLink;
  // CHECKPOINT / compaction
  beforeTokens?: number;
  afterTokens?: number;
  trigger?: string;
  skipped?: boolean;
  success?: boolean;
  // ERROR_MESSAGE / error
  errorCode?: number;
  error?: string;
  // Context size estimation
  contentChars: number;
}

export interface TranscriptSession {
  id: string;
  parent?: string;
  role?: string;
  steps: TranscriptStep[];
  unparseableLines: number;
  missingChildren: string[];
}

export function parseIsoNs(value: unknown): bigint | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) return undefined;
  return BigInt(Math.trunc(ms)) * 1_000_000n;
}

/** Extract clean prompt text from Antigravity's <USER_REQUEST> wrapper. */
export function extractUserRequest(content: string): string {
  const match = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(content);
  return match ? match[1]!.trim() : content.trim();
}

/** Parse optional Created At / Completed At headers on GENERIC tool output steps. */
export function stripToolTimestamps(content: string): {
  createdAtNs?: bigint;
  completedAtNs?: bigint;
  body: string;
} {
  let rest = content;
  let createdAtNs: bigint | undefined;
  let completedAtNs: bigint | undefined;
  const created = /^Created At:\s*([^\r\n]+)\r?\n/.exec(rest);
  if (created) {
    createdAtNs = parseIsoNs(created[1]);
    rest = rest.slice(created[0].length);
  }
  const completed = /^Completed At:\s*([^\r\n]+)\r?\n/.exec(rest);
  if (completed) {
    completedAtNs = parseIsoNs(completed[1]);
    rest = rest.slice(completed[0].length);
  }
  return {createdAtNs, completedAtNs, body: rest};
}

/** Detect `invoke_subagent` output linking a child conversation ID.
 * Requires the Antigravity harness prefix so arbitrary JSON tool outputs cannot
 * spoof a child conversation link. */
export function extractSubagentLink(text: string): SubagentLink | undefined {
  if (!text.includes('Created the following subagent:')) return undefined;
  const match = /Created the following subagent:\s*(\{[\s\S]*?\})/.exec(text);
  if (!match) return undefined;
  try {
    const parsed = object(JSON.parse(match[1]!));
    const conversationId = string(parsed.conversationId).trim();
    if (!validConversationId(conversationId)) return undefined;
    const logUri = string(parsed.logAbsoluteUri).trim() || undefined;
    return {conversationId, ...(logUri ? {logUri} : {})};
  } catch {
    return undefined;
  }
}

/** Parse `[Message] timestamp=... sender=<id> priority=... content=...` from SYSTEM_MESSAGE. */
export function extractSystemMessage(content: string): {sender?: string; text?: string} {
  const match = /\[Message\][^\r\n]*\bsender=([^\s\r\n]+)[^\r\n]*\bcontent=([\s\S]*?)(?:\r?\n<\/SYSTEM_MESSAGE>|$)/.exec(content);
  if (!match) return {};
  return {sender: match[1]?.trim() || undefined, text: match[2]?.trim() || undefined};
}

function readCostFields(raw: Record<string, any>): {
  costUsd?: number;
  costInputUsd?: number;
  costOutputUsd?: number;
  costCacheReadUsd?: number;
  costCacheWriteUsd?: number;
} {
  const usage = object(raw.usage);
  const fromUsage = usageCostAnnotations(usage);
  const costUsd = nonNegativeNumber(raw.cost_usd)
    ?? (typeof fromUsage.cost_usd === 'number' ? fromUsage.cost_usd : undefined);
  const costInputUsd = nonNegativeNumber(raw.cost_input_usd)
    ?? (typeof fromUsage.cost_input_usd === 'number' ? fromUsage.cost_input_usd : undefined);
  const costOutputUsd = nonNegativeNumber(raw.cost_output_usd)
    ?? (typeof fromUsage.cost_output_usd === 'number' ? fromUsage.cost_output_usd : undefined);
  const costCacheReadUsd = nonNegativeNumber(raw.cost_cache_read_usd)
    ?? (typeof fromUsage.cost_cache_read_usd === 'number' ? fromUsage.cost_cache_read_usd : undefined);
  const costCacheWriteUsd = nonNegativeNumber(raw.cost_cache_write_usd)
    ?? (typeof fromUsage.cost_cache_write_usd === 'number' ? fromUsage.cost_cache_write_usd : undefined);
  return {
    ...(costUsd !== undefined ? {costUsd} : {}),
    ...(costInputUsd !== undefined ? {costInputUsd} : {}),
    ...(costOutputUsd !== undefined ? {costOutputUsd} : {}),
    ...(costCacheReadUsd !== undefined ? {costCacheReadUsd} : {}),
    ...(costCacheWriteUsd !== undefined ? {costCacheWriteUsd} : {}),
  };
}

export function parseTranscript(
  text: string,
  id: string,
  captureContents = true,
  options: {outputLimit?: number; replyLimit?: number} = {},
): TranscriptSession {
  const outputLimit = options.outputLimit ?? toolOutputLimit();
  const replyLimit = options.replyLimit ?? responseTextLimit();
  const steps: TranscriptStep[] = [];
  let unparseableLines = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      unparseableLines++;
      continue;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      unparseableLines++;
      continue;
    }
    const row = parsed as Record<string, any>;
    const stepIndex = integer(row.step_index);
    if (stepIndex === undefined) {
      unparseableLines++;
      continue;
    }
    const type = string(row.type) || 'UNKNOWN';
    const source = string(row.source);
    const status = string(row.status);
    const createdAtNs = parseIsoNs(row.created_at);
    const content = string(row.content);

    const step: TranscriptStep = {
      stepIndex,
      source,
      type,
      status,
      ...(createdAtNs !== undefined ? {createdAtNs} : {}),
      contentChars: content.length,
    };

    if (type === 'USER_INPUT') {
      const cleanPrompt = extractUserRequest(content);
      step.promptLength = cleanPrompt.length;
      step.controlPrompt = controlPrompt(cleanPrompt);
      if (captureContents) step.prompt = cleanPrompt;
    } else if (type === 'SYSTEM_MESSAGE') {
      const msg = extractSystemMessage(content);
      if (msg.sender) step.sender = msg.sender;
      if (captureContents && msg.text) step.messageText = msg.text;
    } else if (type === 'PLANNER_RESPONSE') {
      // Never read or copy `thinking` / `thought` / `reasoning` text fields.
      const model = string(row.model).trim();
      const provider = string(row.provider).trim() || inferProvider(model);
      if (model) step.model = model;
      if (provider) step.provider = provider;
      const responseId = correlationId(row.response_id) ?? correlationId(row.responseId);
      const requestId = correlationId(row.request_id) ?? correlationId(row.requestId);
      const traceId = correlationId(row.trace_id) ?? correlationId(row.traceId);
      if (responseId) step.responseId = responseId;
      if (requestId) step.requestId = requestId;
      if (traceId) step.traceId = traceId;

      const usage = object(row.usage);
      const inputTokens = integer(row.input_tokens) ?? integer(usage.input_tokens) ?? integer(usage.input);
      const cacheReadTokens = integer(row.cache_read_tokens) ?? integer(usage.cache_read_tokens) ?? integer(usage.cacheRead) ?? integer(usage.cached_tokens);
      const cacheWriteTokens = integer(row.cache_write_tokens) ?? integer(usage.cache_write_tokens) ?? integer(usage.cacheWrite);
      const outputTokens = integer(row.output_tokens) ?? integer(usage.output_tokens) ?? integer(usage.output);
      const reasoningTokens = integer(row.reasoning_tokens) ?? integer(usage.reasoning_tokens) ?? integer(usage.reasoning);
      const totalTokens = integer(row.total_tokens) ?? integer(usage.total_tokens) ?? integer(usage.totalTokens);
      if (inputTokens !== undefined) step.inputTokens = inputTokens;
      if (cacheReadTokens !== undefined) step.cacheReadTokens = cacheReadTokens;
      if (cacheWriteTokens !== undefined) step.cacheWriteTokens = cacheWriteTokens;
      if (outputTokens !== undefined) step.outputTokens = outputTokens;
      if (reasoningTokens !== undefined) step.reasoningTokens = reasoningTokens;
      if (totalTokens !== undefined) step.totalTokens = totalTokens;

      Object.assign(step, readCostFields(row));

      if (Array.isArray(row.tool_calls)) {
        step.toolCalls = row.tool_calls.map((tc: any) => {
          const item = object(tc);
          const name = string(item.name) || 'tool';
          const callId = string(item.id).trim() || undefined;
          let argsChars = 0;
          try {
            argsChars = typeof item.args === 'string'
              ? item.args.length
              : item.args !== undefined ? JSON.stringify(item.args).length : 0;
          } catch {
            argsChars = 0;
          }
          return {
            ...(callId ? {id: callId} : {}),
            name,
            argsChars,
            ...(captureContents && item.args !== undefined ? {args: item.args} : {}),
          };
        });
      }

      if (captureContents && replyLimit > 0) {
        if (typeof row.content === 'string') {
          step.replyText = row.content.slice(0, replyLimit + 1);
        } else if (step.toolCalls && step.toolCalls.length > 0) {
          step.replyText = '';
        }
      }
    } else if (type === 'GENERIC') {
      const stripped = stripToolTimestamps(content);
      if (stripped.createdAtNs !== undefined && step.createdAtNs === undefined) {
        step.createdAtNs = stripped.createdAtNs;
      }
      const completedAtNs = parseIsoNs(row.completed_at) ?? stripped.completedAtNs;
      if (completedAtNs !== undefined) step.completedAtNs = completedAtNs;
      if (typeof row.exit_code === 'number' && Number.isSafeInteger(row.exit_code)) {
        step.exitCode = row.exit_code;
      }
      const subagent = extractSubagentLink(stripped.body);
      if (subagent) step.subagentLink = subagent;
      if (captureContents && outputLimit > 0 && stripped.body.length > 0) {
        step.output = stripped.body.slice(0, outputLimit + 1);
      }
      if (captureContents && typeof row.error === 'string' && row.error.length > 0) {
        step.error = row.error.slice(0, 1024);
      }
    } else if (type === 'CHECKPOINT') {
      const beforeTokens = integer(row.before_tokens)
        ?? integer(row.tokens_before)
        ?? integer(row.pre_compaction_tokens)
        ?? integer(row.input_tokens_before);
      const afterTokens = integer(row.after_tokens)
        ?? integer(row.tokens_after)
        ?? integer(row.post_compaction_tokens)
        ?? integer(row.input_tokens_after);
      const skipped = row.skipped === true || status.toUpperCase() === 'SKIPPED';
      const failed = row.success === false || status.toUpperCase() === 'ERROR' || status.toUpperCase() === 'FAILED';
      const trigger = string(row.trigger).trim() || string(row.reason).trim() || 'auto';
      if (beforeTokens !== undefined) step.beforeTokens = beforeTokens;
      if (afterTokens !== undefined) step.afterTokens = afterTokens;
      step.trigger = trigger;
      step.skipped = skipped;
      step.success = !skipped && !failed;
      const completedAtNs = parseIsoNs(row.completed_at);
      if (completedAtNs !== undefined) step.completedAtNs = completedAtNs;
    } else if (type === 'ERROR_MESSAGE') {
      const errorCode = integer(row.error_code) ?? integer(row.status_code);
      if (errorCode !== undefined) step.errorCode = errorCode;
      if (captureContents && typeof row.error === 'string' && row.error.length > 0) {
        step.error = row.error.slice(0, 1024);
      }
    }

    steps.push(step);
  }

  steps.sort((a, b) => a.stepIndex - b.stepIndex);
  // Only retain subagent links on GENERIC steps that correlate directly with
  // an `invoke_subagent` tool call from the preceding PLANNER_RESPONSE.
  const allowedSubagentSteps = new Set<number>();
  for (const step of steps) {
    if (step.type === 'PLANNER_RESPONSE' && step.toolCalls) {
      for (let ti = 0; ti < step.toolCalls.length; ti++) {
        if (step.toolCalls[ti]!.name === 'invoke_subagent') {
          allowedSubagentSteps.add(step.stepIndex + 1 + ti);
        }
      }
    }
  }
  for (const step of steps) {
    if (step.type === 'GENERIC' && step.subagentLink && !allowedSubagentSteps.has(step.stepIndex)) {
      delete step.subagentLink;
    }
  }
  return {id, steps, unparseableLines, missingChildren: []};
}

export async function readTranscriptFile(
  filePath: string,
  id: string,
  captureContents = true,
  options?: {outputLimit?: number; replyLimit?: number},
): Promise<TranscriptSession> {
  const info = await stat(filePath);
  if (info.size > MAX_TRANSCRIPT_BYTES) {
    throw new Error(`Antigravity transcript exceeds ${MAX_TRANSCRIPT_BYTES} bytes`);
  }
  const text = await readFile(filePath, 'utf8');
  return parseTranscript(text, id, captureContents, options);
}

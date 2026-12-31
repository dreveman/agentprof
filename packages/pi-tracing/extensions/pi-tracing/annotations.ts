// SPDX-License-Identifier: Apache-2.0
import type { DebugAnnotationValue } from "./encoder.ts";

export const SCHEMA_VERSION = 1;
export const TRACE_VERSION = "0.1.0-internal";
type Attrs = Record<string, DebugAnnotationValue>;

/** Script metadata remains useful when source capture is disabled or bounded. */
export function scriptAnnotations(language: string, code: unknown): Attrs {
  if (typeof code !== 'string') return {language};
  if (!code.length) return {language, line_count: 0};
  // Count without allocating an array proportional to an uncaptured script.
  let lines = 1;
  for (let i = 0; i < code.length; i++) {
    const char = code.charCodeAt(i);
    if (char === 13) {lines++; if (code.charCodeAt(i + 1) === 10) i++;}
    else if (char === 10) lines++;
  }
  if (/[\r\n]$/.test(code)) lines--;
  return {language, line_count: lines};
}

export const MAX_TOOL_OUTPUT_CHARS = 65536;

/** UTF-16 code units of each tool result to keep, from
 * AGENTPROF_TOOL_OUTPUT_CHARS. Unset, empty or not a decimal integer is 0, so
 * recordings keep no tool output unless asked; larger values stop at
 * MAX_TOOL_OUTPUT_CHARS. The Claude hook (hooks/direct.mjs) has no imports and
 * repeats this parse and the cut in toolOutputAnnotations. */
export function toolOutputLimit(setting = process.env.AGENTPROF_TOOL_OUTPUT_CHARS): number {
  const value = setting?.trim() ?? "";
  return /^\d+$/.test(value) ? Math.min(Number(value), MAX_TOOL_OUTPUT_CHARS) : 0;
}

/** UTF-16 code units of each assistant reply to keep, from
 * AGENTPROF_RESPONSE_TEXT_CHARS. Off by default, with the same parse and
 * maximum as toolOutputLimit. */
export function responseTextLimit(setting = process.env.AGENTPROF_RESPONSE_TEXT_CHARS): number {
  return toolOutputLimit(setting ?? "");
}

/** The start of a tool result, for content-capture recordings only, without
 * splitting a surrogate pair. Callers that read only part of a result pass at
 * least limit + 1 code units when more text exists, so the result is marked
 * as truncated. */
export function toolOutputAnnotations(output: unknown, captureContents: boolean, limit = toolOutputLimit()): Attrs {
  if (!captureContents || limit === 0 || typeof output !== "string") return {};
  if (output.length <= limit) return {output};
  let size = limit;
  if (/[\uD800-\uDBFF]/.test(output[size - 1]!)) size--;
  return {output: output.slice(0, size), output_truncated: true};
}

/** The start of an assistant reply's text, for content-capture recordings
 * only. A reply that only calls tools keeps an empty string, so readers can
 * tell it from a recording without reply text. Callers may pass only part of
 * a reply, as for toolOutputAnnotations. */
export function responseTextAnnotations(text: unknown, captureContents: boolean, limit = responseTextLimit()): Attrs {
  const {output, output_truncated} = toolOutputAnnotations(text, captureContents, limit);
  if (output === undefined) return {};
  return {text: output, ...(output_truncated === undefined ? {} : {text_truncated: output_truncated})};
}

/** Full values, metadata-only (for content-on preflight), or no traversal at
 * all when the recording policy disables content. A false boolean remains a
 * convenient shorthand for disabled; it must not serialize the input. */
export function toolArgumentAnnotations(input: unknown, mode: boolean | 'metadata' | 'disabled'): Attrs {
  if (mode === false || mode === 'disabled') return {};
  const attrs: Attrs = {};
  let json: string | undefined;
  try { json = JSON.stringify(input); } catch { /* Invalid/circular input. */ }
  if (json === undefined) {
    attrs["serializable"] = false;
    return attrs;
  }
  attrs["bytes"] = new TextEncoder().encode(json).length;
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const keys = Object.keys(input);
    attrs["keys"] = keys.slice(0, 12).map(key => key.slice(0, 200));
    if (keys.length > 12 || keys.some(key => key.length > 200)) attrs["keys_truncated"] = true;
  }
  if (mode === 'metadata') return attrs;
  let remainingNodes = 128;
  let remainingText = 65536;
  let truncated = false;
  const copy = (value: unknown, depth: number): DebugAnnotationValue | undefined => {
    if (--remainingNodes < 0 || depth > 8) { truncated = true; return undefined; }
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
    if (typeof value === "string") {
      let size = Math.min(value.length, remainingText);
      if (size < value.length && size > 0 && /[\uD800-\uDBFF]/.test(value[size - 1]!)) size--;
      remainingText -= size;
      if (size < value.length) truncated = true;
      return value.slice(0, size);
    }
    if (Array.isArray(value)) {
      const result: DebugAnnotationValue[] = [];
      for (const item of value) {
        const child = copy(item, depth + 1);
        // Preserve array positions: keep a prefix rather than removing holes.
        if (child === undefined) break;
        result.push(child);
      }
      return result;
    }
    if (value !== null && typeof value === "object") {
      const result: Record<string, DebugAnnotationValue> = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        if (remainingNodes <= 0 || remainingText < key.length) { truncated = true; break; }
        remainingText -= key.length;
        const child = copy(item, depth + 1);
        if (child !== undefined) result[key] = child;
      }
      return result;
    }
    // DebugAnnotation has no null scalar representation.
    truncated = true;
    return undefined;
  };
  const value = copy(JSON.parse(json), 0);
  if (value !== undefined) attrs["args"] = value;
  if (truncated) attrs["truncated"] = true;
  return attrs;
}

/** Keep prompt packets bounded without silently losing the operation itself. */
export function promptAnnotations(prompt: unknown, captureText: boolean): Attrs {
  if (typeof prompt !== "string") return {};
  const attrs: Attrs = {"length": prompt.length};
  if (captureText) {
    let limit = 65536;
    // Do not split a UTF-16 surrogate pair at the capture limit.
    if (prompt.length > limit && /[\uD800-\uDBFF]/.test(prompt[limit - 1]!)) limit--;
    attrs["text"] = prompt.slice(0, limit);
    if (prompt.length > limit) attrs["truncated"] = true;
  }
  return attrs;
}

export interface RunConfiguration {
  sessionLabels?: unknown;
  model?: unknown;
  provider?: unknown;
  effort?: unknown;
  contextWindowTokens?: unknown;
  activeToolCount?: unknown;
  costRates?: {
    input?: unknown;
    output?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
  };
}

export function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function runConfigurationAnnotations(config: RunConfiguration): Attrs {
  const attrs: Attrs = { "harness": "pi" };
  if (Array.isArray(config.sessionLabels)) {
    const labels = [...new Set(config.sessionLabels.slice(0, 32)
      .filter((label): label is string => typeof label === "string")
      .map(label => label.trim()).filter(label => label.length > 0 && label.length <= 100))];
    if (labels.length > 0) attrs["session_labels"] = labels;
  }
  for (const key of ["model", "provider", "effort"] as const) {
    const value = config[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 200) {
      attrs[key] = value;
    }
  }
  const contextWindowTokens = tokenCount(config.contextWindowTokens);
  if (contextWindowTokens !== undefined && contextWindowTokens > 0) {
    attrs["context_window_tokens"] = contextWindowTokens;
  }
  const activeToolCount = tokenCount(config.activeToolCount);
  if (activeToolCount !== undefined) {
    attrs["active_tool_count"] = activeToolCount;
  }
  if (config.costRates !== undefined) {
    const rateFields = [
      ["input", "rate_input_per_mtok"],
      ["output", "rate_output_per_mtok"],
      ["cacheRead", "rate_cache_read_per_mtok"],
      ["cacheWrite", "rate_cache_write_per_mtok"],
    ] as const;
    const parsedRates: Array<[string, number]> = [];
    for (const [src, dst] of rateFields) {
      const rate = nonNegativeNumber(config.costRates[src]);
      if (rate !== undefined) parsedRates.push([dst, rate]);
    }
    if (parsedRates.some(([, rate]) => rate > 0)) {
      for (const [dst, rate] of parsedRates) attrs[dst] = rate;
    }
  }
  return attrs;
}

export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Extract USD cost fields from a Pi `usage` object (`usage.cost`). */
export function usageCostAnnotations(usage: unknown): Attrs {
  const attrs: Attrs = {};
  const u = record(usage);
  const rawCost = u.cost;
  if (typeof rawCost === "number") {
    const total = nonNegativeNumber(rawCost);
    if (total !== undefined) attrs["cost_usd"] = total;
    return attrs;
  }
  const cost = record(rawCost);
  const fields = [
    ["total", "cost_usd"],
    ["input", "cost_input_usd"],
    ["output", "cost_output_usd"],
    ["cacheRead", "cost_cache_read_usd"],
    ["cacheWrite", "cost_cache_write_usd"],
  ] as const;
  for (const [src, dst] of fields) {
    const value = nonNegativeNumber(cost[src]);
    if (value !== undefined) attrs[dst] = value;
  }
  return attrs;
}

export function reportedTokenUsage(message: unknown): { input?: number; output?: number; costUsd?: number } {
  const usage = record(record(message).usage);
  const costAttrs = usageCostAnnotations(usage);
  return {
    input: tokenCount(usage.input),
    output: tokenCount(usage.output),
    costUsd: typeof costAttrs["cost_usd"] === "number" ? costAttrs["cost_usd"] : undefined,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function correlationId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : undefined;
}

export function traceIdFromTraceparent(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^[\da-fA-F]{2}-([\da-fA-F]{32})-[\da-fA-F]{16}-[\da-fA-F]{2}$/.exec(value.trim());
  if (!match) return undefined;
  const traceId = match[1]!.toLowerCase();
  return /^0+$/.test(traceId) ? undefined : traceId;
}

export function headerValue(headers: unknown, ...names: string[]): string | undefined {
  if (headers === null || typeof headers !== "object" || Array.isArray(headers)) return undefined;
  const wanted = new Set(names.map(name => name.toLowerCase()));
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (!wanted.has(key.toLowerCase())) continue;
    const id = correlationId(value);
    if (id !== undefined) return id;
  }
  return undefined;
}

/** Whitelist metadata only. Missing/invalid usage stays absent, never zero. */
export function assistantAnnotations(message: unknown, stream: {
  startNs: bigint;
  firstUpdateNs: bigint | null;
  updates: number;
  bytes: number;
  requestId?: string;
  responseId?: string;
  traceId?: string;
} | undefined, endNs: bigint): Attrs {
  const attrs: Attrs = {
    "kind": "assistant-message",
    ...(stream === undefined ? {} : {
      "duration_ns": Number(endNs - stream.startNs),
      "updates": stream.updates,
      "bytes": stream.bytes,
    }),
  };
  if (stream !== undefined && stream.firstUpdateNs !== null) {
    attrs["first_content_ns"] = Number(stream.firstUpdateNs - stream.startNs);
  }
  const msg = record(message);
  for (const key of ["provider", "model", "stopReason"] as const) {
    if (typeof msg[key] === "string" && msg[key].length <= 200) {
      attrs[key === "stopReason" ? "stop_reason" : key] = msg[key];
    }
  }
  const responseId = correlationId(msg.responseId) ?? correlationId(msg.response_id) ?? correlationId(stream?.responseId);
  if (responseId !== undefined) attrs["response_id"] = responseId;
  const requestId = correlationId(stream?.requestId) ?? correlationId(msg.requestId) ?? correlationId(msg.request_id);
  if (requestId !== undefined) attrs["request_id"] = requestId;
  const traceId = correlationId(stream?.traceId) ?? correlationId(msg.traceId) ?? correlationId(msg.trace_id);
  if (traceId !== undefined) attrs["trace_id"] = traceId;
  const usage = record(msg.usage);
  const tokenFields = {input: "input_tokens", output: "output_tokens", cacheRead: "cache_read_tokens",
    cacheWrite: "cache_write_tokens", cacheWrite1h: "cache_write_1h_tokens",
    reasoning: "reasoning_tokens", totalTokens: "total_tokens"} as const;
  for (const key of ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "reasoning", "totalTokens"] as const) {
    const value = usage[key];
    if (tokenCount(value) !== undefined) {
      attrs[tokenFields[key]] = value as number;
    }
  }
  if (typeof attrs["input_tokens"] === "number") {
    attrs["prompt_tokens"] = attrs["input_tokens"]
      + (typeof attrs["cache_read_tokens"] === "number" ? attrs["cache_read_tokens"] : 0)
      + (typeof attrs["cache_write_tokens"] === "number" ? attrs["cache_write_tokens"] : 0);
  }
  Object.assign(attrs, usageCostAnnotations(usage));
  return attrs;
}

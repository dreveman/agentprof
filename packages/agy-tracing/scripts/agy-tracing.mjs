#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// packages/agy-tracing/main.ts
import { readFileSync as readFileSync7 } from "node:fs";
import { mkdir as mkdir3 } from "node:fs/promises";
import { basename as basename2, dirname as dirname4, resolve as resolve2, join as join4 } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { randomUUID as randomUUID3 } from "node:crypto";

// packages/pi-tracing/extensions/pi-tracing/machine.ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
var FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
var FNV1A_64_PRIME = 0x100000001b3n;
var UINT64_MASK = 0xffffffffffffffffn;
var UINT32_MASK = 0xffffffffn;
var utf8 = new TextEncoder;
var defaultDependencies = {
  readTextFile(path) {
    return readFileSync(path, "utf8");
  },
  readSysctl(name) {
    return execFileSync("/usr/sbin/sysctl", ["-n", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1000
    });
  }
};
function fnv1a64(value) {
  let digest = FNV1A_64_OFFSET_BASIS;
  for (const byte of utf8.encode(value)) {
    digest ^= BigInt(byte);
    digest = digest * FNV1A_64_PRIME & UINT64_MASK;
  }
  return digest;
}
function machineIdFromDigest(digest) {
  const id = Number(digest & UINT32_MASK);
  return id === 0 ? 1 : id;
}
function machineIdFromBootId(rawBootId) {
  const bootId = rawBootId.trim();
  return bootId === "" ? 0 : machineIdFromDigest(fnv1a64(bootId));
}
function resolveMachineIdentity(platform = process.platform, dependencies = defaultDependencies) {
  try {
    if (platform === "linux") {
      const id = machineIdFromBootId(dependencies.readTextFile("/proc/sys/kernel/random/boot_id"));
      return id === 0 ? { id: 0, source: "unavailable" } : { id, source: "linux-boot-id" };
    }
    if (platform === "darwin") {
      const id = machineIdFromBootId(dependencies.readSysctl("kern.bootsessionuuid"));
      return id === 0 ? { id: 0, source: "unavailable" } : { id, source: "darwin-boot-session" };
    }
  } catch {}
  return { id: 0, source: "unavailable" };
}
var cachedMachineIdentity;
function currentMachineIdentity() {
  cachedMachineIdentity ??= resolveMachineIdentity();
  return cachedMachineIdentity;
}

// packages/agy-tracing/control.ts
import { readFileSync as readFileSync2 } from "node:fs";
var object = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var string = (v) => typeof v === "string" ? v : "";
var integer = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
var nonNegativeNumber = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
function validConversationId(id) {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/.test(id);
}
var CONTROL_RE = /^(?:\/)?tracing[ \t]+(start|stop|status)(?:[ \t]+([^\r\n]+))?$/;
var DRIVE_RE = /^(?:\/)?tracing[ \t]+drive(?:[ \t]+(status|dismiss))?$/;
function parseControlPrompt(text) {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes(`
`) || trimmed.includes("\r"))
    return;
  const drive = DRIVE_RE.exec(trimmed);
  if (drive) {
    return { kind: "drive", subcommand: drive[1] ?? "status" };
  }
  const match = CONTROL_RE.exec(trimmed);
  if (!match)
    return;
  const action = match[1];
  const rawOutput = match[2]?.trim();
  if (action !== "start" && rawOutput)
    return;
  return { kind: "control", action, ...rawOutput ? { outputPath: rawOutput } : {} };
}
function controlPrompt(text) {
  return parseControlPrompt(text) !== undefined;
}
function controlTool(name, args) {
  if (/(?:^|[._:/-])tracing_(start|stop|status)$/.test(name))
    return true;
  if (name === "call_mcp_tool") {
    const toolName = string(object(args).ToolName);
    if (/(?:^|[._:/-])tracing_(start|stop|status)$/.test(toolName))
      return true;
  }
  return false;
}
function parseSessionLabels(raw) {
  if (!raw)
    return [];
  const seen = new Set;
  const labels = [];
  for (const part of raw.split(",")) {
    const label = part.trim();
    if (!label || label.length > 100 || seen.has(label))
      continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 32)
      break;
  }
  return labels;
}
function buildUserMarkdownHookResponse(markdown, terminate = false) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: "",
          metadata: {
            user_markdown: markdown
          }
        }
      }
    ],
    ...terminate ? { terminationBehavior: "terminate" } : {}
  };
}
var SHELL_WRAPPERS = new Set(["sh", "bash", "dash", "zsh", "ash", "ksh"]);
function parseLinuxProcStat(statText) {
  const open = statText.indexOf("(");
  const close = statText.lastIndexOf(")");
  if (open < 0 || close <= open)
    return;
  const comm = statText.slice(open + 1, close);
  const fields = statText.slice(close + 1).trim().split(/\s+/);
  const ppid = Number.parseInt(fields[1] ?? "", 10);
  if (!Number.isSafeInteger(ppid) || ppid < 0)
    return;
  return { comm, ppid };
}
function resolveHostPid(ppid = process.ppid, platform = process.platform, read = (path, encoding) => readFileSync2(path, encoding)) {
  if (platform !== "linux" || !Number.isSafeInteger(ppid) || ppid <= 1)
    return ppid;
  let current = ppid;
  for (let hop = 0;hop < 4; hop++) {
    let parsed;
    try {
      parsed = parseLinuxProcStat(read(`/proc/${current}/stat`, "utf8"));
    } catch {
      return current;
    }
    if (!parsed || !SHELL_WRAPPERS.has(parsed.comm) || parsed.ppid <= 1)
      return current;
    current = parsed.ppid;
  }
  return current;
}
function inferProvider(model) {
  const lower = model.trim().toLowerCase();
  if (!lower)
    return "";
  if (lower.startsWith("gemini") || lower.startsWith("gemma") || lower.startsWith("orchestrator"))
    return "google";
  if (lower.startsWith("claude"))
    return "anthropic";
  if (lower.startsWith("gpt-") || /^o[134](?:$|[-_])/.test(lower) || lower.startsWith("codex"))
    return "openai";
  return "";
}

// packages/agent-tracing/find-last.ts
function findLast(values, predicate) {
  if (!values)
    return;
  for (let index = values.length - 1;index >= 0; index--) {
    const value = values[index];
    if (predicate(value))
      return value;
  }
}

// packages/pi-tracing/extensions/pi-tracing/context.ts
var CONTEXT_CATEGORIES = {
  system: "System instructions",
  rules: "Rules and memory",
  skills: "Skills",
  tools: "Tool definitions",
  environment: "Environment",
  prompts: "User prompts",
  assistant: "Assistant history",
  results: "Tool results",
  summaries: "Compaction summaries",
  overhead: "Harness overhead",
  messages: "Conversation",
  unattributed: "Unattributed"
};
var estimateContextTokens = (chars) => Math.ceil(chars / 4);
var count = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
class ContextTracker {
  previous;
  model;
  reset() {
    this.previous = undefined;
    this.model = undefined;
  }
  snapshot(items, options) {
    const baseline = this.previous === undefined || options.model !== this.model;
    const previous = baseline ? new Map : this.previous;
    const current = new Map(items.filter((i) => count(i.tokens) !== undefined).map((i) => {
      const item = Object.fromEntries(Object.entries(i).filter(([, value]) => value !== undefined));
      return [item.id, item];
    }));
    const categories = {};
    for (const item of current.values())
      categories[item.category] = (categories[item.category] ?? 0) + item.tokens;
    const changes = [];
    for (const item of current.values()) {
      const old = previous.get(item.id);
      if (!old || old.tokens !== item.tokens || old.category !== item.category)
        changes.push({
          ...item,
          change: !old ? baseline ? "baseline" : "added" : "replaced",
          delta_tokens: item.tokens - (old?.tokens ?? 0)
        });
    }
    for (const item of previous.values())
      if (!current.has(item.id))
        changes.push({ ...item, change: "removed", delta_tokens: -item.tokens });
    changes.sort((a, b) => Math.abs(b.delta_tokens) - Math.abs(a.delta_tokens));
    this.previous = current;
    this.model = options.model;
    const measured = options.categories ?? categories;
    return {
      version: 1,
      stage: options.stage,
      basis: options.basis ?? "chars/4",
      coverage: options.coverage ?? "partial",
      baseline,
      ...options.item_stage ? { item_stage: options.item_stage } : {},
      categories: measured,
      ...Object.keys(measured).length ? { estimated_tokens: Object.values(measured).reduce((a, b) => a + b, 0) } : {},
      ...count(options.reported_tokens) !== undefined ? { reported_tokens: options.reported_tokens } : {},
      ...count(options.window_tokens) !== undefined ? { window_tokens: options.window_tokens } : {},
      ...count(options.compact_threshold_tokens) !== undefined ? { compact_threshold_tokens: options.compact_threshold_tokens } : {},
      ...count(options.effective_window_tokens) !== undefined ? { effective_window_tokens: options.effective_window_tokens } : {},
      ...options.model ? { model: options.model } : {},
      changes: changes.slice(0, 64),
      omitted_changes: Math.max(0, changes.length - 64)
    };
  }
}

// packages/agent-tracing/context.ts
function attachContext(slice, snapshot, counters, at = slice.start) {
  slice.attrs.context = { ...snapshot, sample_offset_ns: Number(at - slice.start) };
  for (const [key, value] of Object.entries(snapshot.categories)) {
    const name = CONTEXT_CATEGORIES[key] ?? key;
    let counter = counters.find((c) => c.session === slice.session && c.name === `Context: ${name}`);
    if (!counter) {
      counter = { session: slice.session, name: `Context: ${name}`, group: "Context", unit: "tokens", axis: "llm.context.tokens", samples: [] };
      counters.push(counter);
    }
    counter.samples.push({ at, value });
  }
  for (const c of counters.filter((c) => c.session === slice.session && c.group === "Context"))
    if (!Object.keys(snapshot.categories).some((key) => c.name === `Context: ${CONTEXT_CATEGORIES[key] ?? key}`))
      c.samples.push({ at, value: 0 });
}

// packages/pi-tracing/extensions/pi-tracing/encoder.ts
var WIRE_VARINT = 0;
var WIRE_FIXED64 = 1;
var WIRE_LD = 2;
var TRACK_EVENT_BEGIN = 1;
var TRACK_EVENT_END = 2;
var TRACK_EVENT_INSTANT = 3;
var TRACK_EVENT_COUNTER = 4;
var SIBLING_MERGE_BY_TRACK_NAME = 1;
var SIBLING_MERGE_NONE = 2;
var CLOCK_REALTIME = 1;
var CLOCK_BOOTTIME = 6;
var COUNTER_UNIT_UNSPECIFIED = 0;
var COUNTER_UNIT_COUNT = 2;
var COUNTER_UNIT_BYTES = 3;
var textEncoder = new TextEncoder;
function encodeVarint(value) {
  let x = typeof value === "number" ? BigInt(value) : value;
  if (x < 0n)
    throw new Error("pi-tracing encoder: negative varint unsupported");
  const out = [];
  while (x > 0x7fn) {
    out.push(Number(x & 0x7fn | 0x80n));
    x >>= 7n;
  }
  out.push(Number(x));
  return out;
}
function encodeFixed64(value) {
  let x = typeof value === "number" ? BigInt(value) : value;
  if (x < 0n)
    throw new Error("pi-tracing encoder: negative fixed64 unsupported");
  const out = [];
  for (let i = 0;i < 8; i++) {
    out.push(Number(x & 0xffn));
    x >>= 8n;
  }
  return out;
}
function encodeTag(fieldNo, wire) {
  return encodeVarint(fieldNo << 3 | wire);
}
function encodeUint32Field(fieldNo, value) {
  if (!Number.isInteger(value) || value < 0 || value > 4294967295) {
    throw new Error(`pi-tracing encoder: uint32 out of range (field ${fieldNo})`);
  }
  return [...encodeTag(fieldNo, WIRE_VARINT), ...encodeVarint(value)];
}
function encodeUint64Field(fieldNo, value) {
  return [...encodeTag(fieldNo, WIRE_VARINT), ...encodeVarint(value)];
}
function encodeStringField(fieldNo, value) {
  const bytes = textEncoder.encode(value);
  return [
    ...encodeTag(fieldNo, WIRE_LD),
    ...encodeVarint(bytes.length),
    ...bytes
  ];
}
function encodeBytesField(fieldNo, bytes) {
  const len = bytes.length;
  return [...encodeTag(fieldNo, WIRE_LD), ...encodeVarint(len), ...bytes];
}
function encodeFixed64Field(fieldNo, value) {
  return [...encodeTag(fieldNo, WIRE_FIXED64), ...encodeFixed64(value)];
}
function concat(...parts) {
  const out = [];
  for (const part of parts) {
    for (const byte of part)
      out.push(byte);
  }
  return out;
}
function toU8(bytes) {
  return bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
}
function encodeDoubleField(fieldNo, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, true);
  return [...encodeTag(fieldNo, WIRE_FIXED64), ...bytes];
}
function buildDebugAnnotation(name, value) {
  const parts = name === undefined ? [] : [encodeStringField(10, name)];
  if (typeof value === "boolean") {
    parts.push(encodeUint32Field(2, value ? 1 : 0));
  } else if (typeof value === "number") {
    if (Number.isSafeInteger(value)) {
      parts.push(encodeUint64Field(value >= 0 ? 3 : 4, BigInt.asUintN(64, BigInt(value))));
    } else {
      parts.push(encodeDoubleField(5, value));
    }
  } else if (typeof value === "string") {
    parts.push(encodeStringField(6, value));
  } else if (Array.isArray(value)) {
    for (const item of value)
      parts.push(encodeBytesField(12, buildDebugAnnotation(undefined, item)));
  } else {
    for (const [key, item] of Object.entries(value))
      parts.push(encodeBytesField(11, buildDebugAnnotation(key, item)));
  }
  return concat(...parts);
}
function buildTrackEvent(args) {
  if (args.trackUuid === 0n)
    throw new Error("pi-tracing encoder: track_uuid 0 is the implicit global track; pass an explicit track");
  if (args.type === TRACK_EVENT_COUNTER && args.counterValue === undefined && args.doubleCounterValue === undefined) {
    throw new Error("pi-tracing encoder: TYPE_COUNTER requires counterValue or doubleCounterValue");
  }
  const parts = [
    encodeUint32Field(9, args.type),
    encodeUint64Field(11, args.trackUuid)
  ];
  for (const category of args.categories) {
    parts.push(encodeStringField(22, category));
  }
  if (args.name !== undefined)
    parts.push(encodeStringField(23, args.name));
  if (args.counterValue !== undefined) {
    parts.push([...encodeTag(30, WIRE_VARINT), ...encodeVarint(args.counterValue)]);
  } else if (args.doubleCounterValue !== undefined) {
    parts.push(encodeDoubleField(44, args.doubleCounterValue));
  }
  if (args.flowIds !== undefined) {
    for (const flowId of args.flowIds) {
      if (flowId === 0n)
        throw new Error("pi-tracing encoder: flow id 0 is reserved");
      parts.push(encodeFixed64Field(47, flowId));
    }
  }
  if (args.terminatingFlowIds !== undefined) {
    for (const flowId of args.terminatingFlowIds) {
      if (flowId === 0n)
        throw new Error("pi-tracing encoder: flow id 0 is reserved");
      parts.push(encodeFixed64Field(48, flowId));
    }
  }
  if (args.debugAnnotations !== undefined) {
    for (const [name, value] of Object.entries(args.debugAnnotations)) {
      parts.push(encodeBytesField(4, buildDebugAnnotation(name, value)));
    }
  }
  return toU8(concat(...parts));
}
function buildProcessDescriptor(info) {
  const parts = [encodeUint32Field(1, info.pid)];
  parts.push(encodeStringField(6, info.processName));
  for (const label of info.labels)
    parts.push(encodeStringField(8, label));
  return concat(...parts);
}
function buildCounterDescriptor(info) {
  if (!info.unitName)
    throw new Error("pi-tracing encoder: counter unit_name is required");
  const parts = [encodeUint32Field(3, info.unit), encodeStringField(6, info.unitName)];
  if (info.yAxisShareKey !== undefined)
    parts.push(encodeStringField(7, info.yAxisShareKey));
  return concat(...parts);
}
function buildTrackDescriptor(args) {
  if (args.uuid === 0n)
    throw new Error("pi-tracing encoder: TrackDescriptor uuid 0 is reserved for the implicit track");
  const parts = [encodeUint64Field(1, args.uuid)];
  if (args.name !== undefined)
    parts.push(encodeStringField(2, args.name));
  if (args.process !== undefined)
    parts.push(encodeBytesField(3, buildProcessDescriptor(args.process)));
  if (args.thread !== undefined)
    parts.push(encodeBytesField(4, concat(encodeUint32Field(1, args.thread.pid), encodeUint64Field(2, args.thread.tid), ...args.thread.threadName === undefined ? [] : [encodeStringField(5, args.thread.threadName)])));
  if (args.parentUuid !== undefined)
    parts.push(encodeUint64Field(5, args.parentUuid));
  if (args.counter !== undefined)
    parts.push(encodeBytesField(8, buildCounterDescriptor(args.counter)));
  if (args.description !== undefined)
    parts.push(encodeStringField(14, args.description));
  if (args.siblingMergeBehavior !== undefined)
    parts.push(encodeUint32Field(15, args.siblingMergeBehavior));
  return toU8(concat(...parts));
}
function buildClockSnapshot(clocks, primaryTraceClock) {
  const parts = [];
  for (const clock of clocks) {
    const clockBytes = concat(encodeUint32Field(1, clock.clockId), encodeUint64Field(2, clock.timestampNs));
    parts.push(encodeBytesField(1, clockBytes));
  }
  parts.push(encodeUint32Field(2, primaryTraceClock));
  return toU8(concat(...parts));
}
function buildTracePacket(args) {
  if (args.seqId === 0)
    throw new Error("pi-tracing encoder: trusted_packet_sequence_id must be nonzero");
  const set = [args.trackEvent, args.trackDescriptor, args.clockSnapshot].filter((part) => part !== undefined);
  if (set.length !== 1)
    throw new Error("pi-tracing encoder: TracePacket needs exactly one data field");
  if (args.timestampNs === undefined !== (args.clockId === undefined)) {
    throw new Error("pi-tracing encoder: timestamp and clock id must be provided together");
  }
  if (args.trackEvent !== undefined && args.timestampNs === undefined) {
    throw new Error("pi-tracing encoder: TrackEvent packets require a timestamp and clock id");
  }
  const parts = [encodeUint32Field(10, args.seqId)];
  if (args.machineId !== undefined && args.machineId !== 0) {
    parts.push(encodeUint32Field(98, args.machineId));
  }
  if (args.timestampNs !== undefined && args.clockId !== undefined) {
    parts.unshift(encodeUint32Field(58, args.clockId));
    parts.unshift(encodeUint64Field(8, args.timestampNs));
  }
  if (args.trackEvent !== undefined)
    parts.push(encodeBytesField(11, args.trackEvent));
  if (args.trackDescriptor !== undefined)
    parts.push(encodeBytesField(60, args.trackDescriptor));
  if (args.clockSnapshot !== undefined)
    parts.push(encodeBytesField(6, args.clockSnapshot));
  return toU8(concat(...parts));
}
function framePacket(packet) {
  return toU8(encodeBytesField(1, packet));
}

// packages/agent-tracing/trace.ts
var compareTime = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function realtimeToBoottime(realtimeNs, clocks) {
  if (!clocks.length)
    throw new Error("Missing boot/realtime clock snapshot");
  let chosen = clocks[0];
  for (const snapshot of clocks) {
    if (snapshot.realtimeNs <= realtimeNs)
      chosen = snapshot;
    else
      break;
  }
  const boottime = realtimeNs + (chosen.boottimeNs - chosen.realtimeNs);
  return boottime < 0n ? 0n : boottime;
}
function writeTrace(options) {
  if (!options.capture || !Number.isInteger(options.pid) || options.pid <= 0)
    throw new Error("Missing process/capture identity");
  if (!options.clocks.length)
    throw new Error("Missing boot/realtime clock snapshot");
  const sortedClocks = [...options.clocks].sort((a, b) => compareTime(a.realtimeNs, b.realtimeNs));
  const toBoot = (at) => realtimeToBoottime(at, sortedClocks);
  const uuid = (key) => fnv1a64(`${options.capture}:${key}`) || 1n;
  const seqId = Number(uuid("sequence") & 0xffffffffn) || 1;
  const packets = [];
  const packet = (data, at) => packets.push(framePacket(buildTracePacket({
    seqId,
    machineId: options.machineId,
    ...at === undefined ? {} : { timestampNs: toBoot(at), clockId: CLOCK_BOOTTIME },
    ...data
  })));
  for (const clock of sortedClocks)
    packet({ clockSnapshot: buildClockSnapshot([
      { clockId: CLOCK_BOOTTIME, timestampNs: clock.boottimeNs },
      { clockId: CLOCK_REALTIME, timestampNs: clock.realtimeNs }
    ], CLOCK_BOOTTIME) });
  const process2 = uuid("process");
  packet({ trackDescriptor: buildTrackDescriptor({ uuid: process2, process: {
    pid: options.pid,
    processName: options.processName,
    labels: [options.processLabel]
  } }) });
  const mainThreadSlices = options.mainThread ? options.slices.filter((s) => s.onMainThread === true).map((s) => ({
    ...s,
    flows: [...s.flows],
    terminatingFlows: [...s.terminatingFlows ?? []]
  })) : [];
  const waitFlowsBySlice = new Map;
  if (options.mainThread) {
    const NEAR_NS = 5000000n;
    for (const slice of options.slices) {
      if (slice.onMainThread)
        continue;
      const kind = slice.attrs.kind;
      if (kind !== "assistant-message" && kind !== "tool-execution")
        continue;
      if (slice.end === undefined || slice.end <= slice.start)
        continue;
      const flowId = uuid(`wait-flow:${slice.session}:${slice.id}`);
      const list = waitFlowsBySlice.get(slice) ?? [];
      list.push(flowId);
      waitFlowsBySlice.set(slice, list);
      const isTool = kind === "tool-execution";
      const callId = typeof slice.attrs.call_id === "string" ? slice.attrs.call_id : undefined;
      const existingOrigin = mainThreadSlices.find((m) => m.session === slice.session && (isTool && callId && m.attrs.call_id === callId && m.name.startsWith("tool-prepare:") || !isTool && m.name === "model-request" && m.start >= slice.start - NEAR_NS && m.start <= slice.start + NEAR_NS));
      if (existingOrigin) {
        existingOrigin.flows.push(flowId);
      } else {
        mainThreadSlices.push({
          id: `origin:${slice.id}`,
          session: slice.session,
          track: "Main thread",
          name: isTool ? `tool-dispatch:${slice.name}` : "model-request",
          start: slice.start > 0n ? slice.start - 1n : slice.start,
          attrs: { kind: "thread-work", ...callId ? { call_id: callId } : {} },
          flows: [flowId],
          onMainThread: true
        });
      }
      const existingDone = mainThreadSlices.find((m) => m.session === slice.session && (isTool && callId && m.attrs.call_id === callId && m.name.startsWith("tool-ingest:") || !isTool && m.name === "response-finalize" && m.start >= slice.end - NEAR_NS && m.start <= slice.end + NEAR_NS));
      if (existingDone) {
        existingDone.terminatingFlows ??= [];
        existingDone.terminatingFlows.push(flowId);
      } else {
        mainThreadSlices.push({
          id: `complete:${slice.id}`,
          session: slice.session,
          track: "Main thread",
          name: isTool ? `tool-complete:${slice.name}` : "response-complete",
          start: slice.end + 1n,
          attrs: { kind: "thread-work", ...callId ? { call_id: callId } : {} },
          flows: [],
          terminatingFlows: [flowId],
          onMainThread: true
        });
      }
    }
  }
  const mainThreadUuid = options.mainThread && mainThreadSlices.length > 0 ? uuid(`thread:${options.mainThread.tid}`) : undefined;
  if (mainThreadUuid !== undefined && options.mainThread) {
    packet({ trackDescriptor: buildTrackDescriptor({ uuid: mainThreadUuid, thread: {
      pid: options.pid,
      tid: options.mainThread.tid,
      threadName: options.mainThread.name ?? options.processName
    } }) });
  }
  const events = [];
  const event = (at, rank, trackUuid, type, name, attrs, flows, counterValue, terminatingFlows, doubleCounterValue) => {
    events.push({ at, rank, data: buildTrackEvent({
      trackUuid,
      type,
      name,
      categories: type === TRACK_EVENT_END ? [] : [`${options.category}.${name?.startsWith("profile (") || name === "run-configuration" ? "metadata" : "activity"}`],
      debugAnnotations: attrs,
      flowIds: flows,
      terminatingFlowIds: terminatingFlows,
      counterValue,
      doubleCounterValue
    }) });
  };
  if (mainThreadUuid !== undefined) {
    let cursor = -1n;
    for (const slice of [...mainThreadSlices].sort((a, b) => compareTime(a.start, b.start))) {
      const start = cursor >= 0n && slice.start < cursor ? cursor : slice.start;
      const rawEnd = slice.end;
      const attrs = { ...slice.attrs, capture_id: uuid(`capture:${slice.session}`).toString(16) };
      const outFlows = [...new Set(slice.flows)];
      const termFlows = [...new Set(slice.terminatingFlows ?? [])];
      if (rawEnd === undefined) {
        event(start, -1, mainThreadUuid, TRACK_EVENT_INSTANT, slice.name, attrs, outFlows.length ? outFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
      } else {
        const end = rawEnd < start ? start : rawEnd;
        event(start, 0, mainThreadUuid, TRACK_EVENT_BEGIN, slice.name, attrs, outFlows.length ? outFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
        event(end, end === start ? 1 : -2, mainThreadUuid, TRACK_EVENT_END);
        cursor = end;
      }
    }
  }
  for (const session of options.sessions) {
    const root = uuid(`capture:${session.id}`), profile = uuid(`profile:${session.id}`);
    packet({ trackDescriptor: buildTrackDescriptor({ uuid: root, parentUuid: process2, name: "agentprof.capture", siblingMergeBehavior: SIBLING_MERGE_NONE }) });
    packet({ trackDescriptor: buildTrackDescriptor({ uuid: profile, parentUuid: root, name: "Session" }) });
    event(session.start, -4, profile, TRACK_EVENT_BEGIN, "profile (1)", { ...session.attrs, kind: "capture", schema_version: 1, session_id: session.id, capture_id: root.toString(16) });
    const configSlices = options.slices.filter((s) => s.session === session.id && s.name === "run-configuration").sort((a, b) => compareTime(a.start, b.start));
    for (const cfg of configSlices) {
      const start = cfg.start < session.start ? session.start : cfg.start;
      const rawEnd = cfg.end;
      if (rawEnd === undefined || rawEnd <= start) {
        event(start, -1, profile, TRACK_EVENT_INSTANT, cfg.name, cfg.attrs);
      } else {
        const end = rawEnd > session.end ? session.end : rawEnd;
        event(start, 0, profile, TRACK_EVENT_BEGIN, cfg.name, cfg.attrs);
        event(end, -2, profile, TRACK_EVENT_END);
      }
    }
    event(session.end, 4, profile, TRACK_EVENT_END);
    const groups = new Map;
    for (const slice of options.slices.filter((s) => s.session === session.id && s.name !== "run-configuration" && !(mainThreadUuid !== undefined && s.onMainThread === true))) {
      const group = groups.get(slice.track) ?? [];
      group.push(slice);
      groups.set(slice.track, group);
    }
    for (const [name, slices] of groups) {
      const lanes = [];
      for (const slice of slices.sort((a, b) => compareTime(a.start, b.start))) {
        let lane = lanes.find((l) => l.end <= slice.start);
        if (!lane) {
          lane = { uuid: uuid(`${session.id}:${name}:${lanes.length}`), end: slice.start };
          lanes.push(lane);
          packet({ trackDescriptor: buildTrackDescriptor({ uuid: lane.uuid, parentUuid: root, name, siblingMergeBehavior: SIBLING_MERGE_BY_TRACK_NAME }) });
        }
        lane.end = slice.end === slice.start ? slice.start + 1n : slice.end ?? slice.start;
        const combinedFlows = [...new Set([...slice.flows, ...waitFlowsBySlice.get(slice) ?? []])];
        const termFlows = [...new Set(slice.terminatingFlows ?? [])];
        event(slice.start, slice.end === undefined ? -1 : 0, lane.uuid, slice.end === undefined ? TRACK_EVENT_INSTANT : TRACK_EVENT_BEGIN, slice.name, slice.attrs, combinedFlows.length ? combinedFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
        if (slice.end !== undefined)
          event(slice.end, slice.end === slice.start ? 1 : -2, lane.uuid, TRACK_EVENT_END);
      }
    }
    const describedGroups = new Set;
    for (const counter of options.counters.filter((c) => c.session === session.id && c.samples.length)) {
      const id = uuid(`${session.id}:counter:${counter.name}`);
      const parent = counter.group ? uuid(`${session.id}:group:${counter.group}`) : root;
      if (counter.group && !describedGroups.has(counter.group)) {
        packet({ trackDescriptor: buildTrackDescriptor({ uuid: parent, parentUuid: root, name: counter.group }) });
        describedGroups.add(counter.group);
      }
      packet({ trackDescriptor: buildTrackDescriptor({
        uuid: id,
        parentUuid: parent,
        name: counter.name,
        counter: { unit: 0, unitName: counter.unit, ...counter.axis ? { yAxisShareKey: counter.axis } : {} }
      }) });
      if (counter.double) {
        if (!counter.group)
          event(session.start, -3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, 0);
        for (const sample of counter.samples.sort((a, b) => compareTime(a.at, b.at)))
          event(sample.at, 2, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, sample.value);
        event(session.end, 3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, 0);
      } else {
        if (!counter.group)
          event(session.start, -3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, 0n);
        for (const sample of counter.samples.sort((a, b) => compareTime(a.at, b.at)))
          event(sample.at, 2, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, BigInt(sample.value));
        event(session.end, 3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, 0n);
      }
    }
  }
  events.sort((a, b) => compareTime(a.at, b.at) || a.rank - b.rank);
  for (const e of events)
    packet({ trackEvent: e.data }, e.at);
  return Buffer.concat(packets);
}

// packages/pi-tracing/extensions/pi-tracing/annotations.ts
var MAX_TOOL_OUTPUT_CHARS = 65536;
function toolOutputLimit(setting = process.env.AGENTPROF_TOOL_OUTPUT_CHARS) {
  const value = setting?.trim() ?? "";
  return /^\d+$/.test(value) ? Math.min(Number(value), MAX_TOOL_OUTPUT_CHARS) : 0;
}
function responseTextLimit(setting = process.env.AGENTPROF_RESPONSE_TEXT_CHARS) {
  return toolOutputLimit(setting ?? "");
}
function toolOutputAnnotations(output, captureContents, limit = toolOutputLimit()) {
  if (!captureContents || limit === 0 || typeof output !== "string")
    return {};
  if (output.length <= limit)
    return { output };
  let size = limit;
  if (/[\uD800-\uDBFF]/.test(output[size - 1]))
    size--;
  return { output: output.slice(0, size), output_truncated: true };
}
function responseTextAnnotations(text, captureContents, limit = responseTextLimit()) {
  const { output, output_truncated } = toolOutputAnnotations(text, captureContents, limit);
  if (output === undefined)
    return {};
  return { text: output, ...output_truncated === undefined ? {} : { text_truncated: output_truncated } };
}
function toolArgumentAnnotations(input, mode) {
  if (mode === false || mode === "disabled")
    return {};
  const attrs = {};
  let json;
  try {
    json = JSON.stringify(input);
  } catch {}
  if (json === undefined) {
    attrs["serializable"] = false;
    return attrs;
  }
  attrs["bytes"] = new TextEncoder().encode(json).length;
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const keys = Object.keys(input);
    attrs["keys"] = keys.slice(0, 12).map((key) => key.slice(0, 200));
    if (keys.length > 12 || keys.some((key) => key.length > 200))
      attrs["keys_truncated"] = true;
  }
  if (mode === "metadata")
    return attrs;
  let remainingNodes = 128;
  let remainingText = 65536;
  let truncated = false;
  const copy = (value, depth) => {
    if (--remainingNodes < 0 || depth > 8) {
      truncated = true;
      return;
    }
    if (typeof value === "boolean" || typeof value === "number" && Number.isFinite(value))
      return value;
    if (typeof value === "string") {
      let size = Math.min(value.length, remainingText);
      if (size < value.length && size > 0 && /[\uD800-\uDBFF]/.test(value[size - 1]))
        size--;
      remainingText -= size;
      if (size < value.length)
        truncated = true;
      return value.slice(0, size);
    }
    if (Array.isArray(value)) {
      const result = [];
      for (const item of value) {
        const child = copy(item, depth + 1);
        if (child === undefined)
          break;
        result.push(child);
      }
      return result;
    }
    if (value !== null && typeof value === "object") {
      const result = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        if (remainingNodes <= 0 || remainingText < key.length) {
          truncated = true;
          break;
        }
        remainingText -= key.length;
        const child = copy(item, depth + 1);
        if (child !== undefined)
          result[key] = child;
      }
      return result;
    }
    truncated = true;
    return;
  };
  const value = copy(JSON.parse(json), 0);
  if (value !== undefined)
    attrs["args"] = value;
  if (truncated)
    attrs["truncated"] = true;
  return attrs;
}
function promptAnnotations(prompt, captureText) {
  if (typeof prompt !== "string")
    return {};
  const attrs = { length: prompt.length };
  if (captureText) {
    let limit = 65536;
    if (prompt.length > limit && /[\uD800-\uDBFF]/.test(prompt[limit - 1]))
      limit--;
    attrs["text"] = prompt.slice(0, limit);
    if (prompt.length > limit)
      attrs["truncated"] = true;
  }
  return attrs;
}
function nonNegativeNumber2(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function usageCostAnnotations(usage) {
  const attrs = {};
  const u = record(usage);
  const rawCost = u.cost;
  if (typeof rawCost === "number") {
    const total = nonNegativeNumber2(rawCost);
    if (total !== undefined)
      attrs["cost_usd"] = total;
    return attrs;
  }
  const cost = record(rawCost);
  const fields = [
    ["total", "cost_usd"],
    ["input", "cost_input_usd"],
    ["output", "cost_output_usd"],
    ["cacheRead", "cost_cache_read_usd"],
    ["cacheWrite", "cost_cache_write_usd"]
  ];
  for (const [src, dst] of fields) {
    const value = nonNegativeNumber2(cost[src]);
    if (value !== undefined)
      attrs[dst] = value;
  }
  return attrs;
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function correlationId(value) {
  if (typeof value !== "string")
    return;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : undefined;
}

// packages/agy-tracing/transcript.ts
import { readFile, stat } from "node:fs/promises";
var MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;
function parseIsoNs(value) {
  if (typeof value !== "string" || !value.trim())
    return;
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms))
    return;
  return BigInt(Math.trunc(ms)) * 1000000n;
}
function extractUserRequest(content) {
  const match = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(content);
  return match ? match[1].trim() : content.trim();
}
function stripToolTimestamps(content) {
  let rest = content;
  let createdAtNs;
  let completedAtNs;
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
  return { createdAtNs, completedAtNs, body: rest };
}
function extractSubagentLink(text) {
  if (!text.includes("Created the following subagent:"))
    return;
  const match = /Created the following subagent:\s*(\{[\s\S]*?\})/.exec(text);
  if (!match)
    return;
  try {
    const parsed = object(JSON.parse(match[1]));
    const conversationId = string(parsed.conversationId).trim();
    if (!validConversationId(conversationId))
      return;
    const logUri = string(parsed.logAbsoluteUri).trim() || undefined;
    return { conversationId, ...logUri ? { logUri } : {} };
  } catch {
    return;
  }
}
function extractSystemMessage(content) {
  const match = /\[Message\][^\r\n]*\bsender=([^\s\r\n]+)[^\r\n]*\bcontent=([\s\S]*?)(?:\r?\n<\/SYSTEM_MESSAGE>|$)/.exec(content);
  if (!match)
    return {};
  return { sender: match[1]?.trim() || undefined, text: match[2]?.trim() || undefined };
}
function readCostFields(raw) {
  const usage = object(raw.usage);
  const fromUsage = usageCostAnnotations(usage);
  const costUsd = nonNegativeNumber(raw.cost_usd) ?? (typeof fromUsage.cost_usd === "number" ? fromUsage.cost_usd : undefined);
  const costInputUsd = nonNegativeNumber(raw.cost_input_usd) ?? (typeof fromUsage.cost_input_usd === "number" ? fromUsage.cost_input_usd : undefined);
  const costOutputUsd = nonNegativeNumber(raw.cost_output_usd) ?? (typeof fromUsage.cost_output_usd === "number" ? fromUsage.cost_output_usd : undefined);
  const costCacheReadUsd = nonNegativeNumber(raw.cost_cache_read_usd) ?? (typeof fromUsage.cost_cache_read_usd === "number" ? fromUsage.cost_cache_read_usd : undefined);
  const costCacheWriteUsd = nonNegativeNumber(raw.cost_cache_write_usd) ?? (typeof fromUsage.cost_cache_write_usd === "number" ? fromUsage.cost_cache_write_usd : undefined);
  return {
    ...costUsd !== undefined ? { costUsd } : {},
    ...costInputUsd !== undefined ? { costInputUsd } : {},
    ...costOutputUsd !== undefined ? { costOutputUsd } : {},
    ...costCacheReadUsd !== undefined ? { costCacheReadUsd } : {},
    ...costCacheWriteUsd !== undefined ? { costCacheWriteUsd } : {}
  };
}
function parseTranscript(text, id, captureContents = true, options = {}) {
  const outputLimit = options.outputLimit ?? toolOutputLimit();
  const replyLimit = options.replyLimit ?? responseTextLimit();
  const steps = [];
  let unparseableLines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line)
      continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      unparseableLines++;
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      unparseableLines++;
      continue;
    }
    const row = parsed;
    const stepIndex = integer(row.step_index);
    if (stepIndex === undefined) {
      unparseableLines++;
      continue;
    }
    const type = string(row.type) || "UNKNOWN";
    const source = string(row.source);
    const status = string(row.status);
    const createdAtNs = parseIsoNs(row.created_at);
    const content = string(row.content);
    const step = {
      stepIndex,
      source,
      type,
      status,
      ...createdAtNs !== undefined ? { createdAtNs } : {},
      contentChars: content.length
    };
    if (type === "USER_INPUT") {
      const cleanPrompt = extractUserRequest(content);
      step.promptLength = cleanPrompt.length;
      step.controlPrompt = controlPrompt(cleanPrompt);
      if (captureContents)
        step.prompt = cleanPrompt;
    } else if (type === "SYSTEM_MESSAGE") {
      const msg = extractSystemMessage(content);
      if (msg.sender)
        step.sender = msg.sender;
      if (captureContents && msg.text)
        step.messageText = msg.text;
    } else if (type === "PLANNER_RESPONSE") {
      const model = string(row.model).trim();
      const provider = string(row.provider).trim() || inferProvider(model);
      if (model)
        step.model = model;
      if (provider)
        step.provider = provider;
      const responseId = correlationId(row.response_id) ?? correlationId(row.responseId);
      const requestId = correlationId(row.request_id) ?? correlationId(row.requestId);
      const traceId = correlationId(row.trace_id) ?? correlationId(row.traceId);
      if (responseId)
        step.responseId = responseId;
      if (requestId)
        step.requestId = requestId;
      if (traceId)
        step.traceId = traceId;
      const usage = object(row.usage);
      const inputTokens = integer(row.input_tokens) ?? integer(usage.input_tokens) ?? integer(usage.input);
      const cacheReadTokens = integer(row.cache_read_tokens) ?? integer(usage.cache_read_tokens) ?? integer(usage.cacheRead) ?? integer(usage.cached_tokens);
      const cacheWriteTokens = integer(row.cache_write_tokens) ?? integer(usage.cache_write_tokens) ?? integer(usage.cacheWrite);
      const outputTokens = integer(row.output_tokens) ?? integer(usage.output_tokens) ?? integer(usage.output);
      const reasoningTokens = integer(row.reasoning_tokens) ?? integer(usage.reasoning_tokens) ?? integer(usage.reasoning);
      const totalTokens = integer(row.total_tokens) ?? integer(usage.total_tokens) ?? integer(usage.totalTokens);
      if (inputTokens !== undefined)
        step.inputTokens = inputTokens;
      if (cacheReadTokens !== undefined)
        step.cacheReadTokens = cacheReadTokens;
      if (cacheWriteTokens !== undefined)
        step.cacheWriteTokens = cacheWriteTokens;
      if (outputTokens !== undefined)
        step.outputTokens = outputTokens;
      if (reasoningTokens !== undefined)
        step.reasoningTokens = reasoningTokens;
      if (totalTokens !== undefined)
        step.totalTokens = totalTokens;
      Object.assign(step, readCostFields(row));
      if (Array.isArray(row.tool_calls)) {
        step.toolCalls = row.tool_calls.map((tc) => {
          const item = object(tc);
          const name = string(item.name) || "tool";
          const callId = string(item.id).trim() || undefined;
          let argsChars = 0;
          try {
            argsChars = typeof item.args === "string" ? item.args.length : item.args !== undefined ? JSON.stringify(item.args).length : 0;
          } catch {
            argsChars = 0;
          }
          return {
            ...callId ? { id: callId } : {},
            name,
            argsChars,
            ...captureContents && item.args !== undefined ? { args: item.args } : {}
          };
        });
      }
      if (captureContents && replyLimit > 0) {
        if (typeof row.content === "string") {
          step.replyText = row.content.slice(0, replyLimit + 1);
        } else if (step.toolCalls && step.toolCalls.length > 0) {
          step.replyText = "";
        }
      }
    } else if (type === "GENERIC") {
      const stripped = stripToolTimestamps(content);
      if (stripped.createdAtNs !== undefined && step.createdAtNs === undefined) {
        step.createdAtNs = stripped.createdAtNs;
      }
      const completedAtNs = parseIsoNs(row.completed_at) ?? stripped.completedAtNs;
      if (completedAtNs !== undefined)
        step.completedAtNs = completedAtNs;
      if (typeof row.exit_code === "number" && Number.isSafeInteger(row.exit_code)) {
        step.exitCode = row.exit_code;
      }
      const subagent = extractSubagentLink(stripped.body);
      if (subagent)
        step.subagentLink = subagent;
      if (captureContents && outputLimit > 0 && stripped.body.length > 0) {
        step.output = stripped.body.slice(0, outputLimit + 1);
      }
      if (captureContents && typeof row.error === "string" && row.error.length > 0) {
        step.error = row.error.slice(0, 1024);
      }
    } else if (type === "CHECKPOINT") {
      const beforeTokens = integer(row.before_tokens) ?? integer(row.tokens_before) ?? integer(row.pre_compaction_tokens) ?? integer(row.input_tokens_before);
      const afterTokens = integer(row.after_tokens) ?? integer(row.tokens_after) ?? integer(row.post_compaction_tokens) ?? integer(row.input_tokens_after);
      const skipped = row.skipped === true || status.toUpperCase() === "SKIPPED";
      const failed = row.success === false || status.toUpperCase() === "ERROR" || status.toUpperCase() === "FAILED";
      const trigger = string(row.trigger).trim() || string(row.reason).trim() || "auto";
      if (beforeTokens !== undefined)
        step.beforeTokens = beforeTokens;
      if (afterTokens !== undefined)
        step.afterTokens = afterTokens;
      step.trigger = trigger;
      step.skipped = skipped;
      step.success = !skipped && !failed;
      const completedAtNs = parseIsoNs(row.completed_at);
      if (completedAtNs !== undefined)
        step.completedAtNs = completedAtNs;
    } else if (type === "ERROR_MESSAGE") {
      const errorCode = integer(row.error_code) ?? integer(row.status_code);
      if (errorCode !== undefined)
        step.errorCode = errorCode;
      if (captureContents && typeof row.error === "string" && row.error.length > 0) {
        step.error = row.error.slice(0, 1024);
      }
    }
    steps.push(step);
  }
  steps.sort((a, b) => a.stepIndex - b.stepIndex);
  const allowedSubagentSteps = new Set;
  for (const step of steps) {
    if (step.type === "PLANNER_RESPONSE" && step.toolCalls) {
      for (let ti = 0;ti < step.toolCalls.length; ti++) {
        if (step.toolCalls[ti].name === "invoke_subagent") {
          allowedSubagentSteps.add(step.stepIndex + 1 + ti);
        }
      }
    }
  }
  for (const step of steps) {
    if (step.type === "GENERIC" && step.subagentLink && !allowedSubagentSteps.has(step.stepIndex)) {
      delete step.subagentLink;
    }
  }
  return { id, steps, unparseableLines, missingChildren: [] };
}
async function readTranscriptFile(filePath, id, captureContents = true, options) {
  const info = await stat(filePath);
  if (info.size > MAX_TRANSCRIPT_BYTES) {
    throw new Error(`Antigravity transcript exceeds ${MAX_TRANSCRIPT_BYTES} bytes`);
  }
  const text = await readFile(filePath, "utf8");
  return parseTranscript(text, id, captureContents, options);
}

// packages/agy-tracing/convert.ts
var minNs = (a, b) => a < b ? a : b;
var maxNs = (a, b) => a > b ? a : b;
function buildWindows(sessionHooks, captureEnd) {
  const windows = [];
  let active;
  for (const h of sessionHooks) {
    const at = BigInt(h.at);
    if (h.event === "PreInvocation") {
      if (active) {
        active.endNs = maxNs(active.startNs, at);
        active.incomplete = true;
      }
      active = {
        startNs: at,
        endNs: captureEnd,
        incomplete: true,
        initialNumSteps: h.initialNumSteps ?? 0,
        invocationNum: h.invocationNum ?? 0,
        modelName: h.modelName,
        toolPre: [],
        toolPost: []
      };
      windows.push(active);
    } else if (h.event === "PreToolUse") {
      active?.toolPre.push(h);
    } else if (h.event === "PostToolUse") {
      active?.toolPost.push(h);
    } else if (h.event === "PostInvocation" || h.event === "Stop") {
      if (active) {
        active.endNs = maxNs(active.startNs, at);
        active.incomplete = false;
        active = undefined;
      }
    }
  }
  return windows;
}
function mapStepsToWindows(steps, windows) {
  const map = new Map;
  if (!windows.length || !steps.length)
    return map;
  const nextBound = new Array(windows.length).fill(Number.POSITIVE_INFINITY);
  let nextHigher = Number.POSITIVE_INFINITY;
  for (let i = windows.length - 1;i >= 0; i--) {
    const cur = windows[i].initialNumSteps;
    if (i + 1 < windows.length) {
      const succ = windows[i + 1].initialNumSteps;
      if (succ > cur)
        nextHigher = succ;
    }
    nextBound[i] = nextHigher > cur ? nextHigher : Number.POSITIVE_INFINITY;
  }
  let stepPtr = 0;
  for (let wi = 0;wi < windows.length; wi++) {
    const w = windows[wi];
    const lo = w.initialNumSteps;
    const hi = nextBound[wi];
    while (stepPtr < steps.length && steps[stepPtr].stepIndex < lo)
      stepPtr++;
    let scan = stepPtr;
    while (scan < steps.length && steps[scan].stepIndex < hi) {
      map.set(steps[scan].stepIndex, w);
      scan++;
    }
    stepPtr = scan;
  }
  return map;
}
function convert(capture, transcripts, hooks = []) {
  const first = BigInt(capture.start);
  const last = BigInt(capture.end);
  const captureContents = capture.capture_contents !== false;
  if (last < first)
    throw new Error("Recording end precedes start");
  const sessions = [];
  const slices = [];
  const counters = [];
  const inputs = new Map;
  const sessionBounds = new Map;
  const delegates = [];
  const add = (sessionId, id, track, name, start, end, attrs) => {
    if (start > last || (end ?? start) < first)
      return;
    const partial = start < first || end !== undefined && end > last;
    const s = {
      session: sessionId,
      id: `${sessionId}:${id}`,
      track,
      name,
      start: maxNs(first, start),
      ...end !== undefined ? { end: minNs(last, maxNs(start, end)) } : {},
      attrs: { ...attrs, ...partial ? { incomplete: true } : {} },
      flows: []
    };
    slices.push(s);
    return s;
  };
  const edge = (a, b) => {
    if (!a || !b || b.start < a.start)
      return;
    const flow = fnv1a64(`${capture.id}:${a.id}:${b.id}`) || 1n;
    a.flows.push(flow);
    b.flows.push(flow);
  };
  const hooksBySession = new Map;
  for (const h of hooks) {
    const list = hooksBySession.get(h.conversationId) ?? [];
    list.push(h);
    hooksBySession.set(h.conversationId, list);
  }
  for (const list of hooksBySession.values()) {
    list.sort((a, b) => compareTime(BigInt(a.at), BigInt(b.at)));
  }
  const childMeta = new Map;
  for (const source of transcripts) {
    const sessionHooks = hooksBySession.get(source.id) ?? [];
    const roleByStep = new Map;
    const roleByCallId = new Map;
    for (const h of sessionHooks) {
      if (h.toolCall?.name === "invoke_subagent") {
        const a = object(h.toolCall.args);
        const role = string(a.Role).trim() || string(a.TypeName).trim() || "subagent";
        if (h.stepIdx !== undefined)
          roleByStep.set(h.stepIdx, role);
        if (h.toolCall.id)
          roleByCallId.set(h.toolCall.id, role);
        if (h.event === "PostToolUse" && h.subagentLink) {
          childMeta.set(h.subagentLink.conversationId, { parent: source.id, role });
        }
      }
    }
    let lastInvokeRole;
    for (const step of source.steps) {
      if (step.type === "PLANNER_RESPONSE" && step.toolCalls) {
        const inv = step.toolCalls.find((tc) => tc.name === "invoke_subagent");
        if (inv) {
          const a = object(inv.args);
          lastInvokeRole = string(a.Role).trim() || string(a.TypeName).trim() || "subagent";
        }
      } else if (step.type === "GENERIC" && step.subagentLink) {
        if (!childMeta.has(step.subagentLink.conversationId)) {
          childMeta.set(step.subagentLink.conversationId, {
            parent: source.id,
            role: lastInvokeRole ?? "subagent"
          });
        }
      }
    }
  }
  const allSources = [...transcripts];
  const seenSourceIds = new Set(allSources.map((s) => s.id));
  for (const [convId, list] of hooksBySession) {
    if (!seenSourceIds.has(convId)) {
      seenSourceIds.add(convId);
      allSources.push({
        id: convId,
        parent: convId === capture.session ? undefined : childMeta.get(convId)?.parent ?? capture.session,
        role: childMeta.get(convId)?.role,
        steps: [],
        unparseableLines: 0,
        missingChildren: []
      });
    }
    for (const h of list) {
      if (h.event === "PostToolUse" && h.toolCall?.name === "invoke_subagent" && h.subagentLink && !childMeta.has(h.subagentLink.conversationId)) {
        const a = object(h.toolCall.args);
        const role = string(a.Role).trim() || string(a.TypeName).trim() || "subagent";
        childMeta.set(h.subagentLink.conversationId, { parent: convId, role });
      }
    }
  }
  allSources.sort((a, b) => {
    if (a.id === capture.session)
      return -1;
    if (b.id === capture.session)
      return 1;
    const aStart = hooksBySession.get(a.id)?.[0]?.at ?? a.steps[0]?.createdAtNs?.toString() ?? capture.start;
    const bStart = hooksBySession.get(b.id)?.[0]?.at ?? b.steps[0]?.createdAtNs?.toString() ?? capture.start;
    return compareTime(BigInt(aStart), BigInt(bStart));
  });
  for (const source of allSources) {
    const sh = hooksBySession.get(source.id) ?? [];
    const hookFirst = sh.length ? BigInt(sh[0].at) : undefined;
    const hookLast = sh.length ? BigInt(sh.at(-1).at) : undefined;
    const stepFirst = source.steps.find((s) => s.createdAtNs !== undefined)?.createdAtNs;
    const stepLast = findLast(source.steps, (s) => s.completedAtNs !== undefined || s.createdAtNs !== undefined);
    const stepLastNs = stepLast?.completedAtNs ?? stepLast?.createdAtNs;
    const start = source.id === capture.session ? first : maxNs(first, hookFirst ?? stepFirst ?? first);
    const end = source.id === capture.session ? last : minNs(last, maxNs(start, hookLast ?? stepLastNs ?? last));
    sessionBounds.set(source.id, { start, end });
  }
  for (const source of allSources) {
    const id = source.id;
    const isRoot = id === capture.session;
    const sh = hooksBySession.get(id) ?? [];
    const bounds = sessionBounds.get(id);
    const hasActivity = sh.some((h) => BigInt(h.at) >= first && BigInt(h.at) <= last) || source.steps.some((s) => s.createdAtNs !== undefined && s.createdAtNs >= first && s.createdAtNs <= last);
    if (!isRoot && !hasActivity)
      continue;
    const meta = childMeta.get(id);
    const parentId = isRoot ? undefined : source.parent ?? meta?.parent ?? capture.session;
    const childRole = isRoot ? undefined : source.role ?? meta?.role ?? "subagent";
    const windows = buildWindows(sh, bounds.end);
    const stepByIndex = new Map;
    for (const s of source.steps)
      stepByIndex.set(s.stepIndex, s);
    const windowByStep = mapStepsToWindows(source.steps, windows);
    const firstInCaptureHook = sh.find((h) => {
      const t = BigInt(h.at);
      return h.modelName && t >= first && t <= last;
    });
    const firstInCaptureStep = source.steps.find((s) => {
      if (s.type !== "PLANNER_RESPONSE" || !s.model)
        return false;
      const w = windowByStep.get(s.stepIndex);
      if (w)
        return w.endNs >= first && w.startNs <= last;
      return s.createdAtNs !== undefined && s.createdAtNs >= first && s.createdAtNs <= last;
    });
    const initialModel = firstInCaptureStep?.model || firstInCaptureHook?.modelName || capture.model || "";
    const initialProvider = firstInCaptureStep?.provider || inferProvider(initialModel) || capture.provider || "";
    const hasHooks = sh.some((h) => h.event === "PreInvocation" || h.event === "PreToolUse");
    const session = {
      id,
      start: bounds.start,
      end: bounds.end,
      attrs: {
        harness: "antigravity",
        recorder_version: "agy-plugin-1",
        timing: hasHooks ? "hook+transcript" : "transcript",
        ...initialModel ? { model: initialModel } : {},
        ...initialProvider ? { provider: initialProvider } : {},
        ...capture.harnessVersion ? { harness_version: capture.harnessVersion } : {},
        ...isRoot && capture.sessionLabels?.length ? { session_labels: capture.sessionLabels } : {},
        ...parentId ? { parent_session: parentId, child_role: childRole } : {},
        ...capture.incomplete || source.unparseableLines > 0 ? { incomplete: true } : {},
        ...source.unparseableLines > 0 ? { unparseable_lines: source.unparseableLines } : {},
        unavailable_child_sessions: source.missingChildren.length
      }
    };
    sessions.push(session);
    const turnBuckets = [];
    if (isRoot) {
      const userSteps = source.steps.filter((s) => s.type === "USER_INPUT" && s.controlPrompt !== true);
      if (userSteps.length > 0) {
        for (let i = 0;i < userSteps.length; i++) {
          const u = userSteps[i];
          const endIdx = i + 1 < userSteps.length ? userSteps[i + 1].stepIndex : Number.POSITIVE_INFINITY;
          turnBuckets.push({
            id: `turn:${u.stepIndex}`,
            startStepIndex: u.stepIndex,
            endStepIndex: endIdx,
            userStep: u,
            sourceKind: "user",
            windows: [],
            steps: []
          });
        }
      } else if (windows.length > 0 || source.steps.length > 0) {
        turnBuckets.push({
          id: "turn:0",
          startStepIndex: 0,
          endStepIndex: Number.POSITIVE_INFINITY,
          sourceKind: "user",
          windows: [],
          steps: []
        });
      }
    } else if (windows.length > 0 || source.steps.length > 0) {
      const sys = source.steps.find((s) => s.type === "SYSTEM_MESSAGE");
      turnBuckets.push({
        id: "turn:0",
        startStepIndex: 0,
        endStepIndex: Number.POSITIVE_INFINITY,
        systemStep: sys,
        sourceKind: "agent",
        windows: [],
        steps: []
      });
    }
    const bucketByStepIndex = new Map;
    if (turnBuckets.length > 0) {
      let bi = 0;
      for (const w of windows) {
        while (bi + 1 < turnBuckets.length && w.initialNumSteps >= turnBuckets[bi + 1].startStepIndex)
          bi++;
        const bucket = turnBuckets[bi];
        if (w.initialNumSteps >= bucket.startStepIndex && w.initialNumSteps < bucket.endStepIndex) {
          bucket.windows.push(w);
        }
      }
      bi = 0;
      for (const s of source.steps) {
        while (bi + 1 < turnBuckets.length && s.stepIndex >= turnBuckets[bi + 1].startStepIndex)
          bi++;
        const bucket = turnBuckets[bi];
        if (s.stepIndex >= bucket.startStepIndex && s.stepIndex < bucket.endStepIndex) {
          bucket.steps.push(s);
          bucketByStepIndex.set(s.stepIndex, bucket);
        }
      }
    }
    const contextTracker = new ContextTracker;
    let contextItems = [];
    const responses = [];
    const responseByStepIndex = new Map;
    const responseByWindow = new Map;
    const emittedToolSteps = new Set;
    const emittedToolCallIds = new Set;
    const turnSlices = new Map;
    const stopEvents = sh.filter((h) => h.event === "Stop");
    let stopPtr = 0;
    for (let bi = 0;bi < turnBuckets.length; bi++) {
      const bucket = turnBuckets[bi];
      const firstWin = bucket.windows[0];
      const lastWin = bucket.windows.at(-1);
      const firstStepTs = bucket.steps.find((s) => s.createdAtNs !== undefined)?.createdAtNs;
      const lastStep = findLast(bucket.steps, (s) => s.completedAtNs !== undefined || s.createdAtNs !== undefined);
      const lastStepTs = lastStep?.completedAtNs ?? lastStep?.createdAtNs;
      let turnStart = firstWin?.startNs ?? bucket.userStep?.createdAtNs ?? bucket.systemStep?.createdAtNs ?? firstStepTs ?? bounds.start;
      const nextBucket = bi + 1 < turnBuckets.length ? turnBuckets[bi + 1] : undefined;
      const nextWin = nextBucket?.windows[0];
      const nextTurnBoundary = nextWin?.startNs ?? nextBucket?.userStep?.createdAtNs ?? bounds.end + 1n;
      while (stopPtr < stopEvents.length && BigInt(stopEvents[stopPtr].at) < turnStart)
        stopPtr++;
      let lastStop;
      while (stopPtr < stopEvents.length && BigInt(stopEvents[stopPtr].at) < nextTurnBoundary) {
        lastStop = stopEvents[stopPtr];
        stopPtr++;
      }
      const turnEnd = lastStop ? BigInt(lastStop.at) : lastWin ? lastWin.endNs : lastStepTs !== undefined ? maxNs(turnStart, lastStepTs) : bounds.end;
      if (turnStart > turnEnd)
        turnStart = turnEnd;
      if (turnEnd < first || turnStart > last)
        continue;
      const promptInCapture = turnStart >= first;
      const incomplete = lastStop ? false : lastWin ? lastWin.incomplete : false;
      const promptText = promptInCapture ? bucket.userStep?.prompt ?? bucket.systemStep?.messageText : undefined;
      const promptLen = bucket.userStep?.promptLength ?? bucket.systemStep?.messageText?.length;
      const attrs = {
        kind: "prompt",
        turn_id: bucket.id,
        ...promptAnnotations(promptText, captureContents),
        ...promptText === undefined && promptLen !== undefined ? { length: promptLen } : {},
        ...incomplete ? { incomplete: true } : {},
        ...lastStop?.terminationReason && lastStop.terminationReason !== "NO_TOOL_CALL" ? { outcome: lastStop.terminationReason } : {}
      };
      const promptSlice = add(id, bucket.id, "Turns", "prompt", turnStart, turnEnd, attrs);
      if (promptSlice) {
        turnSlices.set(bucket, promptSlice);
        const inputSlice = add(id, `${bucket.id}:input`, "Inputs", "prompt-input", maxNs(first, turnStart), undefined, {
          source: bucket.sourceKind
        });
        edge(inputSlice, promptSlice);
        if (inputSlice && !inputs.has(id))
          inputs.set(id, inputSlice);
      }
    }
    const turnForStep = (stepIndex) => {
      const bucket = bucketByStepIndex.get(stepIndex);
      return bucket ? turnSlices.get(bucket) : undefined;
    };
    for (const step of source.steps) {
      if (step.type === "USER_INPUT" && step.controlPrompt !== true) {
        const chars = step.contentChars || step.promptLength || 0;
        contextItems.push({
          id: `user:${step.stepIndex}`,
          category: "prompts",
          chars,
          tokens: estimateContextTokens(chars),
          source_kind: "prompt",
          label: "User prompt"
        });
      } else if (step.type === "SYSTEM_MESSAGE") {
        const chars = step.contentChars;
        if (chars > 0) {
          contextItems.push({
            id: `sys:${step.stepIndex}`,
            category: "messages",
            chars,
            tokens: estimateContextTokens(chars),
            source_kind: "message",
            label: "System message"
          });
        }
      } else if (step.type === "CHECKPOINT") {
        const w = windowByStep.get(step.stepIndex);
        const start = step.createdAtNs ?? w?.startNs;
        if (start !== undefined && start >= first && start <= last) {
          const end = step.completedAtNs ?? start + 1000000n;
          add(id, `compact:${step.stepIndex}`, "Compaction", "compaction", start, maxNs(start, end), {
            kind: "compaction",
            trigger: step.trigger ?? "auto",
            skipped: step.skipped === true,
            success: step.success !== false,
            ...step.beforeTokens !== undefined ? { tokens_before: step.beforeTokens } : {},
            ...step.afterTokens !== undefined ? { tokens_after: step.afterTokens } : {}
          });
        }
        if (step.success !== false && step.skipped !== true) {
          contextItems = [];
          contextTracker.reset();
        }
      } else if (step.type === "ERROR_MESSAGE") {
        const w = windowByStep.get(step.stepIndex);
        const at = step.createdAtNs ?? w?.startNs;
        if (at !== undefined && at >= first && at <= last) {
          add(id, `error:${step.stepIndex}`, "Requests", "request-error", at, undefined, {
            kind: "provider-request",
            is_error: true,
            ...step.errorCode !== undefined ? { status_code: step.errorCode } : {},
            ...captureContents && step.error ? { error: step.error } : {}
          });
        }
      } else if (step.type === "PLANNER_RESPONSE") {
        const w = windowByStep.get(step.stepIndex);
        let emitResponse = false;
        let respStart = first;
        let respEnd = first;
        let timing = "transcript";
        let incomplete = false;
        if (w) {
          const firstToolPre = w.toolPre.length ? BigInt(w.toolPre[0].at) : undefined;
          respStart = w.startNs;
          respEnd = firstToolPre !== undefined ? maxNs(respStart, firstToolPre) : w.endNs;
          timing = "hook";
          incomplete = w.incomplete && firstToolPre === undefined;
          emitResponse = respEnd >= first && respStart <= last;
        } else if (step.createdAtNs !== undefined && step.createdAtNs >= first && step.createdAtNs <= last) {
          respStart = step.createdAtNs;
          const nextGeneric = step.toolCalls?.length ? stepByIndex.get(step.stepIndex + 1) : undefined;
          const toolStartTs = nextGeneric?.type === "GENERIC" ? nextGeneric.createdAtNs : undefined;
          respEnd = toolStartTs !== undefined && toolStartTs >= respStart && toolStartTs <= last ? toolStartTs : respStart;
          timing = "transcript";
          emitResponse = true;
        }
        if (emitResponse) {
          const model = step.model || w?.modelName || initialModel;
          const provider = step.provider || inferProvider(model) || initialProvider;
          const stopReason = step.toolCalls && step.toolCalls.length > 0 ? "tool_use" : "end_turn";
          const attrs = {
            kind: "assistant-message",
            timing,
            ...model ? { model } : {},
            ...provider ? { provider } : {},
            stop_reason: stopReason,
            ...step.responseId ? { response_id: step.responseId } : {},
            ...step.requestId ? { request_id: step.requestId } : {},
            ...step.traceId ? { trace_id: step.traceId } : {},
            ...incomplete ? { incomplete: true } : {},
            ...responseTextAnnotations(step.replyText, captureContents)
          };
          if (respStart >= first && respEnd <= last) {
            if (step.inputTokens !== undefined)
              attrs.input_tokens = step.inputTokens;
            if (step.outputTokens !== undefined)
              attrs.output_tokens = step.outputTokens;
            if (step.cacheReadTokens !== undefined)
              attrs.cache_read_tokens = step.cacheReadTokens;
            if (step.cacheWriteTokens !== undefined)
              attrs.cache_write_tokens = step.cacheWriteTokens;
            if (step.reasoningTokens !== undefined)
              attrs.reasoning_tokens = step.reasoningTokens;
            if (step.totalTokens !== undefined)
              attrs.total_tokens = step.totalTokens;
            if (step.inputTokens !== undefined) {
              const promptTokens = step.inputTokens + (step.cacheReadTokens ?? 0) + (step.cacheWriteTokens ?? 0);
              attrs.prompt_tokens = promptTokens;
              attrs.context_tokens = promptTokens;
              attrs.context_source = "reported-input";
            }
            if (step.costUsd !== undefined)
              attrs.cost_usd = step.costUsd;
            if (step.costInputUsd !== undefined)
              attrs.cost_input_usd = step.costInputUsd;
            if (step.costOutputUsd !== undefined)
              attrs.cost_output_usd = step.costOutputUsd;
            if (step.costCacheReadUsd !== undefined)
              attrs.cost_cache_read_usd = step.costCacheReadUsd;
            if (step.costCacheWriteUsd !== undefined)
              attrs.cost_cache_write_usd = step.costCacheWriteUsd;
          }
          const responseSlice = add(id, `resp:${step.stepIndex}`, "Responses", "response", respStart, respEnd, attrs);
          if (responseSlice) {
            responses.push(responseSlice);
            responseByStepIndex.set(step.stepIndex, responseSlice);
            if (w && !responseByWindow.has(w))
              responseByWindow.set(w, responseSlice);
            edge(turnForStep(step.stepIndex), responseSlice);
            add(id, `step:${step.stepIndex}`, "Steps", "step", respStart, respEnd, { kind: "turn" });
            const reportedTokens = integer(attrs.context_tokens);
            if (contextItems.length > 0 || reportedTokens !== undefined) {
              const snapshot = contextTracker.snapshot([...contextItems], {
                stage: "transcript-observed",
                basis: "chars/4",
                coverage: "partial",
                model,
                ...reportedTokens !== undefined ? { reported_tokens: reportedTokens } : {}
              });
              attachContext(responseSlice, snapshot, counters, responseSlice.start);
            }
          }
        }
        if (step.contentChars > 0) {
          contextItems.push({
            id: `assistant:${step.stepIndex}`,
            category: "assistant",
            chars: step.contentChars,
            tokens: estimateContextTokens(step.contentChars),
            source_kind: "response",
            label: "Assistant history"
          });
        }
        if (step.toolCalls) {
          for (let ti = 0;ti < step.toolCalls.length; ti++) {
            const tc = step.toolCalls[ti];
            if (tc.argsChars > 0) {
              contextItems.push({
                id: `call:${step.stepIndex}:${ti}`,
                category: "assistant",
                chars: tc.argsChars,
                tokens: estimateContextTokens(tc.argsChars),
                source_kind: "tool",
                ...tc.id ? { source_id: tc.id } : {},
                label: "Tool arguments"
              });
            }
          }
        }
      } else if (step.type === "GENERIC") {
        if (step.contentChars > 0) {
          contextItems.push({
            id: `result:${step.stepIndex}`,
            category: "results",
            chars: step.contentChars,
            tokens: estimateContextTokens(step.contentChars),
            source_kind: "tool",
            label: "Tool result"
          });
        }
      }
    }
    const preHooks = sh.filter((h) => h.event === "PreToolUse");
    const postByCallId = new Map;
    const postByStepIdx = new Map;
    for (const h of sh) {
      if (h.event !== "PostToolUse")
        continue;
      if (h.toolCall?.id) {
        const q = postByCallId.get(h.toolCall.id) ?? [];
        q.push(h);
        postByCallId.set(h.toolCall.id, q);
      }
      if (h.stepIdx !== undefined) {
        const q = postByStepIdx.get(h.stepIdx) ?? [];
        q.push(h);
        postByStepIdx.set(h.stepIdx, q);
      }
    }
    const usedPost = new Set;
    const popMatch = (queue, preAt) => {
      if (!queue)
        return;
      for (let i = 0;i < queue.length; i++) {
        const cand = queue[i];
        if (usedPost.has(cand))
          continue;
        if (BigInt(cand.at) >= preAt) {
          usedPost.add(cand);
          return cand;
        }
      }
      return;
    };
    for (let i = 0;i < preHooks.length; i++) {
      const pre = preHooks[i];
      const toolName = pre.toolCall?.name || "tool";
      const args = captureContents ? pre.toolCall?.args : undefined;
      if (controlTool(toolName, pre.toolCall?.args)) {
        if (pre.stepIdx !== undefined)
          emittedToolSteps.add(pre.stepIdx);
        if (pre.toolCall?.id)
          emittedToolCallIds.add(pre.toolCall.id);
        continue;
      }
      const preAt = BigInt(pre.at);
      const post = (pre.toolCall?.id ? popMatch(postByCallId.get(pre.toolCall.id), preAt) : undefined) ?? (pre.stepIdx !== undefined ? popMatch(postByStepIdx.get(pre.stepIdx), preAt) : undefined);
      const genericStep = pre.stepIdx !== undefined ? stepByIndex.get(pre.stepIdx) : undefined;
      if (pre.stepIdx !== undefined)
        emittedToolSteps.add(pre.stepIdx);
      if (pre.toolCall?.id)
        emittedToolCallIds.add(pre.toolCall.id);
      const toolEnd = post ? BigInt(post.at) : bounds.end;
      const incomplete = !post;
      const exitCode = genericStep?.exitCode;
      const isError = Boolean(post?.hasError || post?.error && post.error.length > 0 || exitCode !== undefined && exitCode !== 0);
      const rawOutput = post?.resultOutput ?? genericStep?.output;
      const toolAttrs = {
        kind: "tool-execution",
        name: toolName,
        timing: "hook",
        ...pre.toolCall?.id ? { call_id: pre.toolCall.id } : {},
        ...pre.stepIdx !== undefined ? { step_index: pre.stepIdx } : {},
        ...captureContents ? toolArgumentAnnotations(args, true) : {},
        ...exitCode !== undefined ? { exit_code: exitCode } : {},
        ...incomplete ? { incomplete: true } : { is_error: isError },
        ...captureContents && post?.error ? { error: post.error.slice(0, 1024) } : {},
        ...toolOutputAnnotations(rawOutput, captureContents)
      };
      const toolSlice = add(id, `tool:${pre.toolCall?.id || pre.stepIdx || i}`, "Tools", toolName, preAt, toolEnd, toolAttrs);
      if (toolSlice) {
        const w = pre.stepIdx !== undefined ? windowByStep.get(pre.stepIdx) : undefined;
        const parentResp = (w ? responseByWindow.get(w) : undefined) ?? findLast(responses, (r) => (r.end ?? r.start) <= toolSlice.start);
        edge(parentResp, toolSlice);
        if (toolName === "invoke_subagent") {
          const subLink = post?.subagentLink ?? genericStep?.subagentLink ?? (post?.resultOutput ? extractSubagentLink(post.resultOutput) : undefined);
          if (subLink) {
            const childBounds = sessionBounds.get(subLink.conversationId);
            const a = object(pre.toolCall?.args);
            const role = string(a.Role).trim() || string(a.TypeName).trim() || "subagent";
            const delEnd = childBounds ? maxNs(toolEnd, childBounds.end) : toolEnd;
            const delSlice = add(id, `delegate:${subLink.conversationId}`, "Delegates", "delegate", preAt, delEnd, {
              kind: "child-operation",
              child_session: subLink.conversationId,
              role,
              ...!childBounds ? { incomplete: true } : {}
            });
            if (delSlice) {
              delegates.push({ slice: delSlice, child: subLink.conversationId });
              edge(pre.stepIdx !== undefined ? turnForStep(pre.stepIdx) : turnSlices.values().next().value, delSlice);
            }
          }
        }
      }
    }
    for (const step of source.steps) {
      if (step.type !== "PLANNER_RESPONSE" || !step.toolCalls?.length)
        continue;
      const respSlice = responseByStepIndex.get(step.stepIndex);
      if (!respSlice)
        continue;
      for (let ti = 0;ti < step.toolCalls.length; ti++) {
        const tc = step.toolCalls[ti];
        const targetStepIndex = step.stepIndex + 1 + ti;
        if (emittedToolSteps.has(targetStepIndex) || tc.id && emittedToolCallIds.has(tc.id))
          continue;
        if (controlTool(tc.name, tc.args))
          continue;
        const generic = stepByIndex.get(targetStepIndex);
        if (!generic || generic.type !== "GENERIC")
          continue;
        const tStart = generic.createdAtNs ?? respSlice.end ?? bounds.start;
        const tEnd = generic.completedAtNs ?? maxNs(tStart, generic.createdAtNs ?? tStart);
        if (tEnd < first || tStart > last)
          continue;
        emittedToolSteps.add(targetStepIndex);
        const isError = Boolean(generic.error && generic.error.length > 0 || generic.exitCode !== undefined && generic.exitCode !== 0);
        const toolSlice = add(id, `tool:step:${targetStepIndex}`, "Tools", tc.name, tStart, tEnd, {
          kind: "tool-execution",
          name: tc.name,
          timing: "transcript",
          step_index: targetStepIndex,
          ...tc.id ? { call_id: tc.id } : {},
          ...captureContents && tc.args !== undefined ? toolArgumentAnnotations(tc.args, true) : {},
          ...generic.exitCode !== undefined ? { exit_code: generic.exitCode } : {},
          is_error: isError,
          ...toolOutputAnnotations(generic.output, captureContents)
        });
        if (toolSlice) {
          edge(respSlice, toolSlice);
          if (tc.name === "invoke_subagent" && generic.subagentLink) {
            const childBounds = sessionBounds.get(generic.subagentLink.conversationId);
            const a = object(tc.args);
            const role = string(a.Role).trim() || string(a.TypeName).trim() || "subagent";
            const delEnd = childBounds ? maxNs(tEnd, childBounds.end) : tEnd;
            const delSlice = add(id, `delegate:${generic.subagentLink.conversationId}`, "Delegates", "delegate", tStart, delEnd, {
              kind: "child-operation",
              child_session: generic.subagentLink.conversationId,
              role,
              ...!childBounds ? { incomplete: true } : {}
            });
            if (delSlice) {
              delegates.push({ slice: delSlice, child: generic.subagentLink.conversationId });
              edge(turnForStep(step.stepIndex), delSlice);
            }
          }
        }
      }
    }
    responses.sort((a, b) => compareTime(a.end ?? a.start, b.end ?? b.start));
    for (const [name, key, cumulative] of [
      ["Input tokens", "input_tokens", true],
      ["Output tokens", "output_tokens", true],
      ["Context size", "context_tokens", false]
    ]) {
      let total = 0;
      const samples = responses.flatMap((s) => {
        const value = integer(s.attrs[key]);
        if (value === undefined)
          return [];
        total = cumulative ? total + value : value;
        return [{ at: s.end ?? s.start, value: total }];
      });
      if (samples.length > 0) {
        counters.push({
          session: id,
          name,
          unit: "tokens",
          ...!cumulative ? { axis: "llm.context.tokens" } : {},
          samples
        });
      }
    }
    let costTotal = 0;
    const costSamples = responses.flatMap((s) => {
      const c = nonNegativeNumber(s.attrs.cost_usd);
      if (c === undefined)
        return [];
      costTotal += c;
      return [{ at: s.end ?? s.start, value: costTotal }];
    });
    if (costSamples.length > 0) {
      counters.push({
        session: id,
        name: "Cost (USD)",
        unit: "USD",
        double: true,
        samples: costSamples
      });
    }
    if (responses.some((r) => r.attrs.context_tokens !== undefined)) {
      session.attrs.peak_context_tokens = Math.max(0, ...responses.map((r) => Number(r.attrs.context_tokens ?? 0)));
    }
    const configs = [];
    let prevConfigKey = "";
    for (const r of responses) {
      const model = string(r.attrs.model);
      const provider = string(r.attrs.provider);
      if (!model && !provider)
        continue;
      const cfgAttrs = {
        kind: "configuration",
        harness: "antigravity",
        ...model ? { model } : {},
        ...provider ? { provider } : {},
        ...isRoot && capture.sessionLabels?.length ? { session_labels: capture.sessionLabels } : {}
      };
      const key = JSON.stringify(cfgAttrs);
      if (key === prevConfigKey)
        continue;
      prevConfigKey = key;
      if (configs.length > 0)
        configs.at(-1).end = r.start;
      configs.push({ id: `${r.id}:configuration`, start: r.start, end: session.end, attrs: cfgAttrs });
    }
    if (configs.length === 1) {
      for (const k of ["model", "provider"]) {
        if (configs[0].attrs[k] !== undefined) {
          session.attrs[k] = configs[0].attrs[k];
        }
      }
    } else if (configs.length > 1) {
      for (const cfg of configs)
        add(id, cfg.id, "Session", "run-configuration", cfg.start, cfg.end, cfg.attrs);
    }
  }
  for (const { slice, child } of delegates)
    edge(slice, inputs.get(child));
  const trace = writeTrace({
    capture: capture.id,
    pid: capture.pid,
    machineId: capture.machineId,
    processName: "agy",
    processLabel: "Antigravity",
    category: "agentprof",
    mainThread: capture.pid > 0 ? { tid: capture.pid, name: "agy" } : undefined,
    sessions,
    slices,
    counters,
    clocks: capture.clocks.map((c) => ({
      realtimeNs: BigInt(c.realtimeNs),
      boottimeNs: BigInt(c.boottimeNs)
    }))
  });
  const messages = slices.filter((s) => s.attrs.kind === "assistant-message");
  return {
    trace,
    summary: {
      sessions: sessions.length,
      responses: messages.length,
      tools: slices.filter((s) => s.attrs.kind === "tool-execution").length,
      inputTokens: messages.reduce((n, s) => n + Number(s.attrs.input_tokens ?? 0), 0),
      promptTokens: messages.reduce((n, s) => n + Number(s.attrs.prompt_tokens ?? 0), 0),
      outputTokens: messages.reduce((n, s) => n + Number(s.attrs.output_tokens ?? 0), 0),
      unavailableChildren: allSources.reduce((n, s) => n + s.missingChildren.length, 0)
    }
  };
}

// packages/agy-tracing/record.ts
import { spawn as spawn2 } from "node:child_process";
import {
  appendFile,
  link as link2,
  lstat as lstat3,
  mkdir as mkdir2,
  open as open2,
  readFile as readFile3,
  realpath,
  rename,
  rm as rm3,
  stat as stat3,
  utimes,
  writeFile as writeFile2
} from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { dirname as dirname3, join as join3, resolve, sep } from "node:path";
import { randomUUID as randomUUID2 } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// packages/pi-tracing/extensions/pi-tracing/tracer.ts
import { constants as fsConstants2, readFileSync as readFileSync5 } from "node:fs";
import { randomBytes } from "node:crypto";
import { hostname, uptime } from "node:os";

// packages/agent-tracing/content.ts
function captureContentsEnabled(value, fallback = true) {
  if (value === false || typeof value === "string" && ["0", "false"].includes(value.toLowerCase()))
    return false;
  if (value === true || typeof value === "string" && ["1", "true"].includes(value.toLowerCase()))
    return true;
  return fallback;
}

// packages/agent-tracing/system-trace.ts
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync as readFileSync4,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { lstat as lstat2, mkdir, mkdtemp, readFile as readFile2, rm as rm2, stat as stat2, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// packages/agent-tracing/process-identity.ts
import { readFileSync as readFileSync3 } from "node:fs";
function linuxProcessStartMarker(stat) {
  const close = stat.lastIndexOf(")");
  const fields = close < 0 ? [] : stat.slice(close + 1).trim().split(/\s+/);
  const value = fields[19];
  return value && /^\d+$/.test(value) ? value : undefined;
}
function processStartMarker(pid, platform = process.platform, read = (path, encoding) => readFileSync3(path, encoding)) {
  if (platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0)
    return;
  try {
    return linuxProcessStartMarker(read(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return;
  }
}
function sameProcess(pid, marker, exists = pidExists, start = processStartMarker) {
  if (!exists(pid))
    return false;
  if (!marker)
    return true;
  const current = start(pid);
  return current === undefined || current === marker;
}
function pidExists(pid, signal = process.kill) {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    return false;
  try {
    signal(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// packages/agent-tracing/stamp-machine-id.ts
import { link, lstat, open, rm } from "node:fs/promises";
var PACKET_FIELD_NUMBER = 1;
var MACHINE_ID_FIELD_NUMBER = 98;
var WIRE_VARINT2 = 0;
var WIRE_FIXED642 = 1;
var WIRE_LENGTH_DELIMITED = 2;
var WIRE_FIXED32 = 5;
var READ_CHUNK_BYTES = 1024 * 1024;
var WRITE_FLUSH_BYTES = 1024 * 1024;
function readVarint(buf, offset, limit) {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < limit) {
    const byte = buf[pos++];
    value |= BigInt(byte & 127) << shift;
    if ((byte & 128) === 0)
      return { value, next: pos };
    shift += 7n;
    if (shift >= 70n)
      throw new Error("protobuf varint overflow");
  }
  return;
}
function packetHasMachineId(payload) {
  let offset = 0;
  const limit = payload.length;
  while (offset < limit) {
    const tag = readVarint(payload, offset, limit);
    if (tag === undefined)
      throw new Error("truncated TracePacket tag");
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (fieldNumber === MACHINE_ID_FIELD_NUMBER)
      return true;
    if (wire === WIRE_VARINT2) {
      const val = readVarint(payload, offset, limit);
      if (val === undefined)
        throw new Error("truncated TracePacket varint");
      offset = val.next;
    } else if (wire === WIRE_FIXED642) {
      offset += 8;
    } else if (wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(payload, offset, limit);
      if (len === undefined)
        throw new Error("truncated TracePacket length");
      offset = len.next + Number(len.value);
    } else if (wire === WIRE_FIXED32) {
      offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire} in TracePacket`);
    }
    if (offset > limit)
      throw new Error("TracePacket field exceeds payload length");
  }
  return false;
}
function encodeMachineIdField(machineId) {
  if (!Number.isInteger(machineId) || machineId <= 0 || machineId > 4294967295) {
    throw new Error(`invalid machine_id: ${machineId}`);
  }
  const tag = encodeVarint(MACHINE_ID_FIELD_NUMBER << 3 | WIRE_VARINT2);
  const val = encodeVarint(machineId);
  const out = new Uint8Array(tag.length + val.length);
  out.set(tag, 0);
  out.set(val, tag.length);
  return out;
}
function frameField1Header(length) {
  const lenBytes = encodeVarint(length);
  const header = new Uint8Array(1 + lenBytes.length);
  header[0] = PACKET_FIELD_NUMBER << 3 | WIRE_LENGTH_DELIMITED;
  header.set(lenBytes, 1);
  return header;
}
async function stampMachineIdFile(inputPath, outputPath, machineId) {
  try {
    await lstat(outputPath);
    throw new Error(`system trace already exists: ${outputPath}`);
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
  }
  const suffix = machineId === 0 ? undefined : encodeMachineIdField(machineId);
  const tempPath = `${outputPath}.part`;
  const reader = await open(inputPath, "r");
  const writer = await open(tempPath, "wx", 384);
  let packets = 0;
  let stamped = 0;
  let totalBytes = 0;
  let outChunks = [];
  let outBuffered = 0;
  const flush = async () => {
    if (outBuffered === 0)
      return;
    const merged = outChunks.length === 1 ? outChunks[0] : Buffer.concat(outChunks, outBuffered);
    await writer.writeFile(merged);
    totalBytes += merged.length;
    outChunks = [];
    outBuffered = 0;
  };
  const push = async (chunk) => {
    outChunks.push(chunk);
    outBuffered += chunk.length;
    if (outBuffered >= WRITE_FLUSH_BYTES)
      await flush();
  };
  try {
    let pending = new Uint8Array(0);
    const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let eof = false;
    while (true) {
      let offset = 0;
      while (offset < pending.length) {
        const start = offset;
        const tag = readVarint(pending, offset, pending.length);
        if (tag === undefined)
          break;
        const fieldNumber = Number(tag.value >> 3n);
        const wire = Number(tag.value & 7n);
        if (fieldNumber === PACKET_FIELD_NUMBER && wire === WIRE_LENGTH_DELIMITED) {
          const len = readVarint(pending, tag.next, pending.length);
          if (len === undefined)
            break;
          const payloadStart = len.next;
          const payloadEnd = payloadStart + Number(len.value);
          if (payloadEnd > pending.length)
            break;
          packets++;
          const payload = pending.subarray(payloadStart, payloadEnd);
          if (suffix === undefined || packetHasMachineId(payload)) {
            await push(Uint8Array.from(pending.subarray(start, payloadEnd)));
          } else {
            stamped++;
            await push(frameField1Header(payload.length + suffix.length));
            await push(Uint8Array.from(payload));
            await push(suffix);
          }
          offset = payloadEnd;
        } else if (wire === WIRE_VARINT2) {
          const val = readVarint(pending, tag.next, pending.length);
          if (val === undefined)
            break;
          await push(Uint8Array.from(pending.subarray(start, val.next)));
          offset = val.next;
        } else if (wire === WIRE_FIXED642) {
          if (tag.next + 8 > pending.length)
            break;
          await push(Uint8Array.from(pending.subarray(start, tag.next + 8)));
          offset = tag.next + 8;
        } else if (wire === WIRE_LENGTH_DELIMITED) {
          const len = readVarint(pending, tag.next, pending.length);
          if (len === undefined)
            break;
          const end = len.next + Number(len.value);
          if (end > pending.length)
            break;
          await push(Uint8Array.from(pending.subarray(start, end)));
          offset = end;
        } else if (wire === WIRE_FIXED32) {
          if (tag.next + 4 > pending.length)
            break;
          await push(Uint8Array.from(pending.subarray(start, tag.next + 4)));
          offset = tag.next + 4;
        } else {
          throw new Error(`unsupported outer protobuf wire type ${wire}`);
        }
      }
      if (offset > 0)
        pending = pending.subarray(offset);
      if (eof) {
        if (pending.length > 0)
          throw new Error("truncated trailing Trace bytes");
        break;
      }
      const { bytesRead } = await reader.read(readBuf, 0, READ_CHUNK_BYTES, null);
      if (bytesRead === 0) {
        eof = true;
      } else {
        const next = new Uint8Array(pending.length + bytesRead);
        next.set(pending, 0);
        next.set(readBuf.subarray(0, bytesRead), pending.length);
        pending = next;
      }
    }
    await flush();
    await writer.sync();
    await writer.close();
    await reader.close();
    await link(tempPath, outputPath);
    await rm(tempPath, { force: true });
    return { packets, stamped, bytes: totalBytes };
  } catch (error) {
    await writer.close().catch(() => {});
    await reader.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

// packages/agent-tracing/system-trace.ts
var TRUE_VALUES = new Set(["1", "true", "on", "yes"]);
var FALSE_VALUES = new Set(["0", "false", "off", "no"]);
var TRACEFS_CANDIDATES = ["/sys/kernel/tracing", "/sys/kernel/debug/tracing"];
var DEFAULT_DETACHED_DURATION_MS = 60 * 60 * 1000;
function systemTraceEnabled(env = process.env) {
  const raw = env.AGENTPROF_SYSTEM_TRACE?.trim().toLowerCase();
  if (!raw)
    return true;
  return !FALSE_VALUES.has(raw);
}
function systemTracePerfEnabled(env = process.env) {
  const raw = env.AGENTPROF_SYSTEM_TRACE_PERF?.trim().toLowerCase();
  if (!raw)
    return false;
  return TRUE_VALUES.has(raw);
}
function companionSystemTracePath(agentTracePath) {
  if (agentTracePath.endsWith(".system.pftrace"))
    return agentTracePath;
  if (agentTracePath.endsWith(".pftrace")) {
    return `${agentTracePath.slice(0, -".pftrace".length)}.system.pftrace`;
  }
  return `${agentTracePath}.system.pftrace`;
}
function isExecutable(filePath) {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function isWritable(filePath) {
  try {
    accessSync(filePath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}
function findOnPath(name, pathEnv) {
  if (!pathEnv)
    return null;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir)
      continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate))
      return candidate;
  }
  return null;
}
function discoverSystemTraceCollector(env = process.env) {
  for (const key of ["AGENTPROF_TRACEBOX", "PERFETTO_TRACEBOX"]) {
    const configured = env[key]?.trim();
    if (configured && isExecutable(configured)) {
      return { path: configured, kind: "tracebox" };
    }
  }
  const onPath = findOnPath("tracebox", env.PATH);
  if (onPath)
    return { path: onPath, kind: "tracebox" };
  const perfetto = findOnPath("perfetto", env.PATH);
  const consumerSock = env.PERFETTO_CONSUMER_SOCK_NAME?.trim() || "/tmp/perfetto-consumer";
  if (perfetto && existsSync(consumerSock)) {
    return { path: perfetto, kind: "perfetto" };
  }
  return null;
}
function probeSystemTraceCapabilities(deps = {}) {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  if (platform !== "linux") {
    return {
      supported: false,
      platform,
      collector: null,
      collectorKind: null,
      tracefsPath: null,
      ftraceWritable: false,
      perfEventParanoid: null,
      perfAvailable: false,
      reason: `companion system tracing via tracebox is currently supported on Linux only (host: ${platform})`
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
      reason: "tracebox binary not found (install tracebox, build via `python3 tools/perfetto build-tracebox`, or set AGENTPROF_TRACEBOX)"
    };
  }
  const checkWritable = deps.checkWritable ?? isWritable;
  let tracefsPath = null;
  let ftraceWritable = false;
  for (const base of TRACEFS_CANDIDATES) {
    if (checkWritable(join(base, "tracing_on"))) {
      tracefsPath = base;
      ftraceWritable = true;
      break;
    }
  }
  const readText = deps.readText ?? ((p) => readFileSync4(p, "utf8"));
  let perfEventParanoid = null;
  try {
    const raw = readText("/proc/sys/kernel/perf_event_paranoid").trim();
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed))
      perfEventParanoid = parsed;
  } catch {}
  const uid = (deps.getuid ?? process.getuid)?.();
  const perfAvailable = uid === 0 || perfEventParanoid !== null && perfEventParanoid <= 0;
  return {
    supported: true,
    platform,
    collector: found.path,
    collectorKind: found.kind,
    tracefsPath,
    ftraceWritable,
    perfEventParanoid,
    perfAvailable
  };
}
function buildSystemTraceConfig(options = {}) {
  const bufferSizeKb = Math.max(4096, Math.round(options.bufferSizeKb ?? 32768));
  const maxFileBytes = Math.max(4 * 1024 * 1024, Math.round(options.maxFileBytes ?? 256 * 1024 * 1024));
  const durationMs = options.durationMs !== undefined && Number.isFinite(options.durationMs) && options.durationMs > 0 ? Math.max(1000, Math.round(options.durationMs)) : undefined;
  const fileWritePeriodMs = Math.max(200, Math.round(options.fileWritePeriodMs ?? 500));
  const processStatsPollMs = Math.max(100, Math.round(options.processStatsPollMs ?? 250));
  const sysStatsPollMs = Math.max(100, Math.round(options.sysStatsPollMs ?? 250));
  const scanAll = options.scanAllProcessesOnStart ?? true;
  const enableFtrace = options.enableFtrace ?? false;
  const enableIo = enableFtrace && (options.enableIo ?? false);
  const enablePerf = options.enablePerf ?? false;
  const perfFrequencyHz = Math.max(10, Math.min(1000, Math.round(options.perfFrequencyHz ?? 99)));
  const lines = [
    "buffers: {",
    `  size_kb: ${bufferSizeKb}`,
    "  fill_policy: RING_BUFFER",
    "}",
    ...durationMs !== undefined ? [`duration_ms: ${durationMs}`] : [],
    "write_into_file: true",
    `file_write_period_ms: ${fileWritePeriodMs}`,
    `flush_period_ms: ${Math.max(500, fileWritePeriodMs * 2)}`,
    `max_file_size_bytes: ${maxFileBytes}`,
    "builtin_data_sources: {",
    "  primary_trace_clock: BUILTIN_CLOCK_BOOTTIME",
    "  snapshot_interval_ms: 5000",
    "}",
    "data_sources: {",
    "  config: {",
    '    name: "linux.process_stats"',
    "    process_stats_config: {",
    `      scan_all_processes_on_start: ${scanAll ? "true" : "false"}`,
    "      record_thread_names: false",
    `      proc_stats_poll_ms: ${processStatsPollMs}`,
    "    }",
    "  }",
    "}",
    "data_sources: {",
    "  config: {",
    '    name: "linux.sys_stats"',
    "    sys_stats_config: {",
    `      stat_period_ms: ${sysStatsPollMs}`,
    "      stat_counters: STAT_CPU_TIMES",
    "      stat_counters: STAT_FORK_COUNT",
    "      meminfo_period_ms: 500",
    "      vmstat_period_ms: 500",
    "      cpufreq_period_ms: 500",
    "    }",
    "  }",
    "}"
  ];
  if (enableFtrace) {
    const ftraceEvents = [
      "sched/sched_switch",
      "sched/sched_waking",
      "sched/sched_wakeup_new",
      "sched/sched_blocked_reason",
      "sched/sched_process_fork",
      "sched/sched_process_exec",
      "sched/sched_process_exit",
      "task/task_newtask",
      "task/task_rename"
    ];
    if (enableIo) {
      ftraceEvents.push("block/block_rq_issue", "block/block_rq_complete", "filemap/mm_filemap_add_to_page_cache");
    }
    lines.push("data_sources: {", "  config: {", '    name: "linux.ftrace"', "    ftrace_config: {", ...ftraceEvents.map((ev) => `      ftrace_events: "${ev}"`), "      compact_sched: {", "        enabled: true", "      }", "      buffer_size_kb: 2048", "      drain_period_ms: 250", "    }", "  }", "}");
  }
  if (enablePerf) {
    lines.push("data_sources: {", "  config: {", '    name: "linux.perf"', "    perf_event_config: {", "      timebase: {", `        frequency: ${perfFrequencyHz}`, "        timestamp_clock: PERF_CLOCK_BOOTTIME", "      }", "      callstack_sampling: {", ...options.targetPid && Number.isInteger(options.targetPid) && options.targetPid > 0 ? ["        scope: {", `          target_pid: ${options.targetPid}`, "        }"] : [], "      }", "    }", "  }", "}");
  }
  return `${lines.join(`
`)}
`;
}
function resolveTiers(capabilities, options = {}) {
  if (!capabilities.supported) {
    return { processStats: false, sysStats: false, ftraceSched: false, ftraceIo: false, perfCallstacks: false };
  }
  const ftraceSched = capabilities.ftraceWritable;
  return {
    processStats: true,
    sysStats: true,
    ftraceSched,
    ftraceIo: ftraceSched && options.enableIo === true,
    perfCallstacks: capabilities.perfAvailable && options.enablePerf === true
  };
}
var DETACHED_STATE_FILE = "system-trace.json";
function isZombieProcess(pid) {
  if (process.platform !== "linux")
    return false;
  try {
    const statText = readFileSync4(`/proc/${pid}/stat`, "utf8");
    const close = statText.lastIndexOf(")");
    if (close < 0)
      return false;
    const state = statText.slice(close + 1).trimStart()[0];
    return state === "Z" || state === "X";
  } catch {
    return false;
  }
}
function isDetachedProcessRunning(pid, startMarker) {
  return sameProcess(pid, startMarker) && !isZombieProcess(pid);
}
function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}
function startDetachedSystemTraceSync(stateDir, options = {}) {
  const env = options.env ?? process.env;
  if (!systemTraceEnabled(env)) {
    return {
      started: false,
      tiers: { processStats: false, sysStats: false, ftraceSched: false, ftraceIo: false, perfCallstacks: false }
    };
  }
  const capabilities = probeSystemTraceCapabilities({ env, cwd: options.cwd });
  const tiers = resolveTiers(capabilities, {
    enableIo: options.enableIo,
    enablePerf: options.enablePerf ?? systemTracePerfEnabled(env)
  });
  if (!capabilities.supported || !capabilities.collector) {
    return { started: false, tiers, warning: capabilities.reason };
  }
  let workDir;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 448 });
    const stateFile = join(stateDir, DETACHED_STATE_FILE);
    if (existsSync(stateFile)) {
      let prior;
      try {
        prior = JSON.parse(readFileSync4(stateFile, "utf8"));
      } catch {}
      try {
        unlinkSync(stateFile);
      } catch {}
      if (prior) {
        if (isDetachedProcessRunning(prior.pid, prior.startMarker)) {
          try {
            process.kill(prior.pid, "SIGTERM");
          } catch {}
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline && isDetachedProcessRunning(prior.pid, prior.startMarker)) {
            sleepSync(25);
          }
          if (isDetachedProcessRunning(prior.pid, prior.startMarker)) {
            try {
              process.kill(prior.pid, "SIGKILL");
            } catch {}
            const killDeadline = Date.now() + 500;
            while (Date.now() < killDeadline && isDetachedProcessRunning(prior.pid, prior.startMarker)) {
              sleepSync(20);
            }
          }
        }
        if (prior.workDir) {
          try {
            rmSync(prior.workDir, { recursive: true, force: true });
          } catch {}
        }
      }
    }
    workDir = mkdtempSync(join(tmpdir(), "agentprof-systrace-"));
    const configPath = join(workDir, "config.pbtxt");
    const rawPath = join(workDir, "raw.pftrace");
    writeFileSync(configPath, buildSystemTraceConfig({
      bufferSizeKb: options.bufferSizeKb,
      maxFileBytes: options.maxFileBytes,
      durationMs: options.durationMs ?? DEFAULT_DETACHED_DURATION_MS,
      scanAllProcessesOnStart: options.scanAllProcessesOnStart,
      enableFtrace: tiers.ftraceSched,
      enableIo: tiers.ftraceIo,
      enablePerf: tiers.perfCallstacks,
      targetPid: options.targetPid
    }), { mode: 384 });
    const childEnv = { ...env };
    if (capabilities.collectorKind === "tracebox") {
      childEnv.PERFETTO_CONSUMER_SOCK_NAME = join(workDir, "c.sock");
      childEnv.PERFETTO_PRODUCER_SOCK_NAME = join(workDir, "p.sock");
    }
    const child = spawn(capabilities.collector, ["--txt", "-c", configPath, "-o", rawPath], { env: childEnv, detached: true, stdio: "ignore", windowsHide: true });
    if (child.pid === undefined) {
      rmSync(workDir, { recursive: true, force: true });
      return { started: false, tiers, warning: "failed to spawn detached tracebox collector" };
    }
    child.unref();
    const state = {
      pid: child.pid,
      startMarker: processStartMarker(child.pid),
      workDir,
      rawPath,
      machineId: options.machineId ?? currentMachineIdentity().id,
      tiers
    };
    writeFileSync(join(stateDir, DETACHED_STATE_FILE), JSON.stringify(state), { mode: 384 });
    return {
      started: true,
      pid: child.pid,
      tiers,
      warning: !tiers.ftraceSched ? "tracefs is not writable; collecting process_stats and sys_stats without kernel CPU scheduling" : undefined
    };
  } catch (error) {
    if (workDir) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {}
    }
    return { started: false, tiers, warning: String(error) };
  }
}
async function stopDetachedSystemTrace(stateDir, outputPath, timeoutMs = 5000) {
  const stateFile = join(stateDir, DETACHED_STATE_FILE);
  let state;
  try {
    state = JSON.parse(await readFile2(stateFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT")
      return;
    await rm2(stateFile, { force: true }).catch(() => {});
    return;
  }
  await rm2(stateFile, { force: true }).catch(() => {});
  try {
    if (isDetachedProcessRunning(state.pid, state.startMarker)) {
      try {
        process.kill(state.pid, "SIGTERM");
      } catch {}
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
        await new Promise((r) => setTimeout(r, 25));
      }
      if (isDetachedProcessRunning(state.pid, state.startMarker)) {
        try {
          process.kill(state.pid, "SIGKILL");
        } catch {}
        const killDeadline = Date.now() + 500;
        while (Date.now() < killDeadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
          await new Promise((r) => setTimeout(r, 20));
        }
      }
    }
    const rawStat = await stat2(state.rawPath).catch(() => null);
    if (!rawStat || rawStat.size === 0) {
      return { saved: false, tiers: state.tiers, warning: "companion system trace produced no output" };
    }
    await mkdir(dirname(outputPath), { recursive: true });
    const stamped = await stampMachineIdFile(state.rawPath, outputPath, state.machineId);
    return {
      saved: true,
      path: outputPath,
      bytes: stamped.bytes,
      packets: stamped.packets,
      stamped: stamped.stamped,
      tiers: state.tiers
    };
  } catch (error) {
    return { saved: false, tiers: state.tiers, warning: `failed to publish companion system trace: ${String(error)}` };
  } finally {
    await rm2(state.workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// packages/pi-tracing/extensions/pi-tracing/tracks.ts
var DEFAULT_COUNTERS = [
  ...Object.entries(CONTEXT_CATEGORIES).map(([key, name]) => ({
    key: `context.${key}`,
    trackName: name,
    unit: COUNTER_UNIT_UNSPECIFIED,
    unitName: "tokens",
    yAxisShareKey: "llm.context.tokens",
    category: "llm",
    group: "Context"
  })),
  { key: "llm.tokens.input", trackName: "Input tokens", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "tokens", category: "llm" },
  { key: "llm.tokens.output", trackName: "Output tokens", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "tokens", category: "llm" },
  { key: "llm.cost_usd", trackName: "Cost (USD)", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "USD", isDouble: true, category: "llm" },
  { key: "llm.context.estimated_tokens", trackName: "Context size", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "tokens", yAxisShareKey: "llm.context.tokens", category: "llm" },
  { key: "llm.context.window_tokens", trackName: "Context window", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "tokens", yAxisShareKey: "llm.context.tokens", category: "llm" },
  { key: "runtime.rss", trackName: "Resident memory", group: "Runtime", unit: COUNTER_UNIT_BYTES, unitName: "bytes" },
  { key: "runtime.heap", trackName: "JS heap", group: "Runtime", unit: COUNTER_UNIT_BYTES, unitName: "bytes" },
  { key: "runtime.cpu", trackName: "CPU time (interval)", description: "Process CPU time consumed since the previous sample, in microseconds; not utilization.", group: "Runtime", unit: COUNTER_UNIT_UNSPECIFIED, unitName: "us" },
  { key: "tracing.droppedEvents", trackName: "Dropped events", group: "Tracing", unit: COUNTER_UNIT_COUNT, unitName: "count" },
  { key: "tracing.queueDepth", trackName: "Queue depth", group: "Tracing", unit: COUNTER_UNIT_COUNT, unitName: "count" },
  { key: "tracing.laneOverflows", trackName: "Lane overflows", group: "Tracing", unit: COUNTER_UNIT_COUNT, unitName: "count" }
];

// packages/pi-tracing/extensions/pi-tracing/tracer.ts
var FLUSH_BATCH_BYTES = 64 * 1024;
var FINALIZE_RESERVE_BYTES = 64 * 1024;
var MAX_TIMESTAMP_NS = (1n << 64n) - 1n;
var OWNER_GRACE_MS = 5 * 60 * 1000;
var utf82 = new TextEncoder;
var runtimeIdentity = randomToken();
function nowSourceNs() {
  return process.hrtime.bigint();
}
function realtimeNowNs() {
  return BigInt(Date.now()) * 1000000n;
}
function boottimeNsForPlatform(platform, realtimeNs, uptimeSeconds, sourceNs) {
  if (platform !== "linux")
    return realtimeNs;
  if (!Number.isFinite(uptimeSeconds) || uptimeSeconds < 0) {
    throw new Error("system uptime clock unavailable");
  }
  const uptimeNs = BigInt(Math.round(uptimeSeconds * 1e9));
  if (sourceNs !== undefined) {
    const diff = uptimeNs >= sourceNs ? uptimeNs - sourceNs : sourceNs - uptimeNs;
    if (diff < 50000000n)
      return sourceNs;
  }
  return uptimeNs;
}
function linuxUptimeReading(readText = () => readFileSync5("/proc/uptime", "utf8"), fallback = uptime) {
  try {
    const seconds = Number(readText().trim().split(/\s+/)[0]);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { seconds, resolutionNs: 10000000n };
    }
  } catch {}
  return { seconds: fallback(), resolutionNs: 1000000000n };
}
function captureClockReadings() {
  const sourceBefore = nowSourceNs();
  const realtimeBefore = realtimeNowNs();
  const boot = process.platform === "linux" ? linuxUptimeReading() : { seconds: 0, resolutionNs: 0n };
  const realtimeAfter = realtimeNowNs();
  const sourceAfter = nowSourceNs();
  const sourceNs = sourceBefore + (sourceAfter - sourceBefore) / 2n;
  const realtimeNs = realtimeBefore + (realtimeAfter - realtimeBefore) / 2n;
  const boottimeNs = boottimeNsForPlatform(process.platform, realtimeNs, boot.seconds, sourceNs);
  const samplingUncertainty = (sourceAfter - sourceBefore) / 2n;
  const realtimeDelta = realtimeAfter >= realtimeBefore ? realtimeAfter - realtimeBefore : realtimeBefore - realtimeAfter;
  const realtimeUncertainty = realtimeDelta / 2n;
  const bootResolutionNs = process.platform === "linux" && boottimeNs === sourceNs ? 0n : boot.resolutionNs;
  const quantizationUncertainty = bootResolutionNs + 1000000n;
  const uncertaintyNs = quantizationUncertainty + samplingUncertainty + realtimeUncertainty;
  return {
    sourceNs,
    boottimeNs,
    realtimeNs,
    uncertaintyNs
  };
}
function randomToken() {
  return randomBytes(8).toString("hex");
}

// packages/agent-tracing/journal.ts
function parseObservationJournal(text) {
  const lines = text.split(`
`), tail = lines.pop();
  const rows = [];
  let corruptRecords = tail ? 1 : 0;
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row === null || typeof row !== "object" || Array.isArray(row))
        throw new Error("invalid observation");
      const value = row;
      if (typeof value.source !== "string" || !value.source || typeof value.timestamp !== "string" || !/^\d{1,20}$/.test(value.timestamp) || BigInt(value.timestamp) > (1n << 64n) - 1n || value.data === null || typeof value.data !== "object" || Array.isArray(value.data))
        throw new Error("invalid observation");
      rows.push(value);
    } catch {
      corruptRecords++;
    }
  }
  return { rows, corruptRecords };
}

// packages/agent-tracing/drive.ts
import { createHash, randomBytes as randomBytes2, randomUUID } from "node:crypto";
import { existsSync as existsSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync6, renameSync, rmSync as rmSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { basename, dirname as dirname2, join as join2 } from "node:path";
var DEFAULT_UI_ORIGIN = "https://ui.agentprof.dev";
var CLIENT_ID_RE = /^(\d{6,20})(-[a-z0-9]+)?\.apps\.googleusercontent\.com$/;
var API_KEY_RE = /^[\w-]{20,100}$/;
var DEFAULT_ENDPOINTS = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  uploadUrl: "https://www.googleapis.com/upload/drive/v3/files",
  filesUrl: "https://www.googleapis.com/drive/v3/files"
};
function driveProjectNumber(clientId) {
  if (!clientId)
    return;
  return CLIENT_ID_RE.exec(clientId.trim())?.[1];
}
function normalizeUiOrigin(origin) {
  const raw = (origin ?? DEFAULT_UI_ORIGIN).trim();
  if (!raw)
    return DEFAULT_UI_ORIGIN;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`UI origin must use http or https: ${raw}`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}
function driveConfigPath(env = process.env) {
  const explicit = env.AGENTPROF_DRIVE_CONFIG?.trim();
  if (explicit)
    return explicit;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg)
    return join2(xdg, "agentprof", "drive.json");
  const home = env.HOME?.trim() || homedir();
  return join2(home, ".config", "agentprof", "drive.json");
}
function readDriveConfig(env = process.env) {
  const file = driveConfigPath(env);
  if (!existsSync2(file))
    return { version: 1 };
  try {
    const parsed = JSON.parse(readFileSync6(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { version: 1 };
    const obj = parsed;
    const str = (key) => typeof obj[key] === "string" && obj[key].trim() ? obj[key].trim() : undefined;
    const bool = (key) => typeof obj[key] === "boolean" ? obj[key] : undefined;
    return {
      version: 1,
      webClientId: str("webClientId"),
      apiKey: str("apiKey"),
      uiOrigin: str("uiOrigin"),
      desktopClientId: str("desktopClientId"),
      desktopClientSecret: str("desktopClientSecret"),
      refreshToken: str("refreshToken"),
      autoUpload: bool("autoUpload"),
      folderId: str("folderId"),
      dismissed: bool("dismissed")
    };
  } catch {
    return { version: 1 };
  }
}
function writeDriveConfig(config, env = process.env) {
  const file = driveConfigPath(env);
  const dir = dirname2(file);
  mkdirSync2(dir, { recursive: true, mode: 448 });
  const clean = { version: 1 };
  for (const [key, value] of Object.entries(config)) {
    if (key !== "version" && value !== undefined)
      clean[key] = value;
  }
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync2(tmp, JSON.stringify(clean, null, 2) + `
`, { mode: 384, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync2(tmp, { force: true });
  }
  return file;
}
function dismissDriveSetup(env = process.env) {
  const current = readDriveConfig(env);
  return writeDriveConfig({ ...current, dismissed: true }, env);
}
function isDriveConfigured(config) {
  return Boolean(config.webClientId && CLIENT_ID_RE.test(config.webClientId) && config.apiKey && API_KEY_RE.test(config.apiKey) || config.refreshToken);
}
function canUploadToDrive(config) {
  return Boolean(config.desktopClientId && config.refreshToken);
}
function isAutoUploadEnabled(config, env = process.env) {
  const override = (env.AGENTPROF_AUTO_UPLOAD ?? "").trim().toLowerCase();
  if (override === "0" || override === "false" || override === "off")
    return false;
  if (!canUploadToDrive(config))
    return false;
  if (override === "1" || override === "true" || override === "on")
    return true;
  return config.autoUpload === true;
}
function driveSetupHint(env = process.env, dismissCommand = "/tracing drive dismiss") {
  const flag = (env.AGENTPROF_DRIVE_HINT ?? "").trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off")
    return;
  const config = readDriveConfig(env);
  if (config.dismissed || isDriveConfigured(config))
    return;
  return `Agent Profiler: Connect Google Drive for shareable UI deep links & optional auto-upload — ask your agent to "set up Google Drive for Agent Profiler" (or run ${dismissCommand} to hide).`;
}
function formatDriveLink(options) {
  const ids = options.stateId ? [options.traceId, options.stateId] : [options.traceId];
  const resourceKeys = {};
  if (options.traceResourceKey)
    resourceKeys[options.traceId] = options.traceResourceKey;
  if (options.stateId && options.stateResourceKey)
    resourceKeys[options.stateId] = options.stateResourceKey;
  const state = { ids };
  if (Object.keys(resourceKeys).length > 0)
    state.resourceKeys = resourceKeys;
  const base = normalizeUiOrigin(options.uiOrigin);
  const url = new URL(base.endsWith("/") ? base : `${base}/`);
  url.searchParams.set("state", JSON.stringify(state));
  if (options.webClientId && options.apiKey) {
    url.searchParams.set("drive_client", options.webClientId);
    url.searchParams.set("drive_key", options.apiKey);
  }
  return url.toString();
}
function formatDriveStatus(config, configFile) {
  const parts = [];
  if (isDriveConfigured(config)) {
    const project = driveProjectNumber(config.webClientId ?? config.desktopClientId);
    parts.push(`Google Drive configured${project ? ` (project ${project})` : ""}`);
  } else {
    parts.push("Google Drive not configured");
  }
  if (canUploadToDrive(config)) {
    parts.push(`auto-upload: ${config.autoUpload ? "on" : "off"}`);
  } else {
    parts.push("CLI upload: not signed in");
  }
  if (config.dismissed && !isDriveConfigured(config)) {
    parts.push("startup hint: dismissed");
  }
  return `${parts.join(" · ")} (${configFile})`;
}
function sendHttpRequest(urlString, options) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === "http:" ? httpRequest : httpsRequest;
    const payload = typeof options.body === "string" ? Buffer.from(options.body, "utf8") : options.body;
    const headers = {
      ...options.headers ?? {},
      ...payload !== undefined ? { "content-length": String(payload.length) } : {}
    };
    const req = transport({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method,
      headers,
      timeout: options.timeoutMs ?? 30000
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes <= 2 * 1024 * 1024)
          chunks.push(chunk);
      });
      res.once("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      res.once("error", reject);
    });
    req.once("timeout", () => req.destroy(new Error("Google Drive request timed out.")));
    req.once("error", reject);
    if (payload !== undefined)
      req.write(payload);
    req.end();
  });
}
function parseJsonError(body, fallback) {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.error_description === "string")
      return parsed.error_description;
    if (typeof parsed?.error?.message === "string")
      return parsed.error.message;
    if (typeof parsed?.error === "string")
      return parsed.error;
  } catch {}
  return fallback;
}
async function refreshAccessToken(config, endpoints, timeoutMs = 15000) {
  if (!config.desktopClientId || !config.refreshToken) {
    throw new Error("Google Drive CLI upload is not signed in. Run agentprof-drive login.");
  }
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.desktopClientId,
    refresh_token: config.refreshToken
  });
  if (config.desktopClientSecret)
    params.set("client_secret", config.desktopClientSecret);
  const res = await sendHttpRequest(endpoints?.tokenUrl ?? DEFAULT_ENDPOINTS.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
    timeoutMs
  });
  if (res.status < 200 || res.status >= 300) {
    const reason = parseJsonError(res.body, `HTTP ${res.status}`);
    if (res.body.includes("invalid_grant")) {
      throw new Error(`Google Drive sign-in expired (${reason}). Run agentprof-drive login again.`);
    }
    throw new Error(`Google Drive token refresh failed: ${reason}`);
  }
  const parsed = JSON.parse(res.body);
  if (!parsed.access_token)
    throw new Error("Google Drive token endpoint returned no access token.");
  return parsed.access_token;
}
async function uploadBytesToDrive(bytes, options) {
  const boundary = `agentprof_${randomBytes2(16).toString("hex")}`;
  const metadata = { name: options.name };
  if (options.folderId)
    metadata.parents = [options.folderId];
  const preamble = Buffer.from(`--${boundary}\r
Content-Type: application/json; charset=UTF-8\r
\r
${JSON.stringify(metadata)}\r
` + `--${boundary}\r
Content-Type: ${options.mimeType}\r
\r
`, "utf8");
  const epilogue = Buffer.from(`\r
--${boundary}--\r
`, "utf8");
  const body = Buffer.concat([preamble, bytes, epilogue]);
  const uploadBase = options.endpoints?.uploadUrl ?? DEFAULT_ENDPOINTS.uploadUrl;
  const uploadUrl = `${uploadBase}${uploadBase.includes("?") ? "&" : "?"}uploadType=multipart&fields=id,name,resourceKey`;
  const res = await sendHttpRequest(uploadUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.accessToken}`,
      "content-type": `multipart/related; boundary=${boundary}`
    },
    body,
    timeoutMs: options.timeoutMs ?? 60000
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Google Drive upload failed (${res.status}): ${parseJsonError(res.body, res.body.slice(0, 200))}`);
  }
  const parsed = JSON.parse(res.body);
  if (!parsed.id)
    throw new Error("Google Drive upload returned no file ID.");
  return {
    id: parsed.id,
    name: parsed.name ?? options.name,
    ...parsed.resourceKey ? { resourceKey: parsed.resourceKey } : {}
  };
}
function inferDriveMimeType(name) {
  if (/\.html?$/i.test(name))
    return "text/html";
  if (/\.json$/i.test(name))
    return "application/json";
  if (/\.(md|markdown)$/i.test(name))
    return "text/markdown";
  return "application/octet-stream";
}
async function uploadFileToDrive(filePath, options) {
  const bytes = readFileSync6(filePath);
  const name = options.name ?? basename(filePath);
  const mimeType = options.mimeType ?? inferDriveMimeType(name);
  return uploadBytesToDrive(bytes, {
    name,
    mimeType,
    folderId: options.folderId,
    accessToken: options.accessToken,
    endpoints: options.endpoints,
    timeoutMs: options.timeoutMs
  });
}
async function autoUploadTrace(tracePath, options) {
  const env = options?.env ?? process.env;
  const config = readDriveConfig(env);
  if (!isAutoUploadEnabled(config, env)) {
    return { skipped: true, uploaded: false };
  }
  if (!existsSync2(tracePath)) {
    return { uploaded: false, warning: `Google Drive upload skipped: file not found (${tracePath}).` };
  }
  try {
    const timeoutMs = options?.timeoutMs ?? 30000;
    const accessToken = await refreshAccessToken(config, options?.endpoints, Math.min(timeoutMs, 15000));
    const uploaded = await uploadFileToDrive(tracePath, {
      folderId: config.folderId,
      accessToken,
      endpoints: options?.endpoints,
      timeoutMs
    });
    const link = formatDriveLink({
      traceId: uploaded.id,
      traceResourceKey: uploaded.resourceKey,
      webClientId: config.webClientId,
      apiKey: config.apiKey,
      uiOrigin: config.uiOrigin
    });
    return {
      uploaded: true,
      fileId: uploaded.id,
      resourceKey: uploaded.resourceKey,
      link
    };
  } catch (error) {
    return {
      uploaded: false,
      warning: `Google Drive upload failed: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

// packages/agy-tracing/record.ts
var nowNs = () => (BigInt(Date.now()) * 1000000n).toString();
function clockSnapshot() {
  const c = captureClockReadings();
  return { realtimeNs: c.realtimeNs.toString(), boottimeNs: c.boottimeNs.toString() };
}
function usablePathEnv(value) {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.includes("${"))
    return;
  return trimmed;
}
function dataDirectory(explicit) {
  return usablePathEnv(explicit) ?? usablePathEnv(process.env.AGENTPROF_AGY_DATA_DIR) ?? usablePathEnv(process.env.PLUGIN_DATA) ?? join3(process.env.XDG_STATE_HOME ?? join3(homedir2(), ".local/state"), "agentprof-agy");
}
async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID2()}.tmp`;
  await mkdir2(dirname3(path), { recursive: true, mode: 448 });
  try {
    await writeFile2(temporary, JSON.stringify(value), { mode: 384, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm3(temporary, { force: true });
  }
}
async function readJson(path) {
  try {
    return JSON.parse(await readFile3(path, "utf8"));
  } catch (e) {
    if (e?.code === "ENOENT")
      return;
    throw e;
  }
}
async function resolveCaptureContents(data, cliNoContent = false, env = process.env) {
  if (cliNoContent)
    return false;
  const config = await readJson(join3(data, "config.json"));
  if (config?.capture_contents === false)
    return false;
  return captureContentsEnabled(env.AGENTPROF_CAPTURE_CONTENTS);
}
async function publishTraceFileAtomic(outputPath, bytes) {
  if (!outputPath.endsWith(".pftrace"))
    throw new Error("Output path must end in .pftrace");
  await mkdir2(dirname3(outputPath), { recursive: true, mode: 448 });
  try {
    await lstat3(outputPath);
    throw new Error(`Output already exists: ${outputPath}`);
  } catch (e) {
    if (e?.code !== "ENOENT")
      throw e;
  }
  const temporary = join3(dirname3(outputPath), `.agentprof-${randomUUID2()}.tmp`);
  try {
    await writeFile2(temporary, bytes, { flag: "wx", mode: 384 });
    await link2(temporary, outputPath);
  } finally {
    await rm3(temporary, { force: true });
  }
}
function statePath(data, id) {
  if (!validConversationId(id))
    throw new Error("Antigravity did not supply a valid conversation ID");
  return join3(data, "sessions", `${id}.json`);
}
function journalPath(data, id, captureId) {
  if (!validConversationId(id) || !validConversationId(captureId)) {
    throw new Error("Antigravity did not supply a valid conversation or capture ID");
  }
  return join3(data, "sessions", `${id}.${captureId}.journal.jsonl`);
}
function clockStampPath(data, id, captureId) {
  if (!validConversationId(id) || !validConversationId(captureId)) {
    throw new Error("Antigravity did not supply a valid conversation or capture ID");
  }
  return join3(data, "sessions", `${id}.${captureId}.clock`);
}
async function locked(data, id, fn) {
  const path = statePath(data, id);
  const lock = `${path}.lock`;
  const ownerFile = join3(lock, "owner.json");
  await mkdir2(dirname3(path), { recursive: true, mode: 448 });
  const token = randomUUID2();
  const owner = { pid: process.pid, startMarker: processStartMarker(process.pid), token };
  const deadline = Date.now() + 60000;
  while (true) {
    try {
      await mkdir2(lock, { mode: 448 });
      await writeFile2(ownerFile, JSON.stringify(owner), { mode: 384 });
      break;
    } catch (e) {
      if (e?.code !== "EEXIST")
        throw e;
      try {
        const existingOwner = await readJson(ownerFile);
        if (existingOwner) {
          if (!sameProcess(existingOwner.pid, existingOwner.startMarker)) {
            await rm3(lock, { recursive: true, force: true });
            continue;
          }
        } else {
          const info = await stat3(lock);
          if (Date.now() - info.mtimeMs > 1e4) {
            await rm3(lock, { recursive: true, force: true });
            continue;
          }
        }
      } catch (err) {
        if (err?.code === "ENOENT")
          continue;
      }
      if (Date.now() >= deadline)
        throw new Error("Recording is busy. Retry shortly.");
      await delay(25);
    }
  }
  try {
    return await fn(path);
  } finally {
    try {
      const current = await readJson(ownerFile);
      if (current?.token === token) {
        await rm3(lock, { recursive: true, force: true });
      }
    } catch {}
  }
}
function deriveBrainRoot(transcriptPath) {
  if (!transcriptPath)
    return;
  const resolved = resolve(transcriptPath);
  const match = /^(.+?[/\\]brain)[/\\][^/\\]+[/\\]\.system_generated[/\\]logs[/\\]transcript(?:_full)?\.jsonl$/i.exec(resolved);
  return match ? match[1] : undefined;
}
async function resolveSafeChildTranscript(brainRoot, childId) {
  if (!brainRoot || !validConversationId(childId))
    return;
  let realBrain;
  try {
    realBrain = await realpath(brainRoot);
  } catch {
    return;
  }
  const childRoot = join3(realBrain, childId);
  const expected = join3(childRoot, ".system_generated", "logs", "transcript_full.jsonl");
  try {
    const resolved = await realpath(expected);
    if (resolved !== expected || !resolved.startsWith(childRoot + sep))
      return;
    return resolved;
  } catch {
    return;
  }
}
async function loadJournal(data, id, captureId) {
  let raw = "";
  try {
    raw = await readFile3(journalPath(data, id, captureId), "utf8");
  } catch (e) {
    if (e?.code === "ENOENT")
      return { hooks: [], clocks: [], corrupt: 0 };
    throw e;
  }
  const parsed = parseObservationJournal(raw);
  const hooks = [];
  const clocks = [];
  let latestTimestampNs;
  const trackTime = (t) => {
    if (latestTimestampNs === undefined || t > latestTimestampNs)
      latestTimestampNs = t;
  };
  for (const row of parsed.rows) {
    if (row.data.captureId && row.data.captureId !== captureId)
      continue;
    trackTime(BigInt(row.timestamp));
    if (row.source === "agy-clock") {
      const rt = string(row.data.realtimeNs);
      const bt = string(row.data.boottimeNs);
      if (rt && bt) {
        clocks.push({ realtimeNs: rt, boottimeNs: bt });
        trackTime(BigInt(rt));
      }
    } else if (row.source === "agy-hook") {
      const ev = row.data;
      hooks.push(ev);
      if (ev.at && /^\d+$/.test(ev.at))
        trackTime(BigInt(ev.at));
    }
  }
  return { hooks, clocks, corrupt: parsed.corruptRecords, latestTimestampNs };
}
async function appendJournalRow(data, id, captureId, source, payload) {
  const file = journalPath(data, id, captureId);
  const line = JSON.stringify({ source, timestamp: nowNs(), data: { ...payload, captureId } }) + `
`;
  await appendFile(file, line, { mode: 384 });
}
async function maybeSampleClock(data, id, captureId, intervalMs = 60000) {
  const stampFile = clockStampPath(data, id, captureId);
  let lastMs = 0;
  try {
    lastMs = (await stat3(stampFile)).mtimeMs;
  } catch {
    return;
  }
  const nowMs = Date.now();
  if (nowMs - lastMs < intervalMs)
    return;
  try {
    const nowDate = new Date(nowMs);
    await utimes(stampFile, nowDate, nowDate);
  } catch {
    return;
  }
  await appendJournalRow(data, id, captureId, "agy-clock", clockSnapshot());
}
function classifyTranscriptError(err) {
  const code = err?.code;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("exceeds"))
    return "root transcript exceeds 256 MiB size limit";
  if (code === "ENOENT")
    return "root transcript file missing";
  if (code === "EACCES" || code === "EPERM")
    return "root transcript file unreadable (permission denied)";
  return "root transcript could not be read";
}
async function loadTranscriptTree(record, hooks, captureContents) {
  const result = [];
  const seen = new Set;
  const brainRoot = record.brainRoot ?? deriveBrainRoot(record.transcriptPath);
  let rootWarning;
  const visit = async (convId, parent) => {
    if (seen.has(convId))
      return;
    if (seen.size >= 128) {
      if (parent)
        parent.missingChildren.push(convId);
      return;
    }
    seen.add(convId);
    const filePath = parent ? await resolveSafeChildTranscript(brainRoot, convId) : record.transcriptPath;
    let session;
    if (filePath) {
      try {
        session = await readTranscriptFile(filePath, convId, captureContents);
      } catch (err) {
        if (!parent) {
          rootWarning = classifyTranscriptError(err);
          session = { id: convId, steps: [], unparseableLines: 0, missingChildren: [] };
        } else {
          parent.missingChildren.push(convId);
          return;
        }
      }
    } else {
      if (!parent) {
        session = { id: convId, steps: [], unparseableLines: 0, missingChildren: [] };
      } else {
        parent.missingChildren.push(convId);
        return;
      }
    }
    if (parent)
      session.parent = parent.id;
    result.push(session);
    const childIds = new Set;
    for (const step of session.steps) {
      if (step.subagentLink && validConversationId(step.subagentLink.conversationId)) {
        childIds.add(step.subagentLink.conversationId);
      }
    }
    for (const h of hooks) {
      if (h.conversationId === convId && h.toolCall?.name === "invoke_subagent" && h.subagentLink && validConversationId(h.subagentLink.conversationId)) {
        childIds.add(h.subagentLink.conversationId);
      }
    }
    if (!parent && record.children) {
      for (const childId of Object.keys(record.children)) {
        if (validConversationId(childId))
          childIds.add(childId);
      }
    }
    for (const childId of childIds) {
      await visit(childId, session);
    }
  };
  await visit(record.session);
  return { sessions: result, ...rootWarning ? { rootWarning } : {} };
}
function buildHookEvent(payload, at, captureContents) {
  const event = string(payload.hookEventName);
  const conversationId = string(payload.conversationId);
  const rootConversationId = string(payload.rootConversationId) || conversationId;
  const out = {
    at,
    event,
    conversationId,
    rootConversationId
  };
  const modelName = string(payload.modelName).trim();
  if (modelName)
    out.modelName = modelName;
  const invNum = integer(payload.invocationNum);
  if (invNum !== undefined)
    out.invocationNum = invNum;
  const initSteps = integer(payload.initialNumSteps);
  if (initSteps !== undefined)
    out.initialNumSteps = initSteps;
  const stepIdx = integer(payload.stepIdx);
  if (stepIdx !== undefined)
    out.stepIdx = stepIdx;
  let toolName = "";
  if (payload.toolCall && typeof payload.toolCall === "object") {
    const tc = object(payload.toolCall);
    toolName = string(tc.name) || "tool";
    const callId = string(tc.id).trim() || undefined;
    let argsChars = 0;
    try {
      argsChars = tc.args !== undefined ? JSON.stringify(tc.args).length : 0;
    } catch {
      argsChars = 0;
    }
    out.toolCall = {
      ...callId ? { id: callId } : {},
      name: toolName,
      argsChars,
      ...captureContents && tc.args !== undefined ? { args: tc.args } : {}
    };
  }
  if (event === "PostToolUse") {
    const error = string(payload.error);
    if (error) {
      out.hasError = true;
      if (captureContents)
        out.error = error.slice(0, 1024);
    }
    const result = string(payload.result);
    if (result) {
      out.resultChars = result.length;
      if (toolName === "invoke_subagent") {
        const subLink = extractSubagentLink(result);
        if (subLink)
          out.subagentLink = subLink;
      }
      const limit = toolOutputLimit();
      if (captureContents && limit > 0) {
        out.resultOutput = result.slice(0, limit + 1);
      }
    }
  }
  if (event === "Stop") {
    const reason = string(payload.terminationReason).trim();
    if (reason)
      out.terminationReason = reason;
    if (typeof payload.fullyIdle === "boolean")
      out.fullyIdle = payload.fullyIdle;
  }
  return out;
}
async function control(data, id, action, output) {
  return locked(data, id, async (path) => {
    const record = await readJson(path);
    if (!record) {
      throw new Error("No session hook received. Enable the Agent Profiler plugin and start an Antigravity session.");
    }
    if (action === "start" && !record.capture) {
      const config = await readJson(join3(data, "config.json"));
      const ts = new Date().toISOString();
      const baseDir = output ? record.cwd : (process.env.AGENTPROF_TRACING_DIR?.trim() || undefined) ?? config?.output_directory ?? join3(record.cwd, "agentprof-traces");
      const target = output ? resolve(record.cwd, output) : resolve(baseDir, `agy-${id.replace(/[^A-Za-z0-9_-]+/g, "_")}-${ts.slice(0, 10).replace(/-/g, "")}-${ts.slice(11, 19).replace(/:/g, "")}-${randomUUID2().slice(0, 6)}.pftrace`);
      if (!target.endsWith(".pftrace"))
        throw new Error("Output path must end in .pftrace");
      await mkdir2(dirname3(target), { recursive: true, mode: 448 });
      try {
        await lstat3(target);
        throw new Error(`Output already exists: ${target}`);
      } catch (e) {
        if (e?.code !== "ENOENT")
          throw e;
      }
      const startAt = nowNs();
      const initialClock = clockSnapshot();
      const labels = parseSessionLabels(process.env.AGENTPROF_TRACING_LABELS);
      const model = record.model || undefined;
      const provider = model ? inferProvider(model) || undefined : undefined;
      const captureId = randomUUID2();
      record.capture = {
        id: captureId,
        session: id,
        pid: record.pid,
        machineId: currentMachineIdentity().id,
        start: startAt,
        end: startAt,
        clocks: [initialClock],
        ...record.harnessVersion ? { harnessVersion: record.harnessVersion } : {},
        ...model ? { model } : {},
        ...provider ? { provider } : {},
        ...labels.length ? { sessionLabels: labels } : {},
        capture_contents: await resolveCaptureContents(data),
        processStartMarker: record.processStartMarker ?? processStartMarker(record.pid)
      };
      record.output = target;
      record.saved = undefined;
      record.summary = undefined;
      record.stopping = false;
      record.watcher = undefined;
      record.watcherStartMarker = undefined;
      await writeFile2(clockStampPath(data, id, captureId), "", { mode: 384 });
      await atomicJson(path, record);
      startDetachedSystemTraceSync(join3(data, "systrace", id), {
        machineId: record.capture.machineId,
        targetPid: record.pid,
        cwd: record.cwd
      });
    } else if (["stop", "recover", "finish"].includes(action) && record.capture) {
      const cap = record.capture;
      const ownerDead = !sameProcess(record.pid, cap.processStartMarker);
      if (action === "finish" && ownerDead && !record.stopping) {
        await delay(50);
      }
      const journal = await loadJournal(data, id, cap.id);
      if (!record.stopping) {
        if (action === "recover" || action === "finish" && ownerDead) {
          const startBig = BigInt(cap.start);
          const watermark = journal.latestTimestampNs !== undefined && journal.latestTimestampNs >= startBig ? journal.latestTimestampNs : startBig;
          cap.end = watermark.toString();
          if (action === "recover")
            cap.incomplete = true;
        } else {
          cap.end = nowNs();
          cap.clocks.push(clockSnapshot());
        }
        record.stopping = true;
        await atomicJson(path, record);
      } else if (action === "recover") {
        cap.incomplete = true;
      }
      if (!cap.published) {
        if (journal.corrupt > 0)
          cap.incomplete = true;
        for (const c of journal.clocks)
          cap.clocks.push(c);
        const captureContents = cap.capture_contents !== false;
        const { sessions: transcripts, rootWarning } = await loadTranscriptTree(record, journal.hooks, captureContents);
        if (rootWarning)
          cap.incomplete = true;
        const converted = convert(cap, transcripts, journal.hooks);
        await publishTraceFileAtomic(record.output, converted.trace);
        cap.published = true;
        cap.publishedSummary = {
          ...converted.summary,
          ...rootWarning ? { transcriptWarning: rootWarning } : {}
        };
        await atomicJson(path, record);
      }
      if (!cap.systemTraceStopped) {
        const sysResult = await stopDetachedSystemTrace(join3(data, "systrace", id), companionSystemTracePath(record.output));
        cap.systemTraceStopped = true;
        if (sysResult) {
          cap.systemTraceResult = {
            ...sysResult.saved && sysResult.path ? { systemTracePath: sysResult.path } : {},
            ...sysResult.warning ? { systemTraceWarning: sysResult.warning } : {}
          };
        }
        await atomicJson(path, record);
      }
      if (!cap.driveUploaded) {
        const upload = await autoUploadTrace(record.output);
        cap.driveUploaded = true;
        cap.driveResult = {
          ...upload.uploaded && upload.link ? { driveLink: upload.link, driveFileId: upload.fileId } : {},
          ...upload.warning ? { driveWarning: upload.warning } : {}
        };
        await atomicJson(path, record);
      }
      record.saved = record.output;
      record.summary = {
        ...cap.publishedSummary ?? {},
        ...cap.systemTraceResult ?? {},
        ...cap.driveResult ?? {}
      };
      await rm3(journalPath(data, id, cap.id), { force: true });
      await rm3(clockStampPath(data, id, cap.id), { force: true });
      record.capture = undefined;
      record.stopping = false;
      await atomicJson(path, record);
    } else if (!["start", "stop", "recover", "status", "finish"].includes(action)) {
      throw new Error(`Unknown recording action: ${action}`);
    }
    return {
      state: record.capture ? record.stopping ? "pending" : "recording" : record.saved ? "saved" : "idle",
      session_id: id,
      output_path: record.output ?? record.saved,
      ...record.summary ? { summary: record.summary } : {}
    };
  });
}
function formatDriveNote(summary) {
  const driveLink = typeof summary?.driveLink === "string" ? summary.driveLink : undefined;
  const driveWarning = typeof summary?.driveWarning === "string" ? summary.driveWarning : undefined;
  return driveLink ? `
Open in UI: ${driveLink}` : driveWarning ? `
${driveWarning}` : "";
}
function shouldAutoStart(config) {
  const autoSetting = (process.env.AGENTPROF_AUTO_TRACE ?? "").trim().toLowerCase();
  if (autoSetting === "1" || autoSetting === "true")
    return true;
  if (autoSetting === "0" || autoSetting === "false")
    return false;
  const agyAuto = (process.env.AGENTPROF_AGY_AUTO_START ?? "").trim().toLowerCase();
  if (agyAuto === "1" || agyAuto === "true")
    return true;
  return config?.auto_start === true;
}
async function hook(data, payload, rawPpid = process.ppid, onWatcherNeeded) {
  const event = string(payload.hookEventName);
  const conversationId = string(payload.conversationId);
  const rootId = string(payload.rootConversationId) || conversationId;
  if (!validConversationId(conversationId) || !validConversationId(rootId))
    return {};
  const isRoot = conversationId === rootId;
  const at = nowNs();
  if (event === "PreToolUse" || event === "PostToolUse" || event === "PostInvocation" || event === "Stop") {
    const existing = await readJson(statePath(data, rootId));
    if (!existing?.capture || existing.stopping)
      return {};
    const captureId = existing.capture.id;
    const captureContents = existing.capture.capture_contents !== false;
    await appendJournalRow(data, rootId, captureId, "agy-hook", buildHookEvent(payload, at, captureContents));
    if (!isRoot) {
      const childPath = string(payload.transcriptPath).trim();
      if (childPath && !existing.children?.[conversationId]) {
        await locked(data, rootId, async (path) => {
          const rec = await readJson(path);
          if (!rec)
            return;
          rec.children ??= {};
          rec.children[conversationId] = { transcriptPath: childPath };
          await atomicJson(path, rec);
        });
      }
    }
    await maybeSampleClock(data, rootId, captureId);
    const finalizeOnStop = ["1", "true"].includes((process.env.AGENTPROF_AGY_FINALIZE_ON_STOP ?? "").trim().toLowerCase());
    if (finalizeOnStop && event === "Stop" && isRoot && payload.fullyIdle === true) {
      await control(data, rootId, "finish");
    }
    return {};
  }
  if (event === "SessionStart") {
    const hostPid = resolveHostPid(rawPpid);
    const marker = processStartMarker(hostPid);
    const transcriptPath = string(payload.transcriptPath).trim() || undefined;
    const cwd = string(payload.cwd).trim() || process.cwd();
    const modelName = string(payload.modelName).trim() || undefined;
    const lsVersion = string(process.env.ANTIGRAVITY_LS_VERSION).trim() || undefined;
    if (!isRoot) {
      const parentExisting = await readJson(statePath(data, rootId));
      if (parentExisting) {
        if (transcriptPath && !parentExisting.children?.[conversationId]) {
          await locked(data, rootId, async (path) => {
            const rec = await readJson(path);
            if (!rec)
              return;
            rec.children ??= {};
            rec.children[conversationId] = { transcriptPath };
            await atomicJson(path, rec);
          });
        }
        if (parentExisting.capture && !parentExisting.stopping) {
          await appendJournalRow(data, rootId, parentExisting.capture.id, "agy-hook", buildHookEvent(payload, at, parentExisting.capture.capture_contents !== false));
        }
      }
      return {};
    }
    await locked(data, rootId, async (path) => {
      const existing = await readJson(path);
      const record = existing ?? {
        session: rootId,
        pid: hostPid,
        processStartMarker: marker,
        cwd,
        lastSeen: at
      };
      if (!record.capture) {
        record.pid = hostPid;
        record.processStartMarker = marker;
        record.cwd = cwd;
      }
      if (transcriptPath) {
        record.transcriptPath = transcriptPath;
        record.brainRoot = deriveBrainRoot(transcriptPath) ?? record.brainRoot;
      }
      if (modelName)
        record.model = modelName;
      if (lsVersion)
        record.harnessVersion = lsVersion;
      record.lastSeen = at;
      await atomicJson(path, record);
    });
    const config = await readJson(join3(data, "config.json"));
    const driveHint = driveSetupHint(process.env, "tracing drive dismiss");
    if (shouldAutoStart(config)) {
      const result = await control(data, rootId, "start");
      if (result.state === "recording")
        await onWatcherNeeded?.(rootId);
      const msg = `Agent Profiler recording: \`${result.output_path}\``;
      return buildUserMarkdownHookResponse(driveHint ? `${driveHint}

${msg}` : msg, false);
    }
    if (driveHint)
      return buildUserMarkdownHookResponse(driveHint, false);
    return {};
  }
  if (event === "PreInvocation") {
    const invNum = integer(payload.invocationNum) ?? 0;
    const initSteps = integer(payload.initialNumSteps);
    const lastUserInput = string(payload.lastUserInput);
    const trimmedInput = lastUserInput.trim();
    const parsedControl = isRoot && invNum === 0 ? parseControlPrompt(trimmedInput) : undefined;
    let existing = await readJson(statePath(data, rootId));
    if (!existing && isRoot) {
      const hostPid = resolveHostPid(rawPpid);
      const transcriptPath = string(payload.transcriptPath).trim() || undefined;
      await locked(data, rootId, async (path) => {
        const rec = await readJson(path) ?? {
          session: rootId,
          pid: hostPid,
          processStartMarker: processStartMarker(hostPid),
          cwd: string(payload.cwd).trim() || process.cwd(),
          ...transcriptPath ? { transcriptPath, brainRoot: deriveBrainRoot(transcriptPath) } : {},
          ...string(payload.modelName).trim() ? { model: string(payload.modelName).trim() } : {},
          ...string(process.env.ANTIGRAVITY_LS_VERSION).trim() ? { harnessVersion: string(process.env.ANTIGRAVITY_LS_VERSION).trim() } : {},
          lastSeen: at
        };
        await atomicJson(path, rec);
        existing = rec;
      });
    }
    if (parsedControl) {
      const isDuplicateWakeup = initSteps !== undefined && existing?.lastControl?.initialNumSteps === initSteps && existing?.lastControl?.command === trimmedInput;
      if (isDuplicateWakeup)
        return {};
      let response;
      if (parsedControl.kind === "drive") {
        const message = parsedControl.subcommand === "dismiss" ? `Agent Profiler: Google Drive startup hint hidden (\`${dismissDriveSetup()}\`).` : `Agent Profiler: ${formatDriveStatus(readDriveConfig(), driveConfigPath())}`;
        response = buildUserMarkdownHookResponse(message, true);
      } else {
        const result = await control(data, rootId, parsedControl.action, parsedControl.outputPath);
        if (result.state === "recording")
          await onWatcherNeeded?.(rootId);
        const message = `Agent Profiler: ${result.state}${result.output_path ? ` — \`${result.output_path}\`` : ""}${formatDriveNote(result.summary)}`;
        response = buildUserMarkdownHookResponse(message, true);
      }
      if (initSteps !== undefined) {
        await locked(data, rootId, async (path) => {
          const rec = await readJson(path);
          if (rec) {
            rec.lastControl = { initialNumSteps: initSteps, command: trimmedInput };
            await atomicJson(path, rec);
          }
        });
      }
      return response;
    }
    if (!existing?.capture || existing.stopping)
      return {};
    const captureId = existing.capture.id;
    const captureContents = existing.capture.capture_contents !== false;
    await appendJournalRow(data, rootId, captureId, "agy-hook", buildHookEvent(payload, at, captureContents));
    if (!isRoot) {
      const childPath = string(payload.transcriptPath).trim();
      if (childPath && !existing.children?.[conversationId]) {
        await locked(data, rootId, async (path) => {
          const rec = await readJson(path);
          if (!rec)
            return;
          rec.children ??= {};
          rec.children[conversationId] = { transcriptPath: childPath };
          await atomicJson(path, rec);
        });
      }
    }
    const missingWatcher = !existing.watcher || !sameProcess(existing.watcher, existing.watcherStartMarker);
    if (missingWatcher)
      await onWatcherNeeded?.(rootId);
    return {};
  }
  return {};
}
async function ensureWatcher(data, id, script) {
  await locked(data, id, async (path) => {
    const record = await readJson(path);
    if (!record?.capture || record.watcher && sameProcess(record.watcher, record.watcherStartMarker))
      return;
    const log = await open2(join3(data, "watcher.log"), "a", 384);
    try {
      const child = spawn2(process.execPath, [script, "watch", "--session", id, "--plugin-data", data], {
        env: { ...process.env, AGENTPROF_AGY_DATA_DIR: data },
        detached: true,
        windowsHide: true,
        stdio: ["ignore", log.fd, log.fd]
      });
      await new Promise((res, rej) => {
        child.once("spawn", res);
        child.once("error", rej);
      });
      child.unref();
      record.watcher = child.pid;
      record.watcherStartMarker = child.pid === undefined ? undefined : processStartMarker(child.pid);
      await atomicJson(path, record);
    } finally {
      await log.close();
    }
  });
}
async function watch(data, id) {
  const initial = await readJson(statePath(data, id));
  if (!initial?.capture)
    return;
  const captureId = initial.capture.id;
  const owner = { pid: initial.pid, marker: initial.capture.processStartMarker ?? initial.processStartMarker };
  while (true) {
    const record = await readJson(statePath(data, id));
    if (record?.capture?.id !== captureId)
      return;
    if (!sameProcess(owner.pid, owner.marker)) {
      const result = await control(data, id, "finish");
      console.log(`Agent Profiler trace saved: ${result.output_path}${formatDriveNote(result.summary)}`);
      return;
    }
    await delay(500);
  }
}

// packages/agy-tracing/main.ts
var tools = ["start", "stop", "status"].map((action) => ({
  name: `tracing_${action}`,
  description: action === "start" ? "Start recording this Antigravity session and its subagents. Returns the local Perfetto trace output path." : action === "stop" ? "Stop recording and save this session’s Perfetto trace. Returns the saved file path." : "Get this session’s recording state and output path.",
  inputSchema: {
    type: "object",
    properties: action === "start" ? { output_path: { type: "string", description: "New .pftrace path, relative to the session working directory." } } : {},
    additionalProperties: false
  },
  annotations: { readOnlyHint: action === "status", destructiveHint: false, openWorldHint: false }
}));
var script = fileURLToPath(import.meta.url);
function flagValue(argv, name) {
  const idx = argv.indexOf(name);
  if (idx < 0)
    return;
  return argv.splice(idx, 2)[1];
}
function resolveMcpConversationId(params) {
  const meta = object(params._meta);
  const candidates = [
    string(meta["antigravity.google/root_conversation_id"]),
    string(meta["antigravity.google/conversation_id"]),
    string(process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID),
    string(process.env.ANTIGRAVITY_CONVERSATION_ID)
  ];
  for (const id of candidates) {
    if (validConversationId(id))
      return id;
  }
  return "";
}
async function mcp(data) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + `
`);
  const replyError = (id, code, message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + `
`);
  for await (const line of lines) {
    if (!line.trim() || line.length > 1024 * 1024)
      continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (m.id === undefined)
      continue;
    if (m.method === "initialize") {
      reply(m.id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "agentprof", version: "0.2.0" }
      });
      continue;
    }
    if (m.method === "tools/list") {
      reply(m.id, { tools });
      continue;
    }
    if (m.method === "ping") {
      reply(m.id, {});
      continue;
    }
    if (m.method !== "tools/call") {
      replyError(m.id, -32601, "Method not found");
      continue;
    }
    try {
      const params = object(m.params);
      const name = string(params.name);
      const args = object(params.arguments);
      if (!tools.some((t) => t.name === name))
        throw new Error("Unknown tracing tool");
      if (Object.keys(args).some((k) => name !== "tracing_start" || k !== "output_path") || args.output_path !== undefined && typeof args.output_path !== "string") {
        throw new Error("Invalid tracing arguments");
      }
      const sessionId = resolveMcpConversationId(params);
      if (!sessionId)
        throw new Error("No Antigravity conversation ID found in MCP request metadata.");
      const result = await control(data, sessionId, name.slice(8), args.output_path);
      if (result.state === "recording")
        await ensureWatcher(data, sessionId, script);
      reply(m.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
    } catch (e) {
      reply(m.id, { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] });
    }
  }
}
async function convertOffline(data, args) {
  const noContent = args.includes("--no-content");
  const filtered = args.filter((a) => a !== "--no-content");
  const pidArg = flagValue(filtered, "--pid");
  const sessionArg = flagValue(filtered, "--session");
  const [inputPath, outputPath] = filtered;
  if (!inputPath || !outputPath) {
    throw new Error("Usage: agentprof-agy convert <transcript_full.jsonl> <output.pftrace> [--session ID] [--pid N] [--no-content]");
  }
  const absIn = resolve2(inputPath);
  const absOut = resolve2(outputPath);
  if (!absOut.endsWith(".pftrace"))
    throw new Error("Output path must end in .pftrace");
  const sessionId = sessionArg && validConversationId(sessionArg) ? sessionArg : basename2(dirname4(dirname4(dirname4(absIn)))) || randomUUID3();
  const captureContents = await resolveCaptureContents(data, noContent);
  const session = await readTranscriptFile(absIn, sessionId, captureContents);
  const times = session.steps.flatMap((s) => [
    ...s.createdAtNs !== undefined ? [s.createdAtNs] : [],
    ...s.completedAtNs !== undefined ? [s.completedAtNs] : []
  ]);
  const start = times.length ? times.reduce((a, b) => a < b ? a : b) : BigInt(nowNs());
  const end = times.length ? times.reduce((a, b) => a > b ? a : b) : start;
  const pid = pidArg ? Number.parseInt(pidArg, 10) : process.pid;
  const labels = parseSessionLabels(process.env.AGENTPROF_TRACING_LABELS);
  const converted = convert({
    id: randomUUID3(),
    session: sessionId,
    pid: Number.isSafeInteger(pid) && pid > 0 ? pid : process.pid,
    machineId: currentMachineIdentity().id,
    start: start.toString(),
    end: (end > start ? end : start + 1000000n).toString(),
    clocks: [clockSnapshot()],
    ...labels.length ? { sessionLabels: labels } : {},
    capture_contents: captureContents
  }, [session], []);
  await publishTraceFileAtomic(absOut, converted.trace);
  console.log(JSON.stringify({ output_path: absOut, summary: converted.summary }, null, 2));
}
var args = process.argv.slice(2);
var action = args.shift();
var explicitData = flagValue(args, "--plugin-data");
var data = dataDirectory(explicitData);
try {
  if (action === "hook") {
    const raw = readFileSync7(0, "utf8");
    const payload = raw.trim() ? object(JSON.parse(raw)) : {};
    try {
      const result = await hook(data, payload, process.ppid, (rootId) => ensureWatcher(data, rootId, script));
      process.stdout.write(JSON.stringify(result) + `
`);
    } catch (error) {
      const message = `Agent Profiler: ${error instanceof Error ? error.message : String(error)}`;
      const isControl = payload.hookEventName === "PreInvocation" && (payload.invocationNum === 0 || payload.invocationNum === undefined) && parseControlPrompt(string(payload.lastUserInput)) !== undefined;
      process.stdout.write(JSON.stringify(buildUserMarkdownHookResponse(message, isControl)) + `
`);
    }
  } else if (action === "mcp") {
    await mcp(data);
  } else if (action === "watch") {
    const id = flagValue(args, "--session") ?? "";
    await watch(data, id);
  } else if (action === "configure") {
    if (args.length !== 1 || !["--auto-start", "--manual", "--no-content", "--capture-content"].includes(args[0])) {
      throw new Error("Use configure --auto-start|--manual|--no-content|--capture-content");
    }
    await mkdir3(data, { recursive: true, mode: 448 });
    const previous = await readJson(join4(data, "config.json")) ?? {};
    const next = args[0] === "--auto-start" ? { auto_start: true } : args[0] === "--manual" ? { auto_start: false } : { capture_contents: args[0] === "--capture-content" };
    await atomicJson(join4(data, "config.json"), { ...previous, ...next });
    console.log(`Antigravity tracing: ${args[0]}`);
  } else if (["start", "stop", "status", "recover"].includes(action ?? "")) {
    const id = flagValue(args, "--session") ?? process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
    if (!id)
      throw new Error("Provide --session CONVERSATION_ID, or use the recording controls inside Antigravity.");
    const result = await control(data, id, action, args[0]);
    if (result.state === "recording")
      await ensureWatcher(data, id, script);
    console.log(JSON.stringify(result, null, 2));
  } else if (action === "convert") {
    await convertOffline(data, args);
  } else {
    console.log("Usage: agentprof-agy configure --auto-start|--manual|--no-content|--capture-content | start [OUTPUT.pftrace] --session ID | stop|status|recover --session ID | convert <transcript_full.jsonl> <output.pftrace>");
    if (action && action !== "--help")
      process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}

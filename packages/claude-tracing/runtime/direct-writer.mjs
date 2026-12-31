// SPDX-License-Identifier: Apache-2.0
// packages/claude-tracing/direct-journal.ts
import { mkdirSync as mkdirSync2, writeFileSync as writeFileSync2, readFileSync as readFileSync5, readdirSync, renameSync, existsSync as existsSync2, linkSync as linkSync2, unlinkSync as unlinkSync2, statSync as statSync2 } from "node:fs";
import { resolve, dirname as dirname2, join as join2, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

// packages/pi-tracing/extensions/pi-tracing/tracer.ts
import { constants as fsConstants2, readFileSync as readFileSync4 } from "node:fs";
import { randomBytes } from "node:crypto";
import { hostname, uptime } from "node:os";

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

// packages/agent-tracing/system-trace.ts
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync as readFileSync3,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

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

// packages/agent-tracing/process-identity.ts
import { readFileSync as readFileSync2 } from "node:fs";
function linuxProcessStartMarker(stat) {
  const close = stat.lastIndexOf(")");
  const fields = close < 0 ? [] : stat.slice(close + 1).trim().split(/\s+/);
  const value = fields[19];
  return value && /^\d+$/.test(value) ? value : undefined;
}
function processStartMarker(pid, platform = process.platform, read = (path, encoding) => readFileSync2(path, encoding)) {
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
function stampMachineIdInBytes(bytes, machineId) {
  if (machineId === 0)
    return Uint8Array.from(bytes);
  const suffix = encodeMachineIdField(machineId);
  const chunks = [];
  let offset = 0;
  const limit = bytes.length;
  while (offset < limit) {
    const start = offset;
    const tag = readVarint(bytes, offset, limit);
    if (tag === undefined)
      throw new Error("truncated Trace field tag");
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (fieldNumber === PACKET_FIELD_NUMBER && wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(bytes, offset, limit);
      if (len === undefined)
        throw new Error("truncated TracePacket length");
      const payloadStart = len.next;
      const payloadEnd = payloadStart + Number(len.value);
      if (payloadEnd > limit)
        throw new Error("truncated TracePacket payload");
      const payload = bytes.subarray(payloadStart, payloadEnd);
      if (packetHasMachineId(payload)) {
        chunks.push(bytes.subarray(start, payloadEnd));
      } else {
        chunks.push(frameField1Header(payload.length + suffix.length), payload, suffix);
      }
      offset = payloadEnd;
    } else if (wire === WIRE_VARINT2) {
      const val = readVarint(bytes, offset, limit);
      if (val === undefined)
        throw new Error("truncated outer varint");
      offset = val.next;
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_FIXED642) {
      offset += 8;
      if (offset > limit)
        throw new Error("truncated outer fixed64");
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(bytes, offset, limit);
      if (len === undefined)
        throw new Error("truncated outer length");
      offset = len.next + Number(len.value);
      if (offset > limit)
        throw new Error("truncated outer field");
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_FIXED32) {
      offset += 4;
      if (offset > limit)
        throw new Error("truncated outer fixed32");
      chunks.push(bytes.subarray(start, offset));
    } else {
      throw new Error(`unsupported outer protobuf wire type ${wire}`);
    }
  }
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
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
  const readText = deps.readText ?? ((p) => readFileSync3(p, "utf8"));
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
    const statText = readFileSync3(`/proc/${pid}/stat`, "utf8");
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
        prior = JSON.parse(readFileSync3(stateFile, "utf8"));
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
function stopDetachedSystemTraceSync(stateDir, outputPath, timeoutMs = 5000) {
  const stateFile = join(stateDir, DETACHED_STATE_FILE);
  if (!existsSync(stateFile))
    return;
  let state;
  try {
    state = JSON.parse(readFileSync3(stateFile, "utf8"));
  } catch {
    try {
      unlinkSync(stateFile);
    } catch {}
    return;
  }
  try {
    unlinkSync(stateFile);
  } catch {}
  try {
    if (isDetachedProcessRunning(state.pid, state.startMarker)) {
      try {
        process.kill(state.pid, "SIGTERM");
      } catch {}
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
        sleepSync(25);
      }
      if (isDetachedProcessRunning(state.pid, state.startMarker)) {
        try {
          process.kill(state.pid, "SIGKILL");
        } catch {}
        const killDeadline = Date.now() + 500;
        while (Date.now() < killDeadline && isDetachedProcessRunning(state.pid, state.startMarker)) {
          sleepSync(20);
        }
      }
    }
    if (!existsSync(state.rawPath) || statSync(state.rawPath).size === 0) {
      return { saved: false, tiers: state.tiers, warning: "companion system trace produced no output" };
    }
    if (existsSync(outputPath)) {
      return { saved: false, tiers: state.tiers, warning: `system trace already exists: ${outputPath}` };
    }
    mkdirSync(dirname(outputPath), { recursive: true });
    const raw = readFileSync3(state.rawPath);
    const stamped = stampMachineIdInBytes(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), state.machineId);
    const tempPath = `${outputPath}.part`;
    writeFileSync(tempPath, stamped, { flag: "wx", mode: 384 });
    try {
      linkSync(tempPath, outputPath);
    } finally {
      try {
        unlinkSync(tempPath);
      } catch {}
    }
    return { saved: true, path: outputPath, bytes: stamped.length, tiers: state.tiers };
  } catch (error) {
    return { saved: false, tiers: state.tiers, warning: `failed to publish companion system trace: ${String(error)}` };
  } finally {
    try {
      rmSync(state.workDir, { recursive: true, force: true });
    } catch {}
  }
}

// packages/pi-tracing/extensions/pi-tracing/annotations.ts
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
var count = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
function instructionCategory(name) {
  if (/rule|memory|claude.?md|agents.?md|instruction.?file/i.test(name))
    return "rules";
  if (/skill/i.test(name))
    return "skills";
  if (/environment|date|workspace|session.?info|project|email/i.test(name))
    return "environment";
  if (/reminder|wrapper/i.test(name))
    return "overhead";
  if (/tool|agent|command/i.test(name))
    return "tools";
  return "system";
}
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
function linuxUptimeReading(readText = () => readFileSync4("/proc/uptime", "utf8"), fallback = uptime) {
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

// packages/claude-tracing/direct.ts
var object = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var text = (v) => typeof v === "string" ? v : "";
var value = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
var tokens = (v) => Number.isSafeInteger(value(v)) ? value(v) : undefined;
var ms = (v) => BigInt(Math.round(v * 1e6));
var min = (a, b) => a < b ? a : b;
var max = (a, b) => a > b ? a : b;
function convertDirectObservations(rows) {
  const firstSegment = new Map;
  for (const r of rows)
    if (r.source === "claude.mod" && !firstSegment.has(text(r.data.session_id)))
      firstSegment.set(text(r.data.session_id), Number(r.data.segment ?? 0));
  rows = rows.map((r) => {
    if (r.source !== "claude.mod" || Number(r.data.segment ?? 0) === firstSegment.get(text(r.data.session_id)))
      return r;
    const id = `${r.data.session_id}:${r.data.segment}`;
    return { ...r, data: {
      ...r.data,
      native_session_id: r.data.session_id,
      session_id: id,
      ...r.data.event === "session" ? { id } : {}
    } };
  });
  const identity = rows.find((r) => r.source === "process_start");
  if (!identity || !tokens(identity.data.pid) || !text(identity.data.captureId))
    throw new Error("Missing Claude process identity");
  const capture = text(identity.data.captureId);
  const events = rows.filter((r) => r.source === "claude.mod").sort((a, b) => compareTime(BigInt(a.timestamp), BigInt(b.timestamp)));
  const captureContents = !events.some((r) => r.data.event === "session" && r.data.capture_contents === false);
  if (!events.length)
    throw new Error("No direct Claude events captured");
  const last = BigInt(events.at(-1).timestamp);
  const agents = new Map;
  for (const r of events.filter((r) => r.data.event === "agent"))
    agents.set(`${r.data.session_id}/${r.data.agent_id}`, r.data);
  const scope = (d) => `${text(d.session_id)}${d.agent_id ? "/" + text(d.agent_id) : ""}`;
  const key = (d) => `${scope(d)}:${d.event}:${d.id}`;
  const ends = new Map(events.filter((r) => r.data.phase === "end").map((r) => [key(r.data), r]));
  const sessions = new Map;
  const getSession = (r) => {
    const id = scope(r.data), at = BigInt(r.timestamp);
    let session = sessions.get(id);
    if (!session) {
      const native = agents.get(id);
      session = { id, start: at, end: at, attrs: {
        harness: "claude-code",
        ...r.data.native_session_id ? { native_session_id: text(r.data.native_session_id) } : {},
        provider: sessions.get(text(r.data.session_id))?.attrs.provider ?? "anthropic",
        timing: "mod-hooks",
        ...r.data.agent_id ? {
          parent_session: `${r.data.session_id}${native?.parent_agent_id ? "/" + native.parent_agent_id : ""}`,
          agent_id: text(r.data.agent_id),
          child_role: text(native?.role) || "internal",
          ...native?.model ? { model: text(native.model) } : {}
        } : {}
      } };
      sessions.set(id, session);
    }
    session.start = min(session.start, at);
    session.end = max(session.end, at);
    return session;
  };
  for (const r of events) {
    if (!text(r.data.session_id))
      continue;
    const session = getSession(r);
    if (r.data.event === "session" && r.data.phase === "begin") {
      if (r.data.model)
        session.attrs.model = text(r.data.model);
      if (r.data.version)
        session.attrs.harness_version = text(r.data.version);
      if (r.data.provider)
        session.attrs.provider = text(r.data.provider);
    }
  }
  const captureEnd = (d) => {
    const closed = ends.get(`${text(d.session_id)}:session:${text(d.session_id)}`);
    return closed ? BigInt(closed.timestamp) : last;
  };
  for (const r of events.filter((r) => r.data.phase === "begin")) {
    const d = r.data;
    const open = ["prompt", "response", "tool", "compaction"].includes(text(d.event)) && !ends.has(key(d));
    const childOpen = d.event === "agent" && !events.some((v) => scope(v.data) === scope(d) && v.data.event === "prompt" && v.data.phase === "end");
    if (open || childOpen)
      getSession(r).end = max(getSession(r).end, captureEnd(d));
  }
  for (const session of sessions.values()) {
    if (!session.attrs.parent_session) {
      const closed = findLast(events, (r) => scope(r.data) === session.id && r.data.event === "session" && r.data.phase === "end");
      if (!closed || closed.data.dropped || rows.some((r) => r.source === "recovery"))
        session.attrs.incomplete = true;
      if (closed)
        session.attrs.stop_reason = text(closed.data.reason);
      if (closed?.data.dropped)
        session.attrs.dropped_events = tokens(closed.data.dropped);
    } else if (!events.some((r) => scope(r.data) === session.id && r.data.event === "prompt" && r.data.phase === "end")) {
      session.attrs.incomplete = true;
    }
  }
  const slices = [], counters = [];
  const add = (r, track, name, start, end, attrs, suffix = "") => {
    const slice = { id: key(r.data) + suffix, session: scope(r.data), track, name, start, end, attrs, flows: [] };
    slices.push(slice);
    return slice;
  };
  const edge = (from, to) => {
    if (!from || !to || to.start < from.start)
      return;
    const id = fnv1a64(`${capture}:${from.id}:${to.id}`) || 1n;
    from.flows.push(id);
    to.flows.push(id);
  };
  const contextTrackers = new Map;
  const contextSamples = [];
  const prompts = new Map, inputs = new Map, responses = [];
  const tools = new Map, dispatches = new Map;
  const executions = new Map(events.filter((r) => r.data.event === "execution").map((r) => [`${scope(r.data)}:${r.data.id}`, r]));
  const contextRows = events.filter((r) => r.data.event === "context" || r.data.event === "session" && r.data.phase === "begin");
  const usageAttrs = (raw) => {
    const u = object(raw), attrs = {};
    for (const [source, target] of [
      ["input_tokens", "input_tokens"],
      ["output_tokens", "output_tokens"],
      ["cache_read_input_tokens", "cache_read_tokens"],
      ["cache_creation_input_tokens", "cache_write_tokens"]
    ]) {
      const n = tokens(u[source]);
      if (n !== undefined)
        attrs[target] = n;
    }
    if (typeof attrs.input_tokens === "number") {
      attrs.prompt_tokens = attrs.input_tokens + (typeof attrs.cache_read_tokens === "number" ? attrs.cache_read_tokens : 0) + (typeof attrs.cache_write_tokens === "number" ? attrs.cache_write_tokens : 0);
    }
    return attrs;
  };
  for (const r of events.filter((r) => r.data.phase === "begin" && ["prompt", "agent"].includes(text(r.data.event)))) {
    const d = r.data, session = getSession(r), close = ends.get(key(d));
    const promptEnd = close ? BigInt(close.timestamp) : d.event === "agent" ? session.end : captureEnd(d);
    const input = add(r, "Inputs", "prompt-input", BigInt(r.timestamp), undefined, { source: d.agent_id ? "agent" : "user" }, ":input");
    const prompt = add(r, "Turns", "prompt", BigInt(r.timestamp), promptEnd, {
      kind: "prompt",
      ...promptAnnotations(d.prompt, captureContents),
      ...tokens(d.prompt_length) !== undefined ? { length: tokens(d.prompt_length) } : {},
      ...d.content_omitted ? { content_omitted: true } : {},
      ...d.started_before_capture ? { started_before_capture: true, incomplete: true } : {},
      ...!close && (d.event !== "agent" || session.attrs.incomplete) ? { incomplete: true } : {},
      ...close?.data.aborted ? { aborted: true } : {}
    });
    prompts.set(`${session.id}:${d.id}`, prompt);
    inputs.set(session.id, input);
    edge(input, prompt);
  }
  for (const r of events.filter((r) => r.data.event === "response" && r.data.phase === "begin")) {
    const d = r.data, close = ends.get(key(d)), result = close?.data ?? {}, u = object(result.usage);
    const start = BigInt(r.timestamp), end = close ? BigInt(close.timestamp) : captureEnd(d);
    const model = text(u.model) || text(d.model), session = getSession(r);
    const attrs = {
      kind: "assistant-message",
      model,
      provider: session.attrs.provider,
      timing: "mod-request-including-retries",
      ...usageAttrs(u),
      ...d.effort !== undefined ? { effort: d.effort } : {},
      ...!close || result.incomplete || result.stop_reason === null ? { incomplete: true } : {}
    };
    for (const field of ["response_id", "request_id", "trace_id"]) {
      const id = text(result[field]).trim() || text(d[field]).trim();
      if (id && id.length <= 200)
        attrs[field] = id;
    }
    for (const [source, target] of [["first_content_ms", "first_content_ns"], ["first_text_ms", "first_text_ns"]]) {
      const n = value(result[source]);
      if (n !== undefined)
        attrs[target] = Math.round(n * 1e6);
    }
    const context = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].map(tokens);
    if (context.every((v) => v !== undefined))
      attrs.context_tokens = context.reduce((n, v) => n + v, 0);
    if (!d.agent_id) {
      const reading = contextRows.find((v) => scope(v.data) === session.id && v.data.id === d.id && BigInt(v.timestamp) >= end) ?? findLast(contextRows, (v) => scope(v.data) === session.id && BigInt(v.timestamp) <= start);
      const window = tokens(object(d.context).window) ?? (reading?.data.model === model ? tokens(object(reading.data.context).window) : undefined);
      if (window)
        attrs.context_window_tokens = window;
    }
    const response = add(r, "Responses", "response", start, end, attrs);
    responses.push(response);
    if (d.context && !d.agent_id)
      contextSamples.push({
        slice: response,
        input: object(d.context),
        model,
        stage: "request-input",
        at: start,
        reported: tokens(attrs.context_tokens)
      });
    add(r, "Steps", "step", start, end, { kind: "turn", ...attrs.incomplete ? { incomplete: true } : {} }, ":turn");
    edge(prompts.get(`${session.id}:${d.turn_id}`) ?? slices.find((s) => s.session === session.id && s.attrs.kind === "prompt" && s.start <= start && s.end >= start), response);
  }
  for (const r of events.filter((r) => r.data.event === "tool" && r.data.phase === "begin")) {
    const d = r.data, close = ends.get(key(d));
    const execution = executions.get(`${scope(d)}:${d.id}`);
    const reportedDuration = value(execution?.data.duration_ms);
    const wrapperDuration = value(close?.data.duration_ms);
    const duration = reportedDuration ?? wrapperDuration, dispatchStart = BigInt(r.timestamp);
    const dispatchEnd = close ? BigInt(close.timestamp) : captureEnd(d);
    const measured = duration !== undefined && ms(duration) <= dispatchEnd - dispatchStart + ms(1);
    const end = measured ? BigInt((reportedDuration !== undefined ? execution : close).timestamp) : dispatchEnd;
    const start = measured ? end - ms(duration) : dispatchStart;
    const attrs = {
      kind: "tool-execution",
      call_id: text(d.id),
      ...toolArgumentAnnotations(d.arguments, captureContents),
      timing: measured ? reportedDuration !== undefined ? "reported-execution-duration" : "mod-measured-duration" : "dispatch-only",
      ...d.content_omitted ? { content_omitted: true } : {},
      ...!measured || !close || close.data.incomplete ? { incomplete: true } : {},
      ...close ? { is_error: Boolean(close.data.is_error) } : execution ? { is_error: Boolean(execution.data.is_error) } : {},
      ...captureContents && typeof close?.data.output === "string" ? { output: close.data.output } : {},
      ...captureContents && close?.data.output_truncated === true ? { output_truncated: true } : {}
    };
    const intent = captureContents ? object(d.arguments).description : undefined;
    if (captureContents && typeof intent === "string")
      attrs.intent = intent;
    const tool = add(r, "Tools", text(d.tool) || "tool", start, end, attrs);
    tools.set(`${scope(d)}:${d.id}`, tool);
    const dispatch = add(r, "Tool dispatch", text(d.tool) || "tool", dispatchStart, dispatchEnd, {
      kind: "tool-dispatch",
      call_id: text(d.id),
      timing: "including-permissions-and-hooks",
      ...!close || close.data.incomplete ? { incomplete: true } : {}
    }, ":dispatch");
    dispatches.set(`${scope(d)}:${d.id}`, dispatch);
    edge(dispatch, tool);
    edge(responses.filter((s) => s.session === tool.session && s.start <= dispatchStart).at(-1), tool);
  }
  for (const r of events.filter((r) => r.data.event === "agent")) {
    const parent = `${r.data.session_id}${r.data.parent_agent_id ? "/" + r.data.parent_agent_id : ""}`;
    const key = `${parent}:${r.data.call_id}`, tool = tools.get(key), input = inputs.get(scope(r.data));
    if (tool) {
      tool.attrs.delegation = true;
      tool.attrs.child_session = scope(r.data);
      edge(input && tool.start <= input.start ? tool : dispatches.get(key), input);
    }
  }
  for (const r of events.filter((r) => r.data.event === "compaction" && r.data.phase === "begin")) {
    const close = ends.get(key(r.data)), result = close?.data ?? {};
    const attrs = {
      kind: "compaction",
      trigger: text(r.data.trigger),
      timing: "mod-compaction",
      ...usageAttrs(result.usage),
      ...!close || result.incomplete ? { incomplete: true } : { success: result.success === true },
      ...result.skipped ? { skipped: true } : {}
    };
    for (const k of ["pre_tokens", "post_tokens"]) {
      const n = tokens(result[k]);
      if (n !== undefined)
        attrs[k] = n;
    }
    const compact = add(r, "Compaction", r.data.trigger === "precompute" ? "precompute" : "compact", BigInt(r.timestamp), close ? BigInt(close.timestamp) : captureEnd(r.data), attrs);
    if (result.context && !r.data.agent_id)
      contextSamples.push({
        slice: compact,
        input: object(result.context),
        stage: "post-compaction",
        at: compact.end,
        model: text(result.model)
      });
  }
  const turnContexts = new Map;
  for (const r of events.filter((r) => r.data.event === "context")) {
    const id = `${scope(r.data)}:${text(r.data.id)}`, pair = turnContexts.get(id) ?? {};
    if (r.data.phase === "summary")
      pair.summary = r;
    else
      pair.delta = r;
    turnContexts.set(id, pair);
  }
  for (const [id, { delta, summary }] of turnContexts) {
    const prompt = prompts.get(id), input = { ...object(summary?.data.context), ...object(delta?.data.context) };
    if (!prompt || !input.breakdown && !(Array.isArray(input.item_changes) && input.item_changes.length))
      continue;
    contextSamples.push({
      slice: prompt,
      input,
      stage: "transcript-observed",
      at: BigInt(delta?.timestamp ?? summary.timestamp),
      model: text(summary?.data.model) || text(sessions.get(prompt.session)?.attrs.model)
    });
  }
  for (const r of events.filter((r) => r.data.event === "session" && r.data.phase === "begin" && object(r.data.context).breakdown)) {
    const session = sessions.get(scope(r.data));
    const profile = {
      id: `profile:${session.id}`,
      session: session.id,
      track: "Session",
      name: "profile (1)",
      start: session.start,
      end: session.end,
      attrs: session.attrs,
      flows: []
    };
    contextSamples.push({ slice: profile, input: object(r.data.context), model: text(r.data.model), stage: "capture-start", at: profile.start });
  }
  const retainedItems = new Map;
  for (const sample of contextSamples.sort((a, b) => compareTime(a.at, b.at))) {
    const { slice, input, model, stage, at, reported } = sample, breakdown = object(input.breakdown);
    const tracker = contextTrackers.get(slice.session) ?? new ContextTracker;
    contextTrackers.set(slice.session, tracker);
    const categories = {};
    for (const raw of Array.isArray(breakdown.categories) ? breakdown.categories : []) {
      const c = object(raw), n = tokens(c.tokens);
      if (c.kind !== "used" || n === undefined)
        continue;
      const name = text(c.name);
      const key = /message|conversation/i.test(name) ? "messages" : /system|tool|memory|rule|skill|agent|command|environment|reminder/i.test(name) ? instructionCategory(name) : "unattributed";
      categories[key] = (categories[key] ?? 0) + n;
    }
    let items = Array.isArray(input.items) ? input.items : [];
    if (Array.isArray(input.item_changes)) {
      const retained = input.items_reset ? new Map : retainedItems.get(slice.session) ?? new Map;
      for (const item of input.item_changes)
        retained.set(item.id, item);
      for (const id of Array.isArray(input.removed_items) ? input.removed_items : [])
        retained.delete(String(id));
      retainedItems.set(slice.session, retained);
      items = [...retained.values()];
      if (input.items_reset)
        tracker.reset();
    }
    attachContext(slice, tracker.snapshot(items, {
      stage,
      basis: Object.keys(categories).length ? "native-summary" : "chars/4",
      coverage: "partial",
      model,
      ...Object.keys(categories).length ? { categories } : {},
      window_tokens: tokens(input.window),
      reported_tokens: reported,
      effective_window_tokens: tokens(breakdown.raw_max_tokens),
      compact_threshold_tokens: tokens(breakdown.auto_compact_threshold)
    }), counters, at);
  }
  for (const session of sessions.values()) {
    const work = responses.filter((s) => s.session === session.id);
    const firstModel = text(work[0]?.attrs.model), requested = text(session.attrs.model);
    if (requested && firstModel && requested !== firstModel && requested.replace(/-\d{8}$/, "") === firstModel.replace(/-\d{8}$/, "")) {
      session.attrs.requested_model = requested;
      session.attrs.model = firstModel;
    }
    const usageWork = slices.filter((s) => s.session === session.id && ["assistant-message", "compaction"].includes(text(s.attrs.kind))).sort((a, b) => compareTime(a.end, b.end));
    const configs = [];
    let previous = "";
    for (const response of work) {
      const attrs = { harness: "claude-code" };
      for (const k of ["model", "provider", "effort", "context_window_tokens"])
        if (response.attrs[k] !== undefined)
          attrs[k] = response.attrs[k];
      const current = JSON.stringify(attrs);
      if (current === previous)
        continue;
      if (configs.length > 0)
        configs.at(-1).end = response.start;
      configs.push({ ...response, id: `config:${response.id}`, track: "Session", name: "run-configuration", end: session.end, attrs, flows: [] });
      previous = current;
    }
    if (configs.length === 1) {
      for (const k of ["model", "provider", "effort", "context_window_tokens"]) {
        if (session.attrs[k] === undefined && configs[0].attrs[k] !== undefined)
          session.attrs[k] = configs[0].attrs[k];
      }
    } else if (configs.length > 1) {
      slices.push(...configs);
    }
    for (const [name, field] of [["Input tokens", "input_tokens"], ["Output tokens", "output_tokens"], ["Context size", "context_tokens"], ["Context window", "context_window_tokens"]]) {
      const cumulative = field === "input_tokens" || field === "output_tokens";
      const samples = [];
      let total = 0;
      for (const response of cumulative ? usageWork : work) {
        const n = tokens(response.attrs[field]);
        if (n === undefined)
          continue;
        total += n;
        samples.push({ at: cumulative ? response.end : response.start, value: cumulative ? total : n });
      }
      if (field === "context_tokens" || field === "context_window_tokens") {
        for (const r of contextRows.filter((v) => scope(v.data) === session.id)) {
          const n = tokens(object(r.data.context)[field === "context_tokens" ? "tokens" : "window"]);
          if (n !== undefined)
            samples.push({ at: BigInt(r.timestamp), value: n });
        }
        if (field === "context_tokens")
          for (const compact of slices.filter((s) => s.session === session.id && s.attrs.kind === "compaction" && s.name !== "precompute")) {
            const before = tokens(compact.attrs.pre_tokens), after = tokens(compact.attrs.post_tokens);
            if (before !== undefined)
              samples.push({ at: compact.start, value: before });
            if (after !== undefined)
              samples.push({ at: compact.end, value: after });
          }
      }
      counters.push({ session: session.id, name, unit: "tokens", ...!cumulative ? { axis: "llm.context.tokens" } : {}, samples });
    }
    if (!session.attrs.parent_session) {
      const rootPrefix = `${session.id}/`;
      const costReadings = events.filter((r) => text(r.data.session_id) === session.id && !r.data.agent_id).map((r) => ({
        at: BigInt(r.timestamp),
        event: text(r.data.event),
        phase: text(r.data.phase),
        total: value(r.data.session_cost_usd) ?? value(object(r.data.context).session_cost_usd)
      })).filter((r) => r.total !== undefined);
      if (costReadings.length > 0) {
        const familyWork = slices.filter((s) => (s.session === session.id || s.session.startsWith(rootPrefix)) && ["assistant-message", "compaction"].includes(text(s.attrs.kind)) && s.end !== undefined && s.attrs.incomplete !== true).sort((a, b) => compareTime(a.end, b.end));
        const firstSessionReading = costReadings.find((r) => r.event === "session" && r.phase === "begin");
        let prevTotal = firstSessionReading ? firstSessionReading.total : 0;
        const startTotal = prevTotal;
        const costSamples = [];
        for (const reading of costReadings) {
          if (reading === firstSessionReading)
            continue;
          if (reading.total < prevTotal)
            continue;
          const delta = Number((reading.total - prevTotal).toFixed(9));
          prevTotal = reading.total;
          const cumulative = Number((reading.total - startTotal).toFixed(9));
          if (delta > 0) {
            const target = findLast(familyWork, (s) => s.end <= reading.at && s.attrs.cost_usd === undefined);
            if (target)
              target.attrs.cost_usd = delta;
          }
          if (costSamples.length === 0 || costSamples.at(-1).value !== cumulative) {
            costSamples.push({ at: reading.at, value: cumulative });
          }
        }
        if (costSamples.length > 0) {
          counters.push({ session: session.id, name: "Cost (USD)", unit: "USD", double: true, samples: costSamples });
        }
      }
    }
  }
  for (const r of events.filter((r) => r.data.event === "thread_work")) {
    const duration = typeof r.data.duration_ms === "number" && Number.isFinite(r.data.duration_ms) ? r.data.duration_ms : undefined;
    if (duration === undefined || duration < 0)
      continue;
    const start = BigInt(r.timestamp);
    const attrs = { kind: "thread-work" };
    if (typeof r.data.tool === "string")
      attrs.tool = r.data.tool;
    if (typeof r.data.call_id === "string")
      attrs.call_id = r.data.call_id;
    slices.push({
      id: `thread:${scope(r.data)}:${r.data.id}`,
      session: scope(r.data),
      track: "Main thread",
      name: text(r.data.name) || "harness-work",
      start,
      end: start + ms(duration),
      attrs,
      flows: [],
      onMainThread: true
    });
  }
  const pid = tokens(identity.data.pid);
  const trace = writeTrace({
    capture,
    pid,
    machineId: tokens(identity.data.machineId) ?? 0,
    processName: "claude",
    processLabel: "Claude Code",
    category: "claude",
    mainThread: pid > 0 ? { tid: pid, name: "claude" } : undefined,
    sessions: [...sessions.values()],
    slices,
    counters,
    clocks: rows.filter((r) => r.source === "clock_snapshot").map((r) => ({ realtimeNs: BigInt(text(r.data.realtimeNs)), boottimeNs: BigInt(text(r.data.boottimeNs)) }))
  });
  return { trace, summary: {
    source: "claude-mod",
    sessions: sessions.size,
    responses: responses.length,
    tools: tools.size,
    measuredResponses: responses.filter((s) => !s.attrs.incomplete).length,
    incompleteOperations: slices.filter((s) => s.attrs.incomplete && ["prompt", "assistant-message", "tool-execution", "compaction"].includes(text(s.attrs.kind))).length,
    measuredTools: [...tools.values()].filter((t) => !t.attrs.incomplete).length,
    compactions: slices.filter((s) => s.attrs.kind === "compaction").length,
    inputTokens: slices.reduce((n, s) => n + (tokens(s.attrs.input_tokens) ?? 0), 0),
    outputTokens: slices.reduce((n, s) => n + (tokens(s.attrs.output_tokens) ?? 0), 0)
  } };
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

// packages/claude-tracing/direct-journal.ts
function initializeDirectCapture(path, pid = process.ppid) {
  const captureId = randomUUID();
  if (path !== undefined && (!path.trim() || !path.endsWith(".pftrace") || path.includes("\x00")))
    throw new Error("output_path must name a .pftrace file.");
  const output = resolve(path ?? join2("agentprof-traces", `claude-${new Date().toISOString().replace(/[:.]/g, "-")}-${captureId.slice(0, 8)}.pftrace`));
  const directory = `${output}.capture`;
  if (existsSync2(output))
    throw new Error(`Output already exists: ${output}`);
  mkdirSync2(dirname2(output), { recursive: true });
  mkdirSync2(directory, { mode: 448 });
  const clocks = captureClockReadings();
  const machineId = currentMachineIdentity().id;
  const metadata = { output, directory, pid, captureId };
  const rows = [
    { source: "process_start", timestamp: String(clocks.realtimeNs), data: { ...metadata, machineId } },
    { source: "clock_snapshot", timestamp: String(clocks.realtimeNs), data: Object.fromEntries(Object.entries(clocks).map(([k, v]) => [k, String(v)])) }
  ];
  writeFileSync2(join2(directory, "metadata.json"), JSON.stringify(rows), { flag: "wx", mode: 384 });
  startDetachedSystemTraceSync(directory, { machineId, targetPid: pid });
  return metadata;
}
function readDirectCapture(directory) {
  const metadata = JSON.parse(readFileSync5(join2(directory, "metadata.json"), "utf8"));
  if (!Array.isArray(metadata) || !metadata.every((row) => row && typeof row === "object" && typeof row.source === "string" && typeof row.timestamp === "string" && row.data && typeof row.data === "object" && !Array.isArray(row.data)))
    throw new Error("Invalid Claude capture metadata");
  const rows = metadata;
  for (const file of readdirSync(directory).filter((p) => /^events-\d+\.jsonl$/.test(p)).sort()) {
    const { rows: valid, corruptRecords } = parseObservationJournal(readFileSync5(join2(directory, file), "utf8"));
    rows.push(...valid);
    if (corruptRecords)
      rows.push({
        source: "recovery",
        timestamp: rows.at(-1).timestamp,
        data: { incomplete_chunk: file, corrupt_records: corruptRecords }
      });
  }
  return rows;
}
function finishDirectCapture(directory) {
  const rows = readDirectCapture(directory), identity = rows.find((r) => r.source === "process_start");
  const expected = resolve(directory);
  if (!expected.endsWith(".pftrace.capture") || !identity || typeof identity.data.output !== "string" || !isAbsolute(identity.data.output) || resolve(identity.data.output) !== expected.slice(0, -".capture".length) || typeof identity.data.directory !== "string" || resolve(identity.data.directory) !== expected || typeof identity.data.captureId !== "string" || !identity.data.captureId)
    throw new Error("Invalid Claude capture identity or output path");
  const output = identity.data.output, captureId = identity.data.captureId;
  const result = convertDirectObservations(rows);
  const corruptRecords = rows.filter((r) => r.source === "recovery").reduce((sum, r) => sum + Number(r.data.corrupt_records ?? 0), 0);
  const ownership = join2(directory, "published");
  const owned = existsSync2(ownership) ? JSON.parse(readFileSync5(ownership, "utf8")) : undefined;
  const replace = existsSync2(output);
  if (replace) {
    const current = statSync2(output);
    if (![owned, owned?.previous].some((marker) => marker?.captureId === captureId && marker.ino === current.ino && marker.dev === current.dev && marker.mtimeMs === current.mtimeMs))
      throw new Error(`Output already exists: ${output}`);
  }
  const temp = join2(directory, "recording.tmp");
  writeFileSync2(temp, result.trace, { mode: 384 });
  const published = statSync2(temp);
  const marker = { captureId, ino: published.ino, dev: published.dev, mtimeMs: published.mtimeMs };
  writeFileSync2(`${ownership}.tmp`, JSON.stringify({ ...marker, previous: owned }), { mode: 384 });
  renameSync(`${ownership}.tmp`, ownership);
  if (replace)
    renameSync(temp, output);
  else {
    linkSync2(temp, output);
    unlinkSync2(temp);
  }
  writeFileSync2(`${ownership}.tmp`, JSON.stringify(marker), { mode: 384 });
  renameSync(`${ownership}.tmp`, ownership);
  if (existsSync2(join2(directory, "error.txt")))
    unlinkSync2(join2(directory, "error.txt"));
  const sysResult = stopDetachedSystemTraceSync(directory, companionSystemTracePath(output));
  const summary = {
    output,
    ...result.summary,
    corruptRecords,
    ...sysResult?.saved && sysResult.path ? { systemTracePath: sysResult.path } : {},
    ...sysResult?.warning ? { systemTraceWarning: sysResult.warning } : {}
  };
  writeFileSync2(join2(directory, "summary.json"), JSON.stringify(summary, null, 2) + `
`, { mode: 384 });
  return summary;
}

// packages/agent-tracing/drive.ts
import { createHash, randomBytes as randomBytes2, randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync3, mkdirSync as mkdirSync3, readFileSync as readFileSync6, renameSync as renameSync2, rmSync as rmSync2, writeFileSync as writeFileSync3 } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { basename, dirname as dirname3, join as join3 } from "node:path";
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
    return join3(xdg, "agentprof", "drive.json");
  const home = env.HOME?.trim() || homedir();
  return join3(home, ".config", "agentprof", "drive.json");
}
function readDriveConfig(env = process.env) {
  const file = driveConfigPath(env);
  if (!existsSync3(file))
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
  const dir = dirname3(file);
  mkdirSync3(dir, { recursive: true, mode: 448 });
  const clean = { version: 1 };
  for (const [key, value] of Object.entries(config)) {
    if (key !== "version" && value !== undefined)
      clean[key] = value;
  }
  const tmp = `${file}.${randomUUID2()}.tmp`;
  try {
    writeFileSync3(tmp, JSON.stringify(clean, null, 2) + `
`, { mode: 384, flag: "wx" });
    renameSync2(tmp, file);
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
  if (!existsSync3(tracePath)) {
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

// packages/claude-tracing/direct-writer.ts
import { spawn as spawn2 } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync as readFileSync7, writeFileSync as writeFileSync4 } from "node:fs";
import { join as join4 } from "node:path";
var [command, path] = process.argv.slice(2);
try {
  if (!["init", "finish", "finalize", "worker", "drive-status", "drive-dismiss"].includes(command ?? "") || ["finish", "finalize", "worker"].includes(command ?? "") && !path)
    throw new Error("Usage: direct-writer.mjs init [OUTPUT] | finish CAPTURE_DIRECTORY | drive-status | drive-dismiss");
  if (command === "drive-status") {
    console.log(JSON.stringify({ text: formatDriveStatus(readDriveConfig(), driveConfigPath()) }));
  } else if (command === "drive-dismiss") {
    const file = dismissDriveSetup();
    console.log(JSON.stringify({ dismissed: true, text: `Google Drive startup hint hidden (${file}).` }));
  } else if (command === "finalize" || command === "finish") {
    const child = spawn2(process.execPath, [fileURLToPath(import.meta.url), "worker", path], { detached: true, windowsHide: true, stdio: "ignore" });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    if (command === "finalize") {
      child.unref();
      console.log(JSON.stringify({ saving: true }));
    } else {
      const code = await new Promise((resolve) => child.once("exit", resolve));
      if (code !== 0)
        throw new Error(readFileSync7(join4(path, "error.txt"), "utf8").trim());
      console.log(readFileSync7(join4(path, "summary.json"), "utf8"));
    }
  } else if (command === "init") {
    console.log(JSON.stringify(initializeDirectCapture(path)));
  } else {
    const summary = finishDirectCapture(path);
    const upload = await autoUploadTrace(summary.output);
    const finalSummary = {
      ...summary,
      ...upload.uploaded && upload.link ? { driveLink: upload.link, driveFileId: upload.fileId } : {},
      ...upload.warning ? { driveWarning: upload.warning } : {}
    };
    if (upload.uploaded || upload.warning) {
      writeFileSync4(join4(path, "summary.json"), JSON.stringify(finalSummary, null, 2) + `
`, { mode: 384 });
    }
    console.log(JSON.stringify(finalSummary));
  }
} catch (error) {
  if (command === "worker" && path) {
    try {
      writeFileSync4(join4(path, "error.txt"), String(error) + `
`, { mode: 384 });
    } catch {}
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// packages/muse-tracing/main.ts
import { spawnSync } from "node:child_process";
import { readFileSync as readFileSync6 } from "node:fs";
import { mkdir as mkdir3 } from "node:fs/promises";
import { dirname as dirname4, resolve as resolve2, join as join4 } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface as createInterface2 } from "node:readline";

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

// packages/muse-tracing/record.ts
import { spawn as spawn2, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { mkdir as mkdir2, mkdtemp as mkdtemp2, readFile as readFile2, writeFile as writeFile2, rename, rm as rm3, link as link2, readlink, realpath, stat as stat2, open as open2 } from "node:fs/promises";
import { dirname as dirname3, join as join3, resolve, isAbsolute, sep } from "node:path";
import { homedir as homedir2, tmpdir as tmpdir2 } from "node:os";
import { randomUUID as randomUUID2 } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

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
  readFileSync as readFileSync3,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { lstat as lstat2, mkdir, mkdtemp, readFile, rm as rm2, stat, writeFile } from "node:fs/promises";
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
async function stopDetachedSystemTrace(stateDir, outputPath, timeoutMs = 5000) {
  const stateFile = join(stateDir, DETACHED_STATE_FILE);
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, "utf8"));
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
    const rawStat = await stat(state.rawPath).catch(() => null);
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

// packages/pi-tracing/extensions/pi-tracing/annotations.ts
var MAX_TOOL_OUTPUT_CHARS = 65536;
function toolOutputLimit(setting = process.env.AGENTPROF_TOOL_OUTPUT_CHARS) {
  const value = setting?.trim() ?? "";
  return /^\d+$/.test(value) ? Math.min(Number(value), MAX_TOOL_OUTPUT_CHARS) : 0;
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

// packages/muse-tracing/native.ts
var object = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var string = (v) => typeof v === "string" ? v : "";
var controlPrompt = (text) => /^(?:\/)?tracing (?:start(?:[ \t]+[^\r\n]+)?|stop|status|drive(?:[ \t]+(?:status|dismiss))?)$/.test(text.trim());
var integer = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
var validSession = (id) => /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(id);
var fields = {
  metadata: ["model_id", "provider_id", "build"],
  run_model: ["model_id", "provider_id", "profile_id"],
  session_end: ["exit_reason"],
  started: ["prompt", "task_id"],
  terminal: ["terminal", "reason", "duration_ms"],
  model_input_trace_recorded: ["schema_version", "model_step", "scope"],
  assistant_message_committed: ["message_id"],
  model_completed: ["duration_ms", "model", "usage", "finish_reason", "response_id", "request_id", "trace_id"],
  model_response_created: ["response_id", "request_id", "trace_id"],
  assistant_tool_calls_committed: ["tool_calls"],
  tool_result_batch_committed: ["results"],
  tool_batch_effect: ["call_id", "task_id", "tool_name", "kind", "outcome"],
  proposed: ["task_kind"],
  side_effect_intent: ["operation", "idempotency_key", "parent_task_id"],
  failed: ["reason", "error"],
  cancelled: ["reason"],
  completed: [],
  task_stream_linked: ["task_id", "display"]
};
function readExport(raw, id, captureContents = true) {
  const doc = object(raw);
  if (doc.export_schema_version !== 1 || !Array.isArray(doc.events))
    throw new Error("Unsupported Muse session export. Expected export_schema_version 1.");
  if (!doc.sessions?.some((s) => s.session_id === id && !s.is_copied_context))
    throw new Error(`Export does not contain session ${id}`);
  const records = [], seen = new Set;
  const outputLimit = toolOutputLimit();
  const diagnostics = {
    gaps: 0,
    omitted_live_only: 0,
    unparseable_lines: integer(doc.diagnostics?.unparseable_lines) ?? 0,
    unknown_payload_kinds: integer(doc.diagnostics?.unknown_payload_kinds) ?? 0
  };
  const consume = (envelope) => {
    if (envelope.stream?.id !== id || seen.has(envelope.id))
      return;
    seen.add(envelope.id);
    const us = integer(envelope.recorded_at);
    if (us === undefined)
      return;
    const p = object(envelope.payload), family = string(p.kind) || string(envelope.payload_type);
    const inner = object(p.event ?? p.record ?? p), kind = family === "tool_batch_effect" ? family : string(inner.kind) || family;
    const keys = fields[kind];
    const child = validSession(string(inner.child_session_id)) ? string(inner.child_session_id) : "";
    if (!keys && !child)
      return;
    const data = Object.fromEntries((keys ?? []).filter((k) => inner[k] !== undefined && (captureContents || k !== "tool_calls")).map((k) => [k, inner[k]]));
    if (kind === "started" && family === "run" && !captureContents) {
      const prompt = string(inner.prompt);
      data.prompt_length = prompt.length;
      data.control_prompt = controlPrompt(prompt);
      delete data.prompt;
    }
    if (!captureContents) {
      delete data.reason;
      delete data.error;
      if (kind === "tool_batch_effect" && data.outcome)
        data.outcome = { kind: string(data.outcome.kind) };
    }
    if (kind === "assistant_tool_calls_committed" && !captureContents)
      data.tool_calls = (inner.tool_calls ?? []).map((call) => ({
        call_id: string(call.call_id),
        name: string(call.name),
        ...typeof call.args === "string" ? { args_chars: call.args.length } : {}
      }));
    if (kind === "assistant_message_committed") {
      const chars = string(inner.text).length;
      data.context_chars = chars;
      data.context_tokens = estimateContextTokens(chars);
    }
    if (kind === "model_input_trace_recorded" && inner.schema_version === 2 && inner.scope === "full_request") {
      const b = object(inner.bounded);
      data.aggregates = (Array.isArray(b.aggregates) ? b.aggregates : []).map((raw) => {
        const a = object(raw);
        return {
          bytes: integer(a.byte_count),
          lane: string(a.logical_lane?.value),
          destination: string(a.provider_wire_destination?.value),
          source: string(a.source?.value)
        };
      });
      data.omitted_bytes = integer(b.omitted_aggregate_lane_bytes) ?? 0;
      data.omitted_groups = integer(b.omitted_aggregate_group_count) ?? 0;
    }
    if (kind === "tool_result_batch_committed")
      data.results = (inner.results ?? []).map((result) => {
        let outcome = {};
        if (captureContents)
          try {
            outcome = object(JSON.parse(result.text));
          } catch {}
        const value = object(outcome);
        const chars = string(result.text).length;
        return {
          call_id: string(result.tool_call_id),
          context_chars: chars,
          context_tokens: estimateContextTokens(chars),
          ...captureContents && outputLimit > 0 && typeof result.text === "string" ? { output: result.text.slice(0, outputLimit + 1) } : {},
          ...Number.isSafeInteger(value.exit_code) && typeof value.terminal_status === "string" ? { exit_code: value.exit_code, terminal_status: value.terminal_status } : {}
        };
      });
    if (child)
      Object.assign(data, {
        child_session_id: child,
        child_session_log_path: string(inner.child_session_log_path),
        role: string(inner.reminder_agent_id) || string(inner.agent_type) || "subagent"
      });
    records.push({
      id: string(envelope.id),
      at: (BigInt(us) * 1000n).toString(),
      family,
      run: string(p.run_id),
      task: string(p.task_id ?? inner.task_id),
      kind,
      data
    });
  };
  for (const e of doc.events) {
    if (e.kind === "record")
      consume(e.envelope);
    else if (e.kind === "retained_frame") {
      for (const child of e.envelope?.children ?? []) {
        try {
          consume(JSON.parse(child.record_json));
        } catch {
          diagnostics.unparseable_lines++;
        }
      }
    } else if (e.kind === "gap" && (!e.stream?.id || e.stream.id === id)) {
      diagnostics[e.marker === "omitted_live_only" ? "omitted_live_only" : "gaps"]++;
    }
  }
  records.sort((a, b) => BigInt(a.at) < BigInt(b.at) ? -1 : BigInt(a.at) > BigInt(b.at) ? 1 : 0);
  return { id, records, diagnostics, missingChildren: [] };
}

// packages/muse-tracing/convert.ts
var min = (a, b) => a < b ? a : b;
var max = (a, b) => a > b ? a : b;
var controlTool = (text) => /(?:^|[._:/-])tracing_(start|stop|status)$/.test(text);
function convert(capture, native) {
  const first = BigInt(capture.start), last = BigInt(capture.end);
  const captureContents = capture.capture_contents !== false;
  if (last < first)
    throw new Error("Recording end precedes start");
  const sessions = [], slices = [], counters = [];
  const inputs = new Map, delegates = [];
  const add = (session, id, track, name, start, end, attrs) => {
    if (start > last || (end ?? start) < first)
      return;
    const partial = start < first || end !== undefined && end > last;
    const s = {
      session,
      id: `${session}:${id}`,
      track,
      name,
      start: max(first, start),
      ...end !== undefined ? { end: min(last, max(start, end)) } : {},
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
  for (const source of native) {
    const { records, id } = source;
    if (!records.some((r) => BigInt(r.at) >= first && BigInt(r.at) <= last) && id !== capture.session)
      continue;
    const metadata = records.find((r) => r.kind === "metadata")?.data ?? {};
    const start = id === capture.session ? first : max(first, BigInt(records[0]?.at ?? capture.start));
    const end = id === capture.session ? last : min(last, BigInt(records.at(-1)?.at ?? capture.end));
    const session = { id, start, end: max(start, end), attrs: {
      harness: "muse",
      recorder_version: "muse-plugin-1",
      timing: "native-export",
      model: string(metadata.model_id),
      provider: string(metadata.provider_id),
      harness_version: string(metadata.build?.semver),
      ...source.parent ? { parent_session: source.parent, child_role: source.role ?? "subagent" } : {},
      ...capture.incomplete || source.diagnostics.gaps || source.diagnostics.unparseable_lines ? { incomplete: true } : {},
      export_gaps: source.diagnostics.gaps ?? 0,
      omitted_live_only: source.diagnostics.omitted_live_only ?? 0,
      unavailable_child_sessions: source.missingChildren.length
    } };
    sessions.push(session);
    const prompts = new Map, calls = new Map, tools = new Map;
    const tasks = new Map;
    const emittedTasks = new Set;
    const results = new Map;
    const configuration = (at, model) => {
      const hook = findLast(capture.hooks, (h) => h.session === id && h.event === "PreLLMCall" && BigInt(h.at) <= at);
      const run = findLast(records, (r) => r.kind === "run_model" && BigInt(r.at) <= at);
      const name = model || hook?.model || string(run?.data.model_id) || string(session.attrs.model);
      const provider = hook?.provider || string(run?.data.provider_id) || string(session.attrs.provider);
      const limit = capture.catalog.find((m) => m.model === name && m.provider === provider)?.context;
      return { model: name, provider, ...hook?.effort ? { effort: hook.effort } : {}, ...limit ? { context_window_tokens: limit } : {} };
    };
    Object.assign(session.attrs, configuration(start));
    const contextTracker = new ContextTracker;
    let contextItems = [];
    const compactEnds = capture.hooks.filter((h) => h.session === id && h.event === "PostCompact").map((h) => BigInt(h.at)).sort(compareTime);
    let compactIndex = 0;
    let requestContext;
    for (const r of records) {
      const d = r.data, at = BigInt(r.at);
      if (r.family === "run" && r.kind === "started" && d.control_prompt !== true && !controlPrompt(string(d.prompt))) {
        const terminal = records.find((n) => n.run === r.run && n.family === "run" && n.kind === "terminal" && BigInt(n.at) >= at);
        const p = add(id, r.id, "Turns", "prompt", at, terminal ? BigInt(terminal.at) : last, {
          kind: "prompt",
          turn_id: r.run,
          ...promptAnnotations(d.prompt, captureContents),
          ...integer(d.prompt_length) !== undefined ? { length: d.prompt_length } : {},
          ...!terminal ? { incomplete: true } : {},
          ...terminal?.data.terminal && terminal.data.terminal !== "completed" ? { outcome: string(terminal.data.terminal) } : {}
        });
        if (p) {
          prompts.set(r.run, p);
          const input = add(id, `${r.id}:input`, "Inputs", "prompt-input", at, undefined, { source: source.parent ? "agent" : "user" });
          edge(input, p);
          if (input && !inputs.has(id))
            inputs.set(id, input);
        }
      }
      if (r.kind === "assistant_tool_calls_committed")
        for (const call of d.tool_calls ?? [])
          calls.set(string(call.call_id), { ...call, at, run: r.run });
      if (r.kind === "tool_result_batch_committed")
        for (const result of d.results ?? [])
          results.set(result.call_id, result);
      if (r.family === "task") {
        const task = tasks.get(r.task) ?? { start: at, kind: "", run: r.run };
        tasks.set(r.task, task);
        if (r.kind === "proposed")
          task.kind = string(d.task_kind);
        if (r.kind === "side_effect_intent") {
          task.operation = string(d.operation);
          if (string(d.idempotency_key).startsWith("tool:"))
            task.call = string(d.idempotency_key).slice(5);
        }
        if (r.kind === "started")
          task.start = at;
        if (["completed", "failed", "cancelled"].includes(r.kind)) {
          task.end = at;
          task.error = r.kind !== "completed";
        }
      }
    }
    const responses = [];
    const pendingModelResponse = new Map;
    for (const r of records) {
      const d = r.data, at = BigInt(r.at);
      while (compactIndex < compactEnds.length && compactEnds[compactIndex] <= at) {
        contextItems = [];
        requestContext = undefined;
        contextTracker.reset();
        compactIndex++;
      }
      if (r.kind === "assistant_message_committed" && integer(d.context_tokens) !== undefined)
        contextItems.push({
          id: string(d.message_id) || r.id,
          category: "assistant",
          tokens: d.context_tokens,
          chars: d.context_chars,
          label: "Assistant history",
          source_kind: "response"
        });
      if (r.kind === "model_input_trace_recorded" && Array.isArray(d.aggregates)) {
        const categories = {};
        for (const a of d.aggregates) {
          const bytes = integer(a.bytes);
          if (bytes === undefined || !bytes)
            continue;
          const key = a.lane === "system_base" ? "system" : a.lane === "tool_result" ? "results" : a.lane === "tool_specs" ? "tools" : a.source === "current_user" ? "prompts" : a.lane === "history" && a.destination === "message.role:assistant" ? "assistant" : a.lane === "history" ? "messages" : "unattributed";
          categories[key] = (categories[key] ?? 0) + Math.ceil(bytes / 4);
        }
        if (integer(d.omitted_bytes))
          categories.unattributed = (categories.unattributed ?? 0) + Math.ceil(d.omitted_bytes / 4);
        requestContext = { at, items: [...contextItems], categories };
      }
      if (r.family === "run" && r.kind === "started" && d.control_prompt !== true && !controlPrompt(string(d.prompt))) {
        const chars = integer(d.prompt_length) ?? string(d.prompt).length;
        contextItems.push({ id: r.id, category: "prompts", chars, tokens: estimateContextTokens(chars), source_kind: "prompt", label: "User prompt" });
      }
      if (r.kind === "tool_result_batch_committed")
        for (const result of d.results ?? []) {
          const n = integer(result.context_tokens);
          if (n !== undefined)
            contextItems.push({
              id: `result:${result.call_id}`,
              category: "results",
              tokens: n,
              chars: integer(result.context_chars),
              source_id: string(result.call_id),
              source_kind: "tool",
              label: "Tool result"
            });
        }
      if (r.kind === "assistant_tool_calls_committed")
        for (const call of d.tool_calls ?? []) {
          const chars = captureContents ? typeof call.args === "string" ? call.args.length : JSON.stringify(call.args ?? {}).length : integer(call.args_chars);
          if (chars !== undefined)
            contextItems.push({
              id: `call:${call.call_id}`,
              category: "assistant",
              chars,
              tokens: estimateContextTokens(chars),
              source_kind: "tool",
              source_id: string(call.call_id),
              label: "Tool arguments"
            });
        }
      if (r.kind === "model_response_created") {
        const entry = pendingModelResponse.get(r.run) ?? {};
        for (const field of ["response_id", "request_id", "trace_id"]) {
          const id = string(d[field]).trim();
          if (id && id.length <= 200)
            entry[field] = id;
        }
        pendingModelResponse.set(r.run, entry);
      }
      if (r.kind === "model_completed") {
        const duration = integer(d.duration_ms), begin = duration !== undefined ? at - BigInt(duration) * 1000000n : at;
        const compaction = capture.hooks.some((h) => h.session === id && h.event === "PreCompact" && BigInt(h.at) <= begin && at <= BigInt(capture.hooks.find((n) => n.session === id && n.event === "PostCompact" && BigInt(n.at) >= BigInt(h.at))?.at ?? capture.end));
        const pending = pendingModelResponse.get(r.run);
        pendingModelResponse.delete(r.run);
        const attrs = {
          kind: compaction ? "compaction-response" : "assistant-message",
          ...configuration(at, string(d.model)),
          timing: duration === undefined ? "unmeasured" : "native-duration",
          stop_reason: string(d.finish_reason)
        };
        for (const field of ["response_id", "request_id", "trace_id"]) {
          const id = string(d[field]).trim() || pending?.[field];
          if (id && id.length <= 200)
            attrs[field] = id;
        }
        const usage = object(d.usage);
        if (begin >= first && at <= last) {
          for (const key of ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens"]) {
            const value = integer(usage[key]);
            if (value !== undefined)
              attrs[key] = value;
          }
          if (attrs.cache_read_tokens === undefined && integer(usage.cached_tokens) !== undefined)
            attrs.cache_read_tokens = usage.cached_tokens;
          if (typeof attrs.input_tokens === "number") {
            attrs.prompt_tokens = attrs.input_tokens;
            attrs.context_tokens = attrs.input_tokens;
            attrs.context_source = "reported-input";
          }
        }
        if (duration === undefined)
          attrs.incomplete = true;
        const response = add(id, r.id, compaction ? "Compaction responses" : "Responses", "response", begin, at, attrs);
        if (response) {
          responses.push(response);
          edge(prompts.get(r.run), response);
          if (!compaction && (requestContext || contextItems.length)) {
            const snapshot = contextTracker.snapshot(requestContext?.items ?? contextItems, {
              stage: requestContext ? "request-input" : "transcript-observed",
              basis: requestContext ? "native-bytes/4" : "chars/4",
              ...requestContext ? { categories: requestContext.categories, item_stage: "transcript-observed", reported_tokens: integer(attrs.context_tokens) } : {},
              coverage: "partial",
              model: string(attrs.model),
              window_tokens: integer(attrs.context_window_tokens)
            });
            attachContext(response, snapshot, counters, requestContext ? max(response.start, requestContext.at) : at);
          }
          if (!compaction)
            add(id, `${r.id}:turn`, "Steps", "step", begin, at, { kind: "turn" });
        }
        requestContext = undefined;
      }
      if (r.kind === "tool_batch_effect" && d.kind === "started") {
        emittedTasks.add(string(d.task_id));
        const call = calls.get(string(d.call_id)), name = string(d.tool_name) || string(call?.name) || "tool";
        if (controlTool(name))
          continue;
        const terminal = records.find((n) => n.kind === "tool_batch_effect" && n.data.kind === "terminal" && n.data.call_id === d.call_id);
        const outcome = object(terminal?.data.outcome), task = tasks.get(string(d.task_id));
        const result = ["bash", "bash_input"].includes(name) ? results.get(string(d.call_id)) : undefined;
        const incomplete = !terminal, failed = task?.error || terminal && outcome.kind !== "completed" || result?.exit_code !== undefined && result.exit_code !== 0;
        let args = captureContents ? call?.args : undefined;
        if (captureContents)
          try {
            if (typeof args === "string")
              args = JSON.parse(args);
          } catch {}
        const tool = add(id, r.id, "Tools", name, task?.start ?? at, terminal ? BigInt(terminal.at) : last, {
          kind: "tool-execution",
          name,
          call_id: string(d.call_id),
          ...captureContents ? toolArgumentAnnotations(args, true) : {},
          ...captureContents && typeof object(args).description === "string" ? { intent: string(object(args).description).slice(0, 1024) } : {},
          ...result?.exit_code !== undefined ? { exit_code: result.exit_code, outcome: result.terminal_status } : {},
          ...incomplete ? { incomplete: true } : { is_error: Boolean(failed) },
          ...!result && outcome.kind ? { outcome: string(outcome.kind) } : {},
          ...toolOutputAnnotations(results.get(string(d.call_id))?.output, captureContents)
        });
        if (tool) {
          tools.set(string(d.call_id), tool);
          edge(findLast(responses, (s) => s.end <= tool.start), tool);
        }
      }
      if (d.child_session_id && at <= last) {
        const task = tasks.get(r.task);
        const s = add(id, r.id, "Delegates", "delegate", task?.start ?? at, task?.end ?? last, { kind: "child-operation", child_session: string(d.child_session_id), role: string(d.role), ...!task?.end ? { incomplete: true } : {} });
        if (s) {
          delegates.push({ slice: s, child: string(d.child_session_id) });
          edge(prompts.get(r.run), s);
        }
      }
    }
    for (const [key, task] of tasks)
      if (task.kind.startsWith("tool.") && !emittedTasks.has(key)) {
        const name = task.kind.slice(5);
        if (controlTool(name))
          continue;
        const candidates = [...calls.values()].filter((c) => c.name === name && c.run === task.run && c.at <= task.start && !tools.has(c.call_id));
        const call = task.call ? calls.get(task.call) : candidates.length === 1 ? candidates[0] : undefined;
        let args = captureContents ? call?.args : undefined;
        if (captureContents)
          try {
            if (typeof args === "string")
              args = JSON.parse(args);
          } catch {}
        const tool = add(id, key, "Tools", name, task.start, task.end ?? last, {
          kind: "tool-execution",
          name,
          ...call ? {
            call_id: string(call.call_id),
            ...captureContents ? toolArgumentAnnotations(args, true) : {},
            ...toolOutputAnnotations(results.get(string(call.call_id))?.output, captureContents)
          } : {},
          ...task.end ? { is_error: Boolean(task.error) } : { incomplete: true }
        });
        if (tool) {
          if (call)
            tools.set(call.call_id, tool);
          edge(findLast(responses, (s) => s.end <= tool.start), tool);
        }
      }
    for (const [key, task] of tasks)
      if (task.kind.startsWith("model.") && !responses.some((r) => r.start >= task.start && r.start <= (task.end ?? last))) {
        add(id, key, "Requests", "request", task.start, task.end ?? last, { kind: "provider-request", incomplete: true, ...task.error ? { is_error: true } : {} });
      }
    for (const h of capture.hooks.filter((h) => h.session === id && h.event === "PreCompact")) {
      const end = capture.hooks.find((n) => n.session === id && n.event === "PostCompact" && BigInt(n.at) >= BigInt(h.at));
      add(id, `compact:${h.at}`, "Compaction", "compaction", BigInt(h.at), BigInt(end?.at ?? capture.end), { kind: "compaction", trigger: h.trigger ?? "unknown", ...!end ? { incomplete: true } : {} });
    }
    responses.sort((a, b) => compareTime(a.end, b.end));
    for (const [name, key, cumulative] of [
      ["Input tokens", "input_tokens", true],
      ["Output tokens", "output_tokens", true],
      ["Context size", "context_tokens", false],
      ["Context window", "context_window_tokens", false]
    ]) {
      let total = 0;
      const samples = responses.flatMap((s) => {
        const value = integer(s.attrs[key]);
        if (value === undefined)
          return [];
        total = cumulative ? total + value : value;
        return [{ at: s.end, value: total }];
      });
      counters.push({ session: id, name, unit: "tokens", ...!cumulative ? { axis: "llm.context.tokens" } : {}, samples });
    }
    const peak = Math.max(0, ...responses.map((r) => Number(r.attrs.context_tokens ?? 0)));
    if (responses.some((r) => r.attrs.context_tokens !== undefined))
      session.attrs.peak_context_tokens = peak;
    const configs = [];
    let previous = "";
    for (const r of responses) {
      const attrs = {
        kind: "configuration",
        harness: "muse",
        model: r.attrs.model,
        provider: r.attrs.provider,
        ...r.attrs.effort ? { effort: r.attrs.effort } : {},
        ...r.attrs.context_window_tokens ? { context_window_tokens: r.attrs.context_window_tokens } : {}
      };
      const text = JSON.stringify(attrs);
      if (text === previous)
        continue;
      previous = text;
      if (configs.length > 0)
        configs.at(-1).end = r.start;
      configs.push({ id: `${r.id}:configuration`, start: r.start, end: session.end, attrs });
    }
    if (configs.length === 1) {
      for (const key of ["model", "provider", "effort", "context_window_tokens"]) {
        if (session.attrs[key] === undefined && configs[0].attrs[key] !== undefined)
          session.attrs[key] = configs[0].attrs[key];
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
    processName: "muse",
    processLabel: "Muse Code",
    category: "muse",
    mainThread: capture.pid > 0 ? { tid: capture.pid, name: "muse" } : undefined,
    sessions,
    slices,
    counters,
    clocks: capture.clocks.map((c) => ({ realtimeNs: BigInt(c.realtimeNs), boottimeNs: BigInt(c.boottimeNs) }))
  });
  const messages = slices.filter((s) => s.attrs.kind === "assistant-message");
  return { trace, summary: {
    sessions: sessions.length,
    responses: messages.length,
    tools: slices.filter((s) => s.attrs.kind === "tool-execution").length,
    inputTokens: messages.reduce((n, s) => n + Number(s.attrs.input_tokens ?? 0), 0),
    outputTokens: messages.reduce((n, s) => n + Number(s.attrs.output_tokens ?? 0), 0),
    unavailableChildren: native.reduce((n, s) => n + s.missingChildren.length, 0)
  } };
}

// packages/agent-tracing/drive.ts
import { createHash, randomBytes as randomBytes2, randomUUID } from "node:crypto";
import { existsSync as existsSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync5, renameSync, rmSync as rmSync2, writeFileSync as writeFileSync2 } from "node:fs";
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
    const parsed = JSON.parse(readFileSync5(file, "utf8"));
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
  const bytes = readFileSync5(filePath);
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

// packages/muse-tracing/record.ts
var execute = promisify(execFile);
var now = () => (BigInt(Date.now()) * 1000000n).toString();
var dataDirectory = () => process.env.MUSE_PLUGIN_DATA_DIR ?? join3(process.env.XDG_DATA_HOME ?? join3(homedir2(), ".local/share"), "muse/plugins/data/agentprof");
var clock = () => {
  const c = captureClockReadings();
  return { realtimeNs: c.realtimeNs.toString(), boottimeNs: c.boottimeNs.toString() };
};
async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID2()}.tmp`;
  try {
    await writeFile2(temporary, JSON.stringify(value), { mode: 384, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm3(temporary, { force: true });
  }
}
async function readJson(path) {
  try {
    return JSON.parse(await readFile2(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT")
      return;
    throw e;
  }
}
function statePath(data, id) {
  if (!validSession(id))
    throw new Error("Muse did not supply a valid session identity");
  return join3(data, "sessions", `${id}.json`);
}
async function locked(data, id, fn) {
  const path = statePath(data, id), lock = `${path}.lock`;
  await mkdir2(dirname3(path), { recursive: true, mode: 448 });
  const deadline = Date.now() + 60000;
  while (true) {
    try {
      await mkdir2(lock, { mode: 448 });
      break;
    } catch (e) {
      if (e.code !== "EEXIST")
        throw e;
      try {
        if (Date.now() - (await stat2(lock)).mtimeMs > 120000) {
          await rm3(lock, { recursive: true, force: true });
          continue;
        }
      } catch (error) {
        if (error.code === "ENOENT")
          continue;
        throw error;
      }
      if (Date.now() >= deadline)
        throw new Error("Recording is busy. Retry shortly.");
      await delay(50);
    }
  }
  try {
    return await fn(path);
  } finally {
    await rm3(lock, { recursive: true, force: true });
  }
}
function nativeEnv(data) {
  return { ...process.env, MUSE_NO_AUTO_UPDATE: "1", XDG_DATA_HOME: resolve(data, "../../../..") };
}
async function catalog(binary = "muse", data = dataDirectory()) {
  const host = spawn2(binary, ["serve"], { env: nativeEnv(data), stdio: ["pipe", "pipe", "pipe"] });
  host.stderr.resume();
  let serial = 0;
  const pending = new Map;
  const fail = (e) => {
    for (const p of pending.values())
      p.reject(e);
    pending.clear();
  };
  host.once("error", fail);
  host.once("exit", () => fail(new Error("Muse catalog host exited")));
  const lines = createInterface({ input: host.stdout });
  lines.on("line", (line) => {
    try {
      const m = JSON.parse(line), p = pending.get(m.id);
      if (p) {
        pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      }
    } catch {}
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    host.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + `
`);
  });
  const timer = setTimeout(() => {
    fail(new Error("Timed out reading Muse model catalog"));
    host.kill();
  }, 1e4);
  try {
    await send("initialize", { clientInfo: { name: "agentprof", version: "0.2.0" } });
    host.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + `
`);
    const result = await send("model/list");
    return (result.models ?? []).filter((m) => integer(m.contextLimit)).map((m) => ({ model: string(m.modelId), provider: string(m.providerId), context: m.contextLimit }));
  } finally {
    clearTimeout(timer);
    lines.close();
    host.stdin.end();
    host.kill();
  }
}
async function exportSessions(recording, data) {
  const result = [], seen = new Set, deadline = Date.now() + 45000;
  const temporary = await mkdtemp2(join3(tmpdir2(), "agentprof-muse-export-"));
  const visit = async (id, parent, role, path) => {
    if (seen.has(id))
      return;
    if (seen.size >= 128 || Date.now() >= deadline) {
      if (parent)
        parent.missingChildren.push(id);
      return;
    }
    seen.add(id);
    try {
      const exported = join3(temporary, `${id}.json`);
      await execute(recording.binary, ["export", "--session", path || id, "--out", exported], {
        env: nativeEnv(data),
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        timeout: Math.max(1, Math.min(15000, deadline - Date.now()))
      });
      if ((await stat2(exported)).size > 256 * 1024 * 1024)
        throw new Error("Muse session export exceeds 256 MiB");
      const session = readExport(JSON.parse(await readFile2(exported, "utf8")), id, recording.capture.capture_contents !== false);
      await rm3(exported);
      const configuration = (await readJson(statePath(data, id)))?.configuration ?? [];
      for (const h of configuration)
        if (!recording.capture.hooks.some((n) => n.session === h.session && n.at === h.at))
          recording.capture.hooks.push(h);
      recording.capture.hooks.sort((a, b) => BigInt(a.at) < BigInt(b.at) ? -1 : BigInt(a.at) > BigInt(b.at) ? 1 : 0);
      if (parent) {
        session.parent = parent.id;
        session.role = role;
      }
      result.push(session);
      for (const r of session.records)
        if (r.data.child_session_id && BigInt(r.at) <= BigInt(recording.capture.end)) {
          const candidate = string(r.data.child_session_log_path), root = resolve(data, "../../../sessions");
          let parentLog = path;
          if (!parentLog && id[14] === "7") {
            const date = new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16)).toISOString().slice(0, 10).replaceAll("-", "/");
            parentLog = join3(root, date, id, "session.jsonl");
          }
          let childPath;
          if (candidate && (isAbsolute(candidate) || parentLog)) {
            try {
              const resolved = await realpath(resolve(parentLog ? dirname3(parentLog) : root, candidate));
              if (resolved.startsWith(await realpath(root) + sep))
                childPath = resolved;
            } catch {}
          }
          await visit(r.data.child_session_id, session, r.data.role, childPath);
        }
    } catch (e) {
      if (!parent)
        throw e;
      parent.missingChildren.push(id);
    }
  };
  try {
    await visit(recording.session);
    return result;
  } finally {
    await rm3(temporary, { recursive: true, force: true });
  }
}
async function control(data, id, action, output) {
  return locked(data, id, async (path) => {
    const record = await readJson(path);
    if (!record)
      throw new Error("No session hook received. Install and approve the Agent Profiler plugin, then start a new Muse session.");
    if (action === "start" && !record.capture) {
      const config = await readJson(join3(data, "config.json"));
      const ts = new Date().toISOString();
      const target = resolve(record.cwd, output ?? (process.env.AGENTPROF_TRACING_DIR?.trim() || undefined) ?? config?.output_directory ?? join3(record.cwd, "agentprof-traces"), ...output ? [] : [`muse-${id.replace(/[^A-Za-z0-9_-]+/g, "_")}-${ts.slice(0, 10).replace(/-/g, "")}-${ts.slice(11, 19).replace(/:/g, "")}-${randomUUID2().slice(0, 6)}.pftrace`]);
      if (!target.endsWith(".pftrace"))
        throw new Error("Output path must end in .pftrace");
      await mkdir2(dirname3(target), { recursive: true, mode: 448 });
      try {
        await stat2(target);
        throw new Error(`Output already exists: ${target}`);
      } catch (e) {
        if (e.code !== "ENOENT")
          throw e;
      }
      let models = [];
      const cached = await readJson(join3(data, "catalog.json"));
      if (cached && Date.now() - cached.at < 86400000)
        models = cached.models;
      else
        try {
          models = await catalog(record.binary, data);
          await atomicJson(join3(data, "catalog.json"), { at: Date.now(), models });
        } catch {}
      record.capture = {
        id: randomUUID2(),
        session: id,
        pid: record.pid,
        machineId: currentMachineIdentity().id,
        start: now(),
        end: now(),
        clocks: [clock()],
        catalog: models,
        hooks: [],
        capture_contents: config?.capture_contents !== false && captureContentsEnabled(process.env.AGENTPROF_CAPTURE_CONTENTS),
        processStartMarker: record.processStartMarker ?? processStartMarker(record.pid)
      };
      if (record.model)
        record.capture.hooks.push({
          at: record.capture.start,
          session: id,
          event: "PreLLMCall",
          model: record.model,
          provider: record.provider,
          effort: record.effort
        });
      record.output = target;
      record.saved = undefined;
      record.summary = undefined;
      record.stopping = false;
      record.watcher = undefined;
      record.watcherStartMarker = undefined;
      await atomicJson(path, record);
      startDetachedSystemTraceSync(join3(data, "systrace", id), {
        machineId: record.capture.machineId,
        targetPid: record.pid,
        cwd: record.cwd
      });
    } else if (["stop", "recover", "finish"].includes(action) && record.capture) {
      if (!record.stopping) {
        record.capture.end = now();
        record.capture.clocks.push(clock());
        record.stopping = true;
      }
      if (action === "recover")
        record.capture.incomplete = true;
      await atomicJson(path, record);
      const sessions = await exportSessions(record, data);
      if (action === "finish" && record.stopping) {
        const end = findLast(sessions[0]?.records, (r) => r.kind === "session_end");
        if (end && BigInt(end.at) >= BigInt(record.capture.start) && BigInt(end.at) <= BigInt(record.capture.end))
          record.capture.end = end.at;
        if (!end && !sameProcess(record.pid, record.capture.processStartMarker) || end?.data.exit_reason && end.data.exit_reason !== "clean")
          record.capture.incomplete = true;
      }
      const converted = convert(record.capture, sessions);
      const temporary = join3(dirname3(record.output), `.agentprof-${randomUUID2()}.tmp`);
      try {
        await writeFile2(temporary, converted.trace, { flag: "wx", mode: 384 });
        await link2(temporary, record.output);
      } finally {
        await rm3(temporary, { force: true });
      }
      const sysResult = await stopDetachedSystemTrace(join3(data, "systrace", id), companionSystemTracePath(record.output));
      const upload = await autoUploadTrace(record.output);
      record.saved = record.output;
      record.summary = {
        ...converted.summary,
        ...sysResult?.saved && sysResult.path ? { systemTracePath: sysResult.path } : {},
        ...sysResult?.warning ? { systemTraceWarning: sysResult.warning } : {},
        ...upload.uploaded && upload.link ? { driveLink: upload.link, driveFileId: upload.fileId } : {},
        ...upload.warning ? { driveWarning: upload.warning } : {}
      };
      record.capture = undefined;
      record.stopping = false;
      await atomicJson(path, record);
    } else if (!["start", "stop", "recover", "status", "finish"].includes(action))
      throw new Error("Unknown recording action");
    return {
      state: record.capture ? record.stopping ? "pending" : "recording" : record.saved ? "saved" : "idle",
      session_id: id,
      output_path: record.output ?? record.saved,
      ...record.summary ? { summary: record.summary } : {}
    };
  });
}
async function binaryForPid(pid) {
  if (process.platform === "linux")
    try {
      const executable = await readlink(`/proc/${pid}/exe`);
      if (/(?:^|\/)muse(?:-bin[^/]*)?$/.test(executable))
        return executable;
    } catch {}
  return "muse";
}
async function hook(data, payload, pid = process.ppid, onWatcherNeeded) {
  const id = string(payload.session_id), event = string(payload.hook_event_name), at = now();
  const marker = processStartMarker(pid);
  let missingWatcher = false;
  const command = string(payload.prompt).trim();
  await locked(data, id, async (path) => {
    let record = await readJson(path);
    if (!record)
      record = {
        session: id,
        pid,
        processStartMarker: marker,
        cwd: string(payload.cwd) || process.cwd(),
        binary: await binaryForPid(pid),
        lastSeen: at
      };
    const changed = record.pid !== pid || !!record.processStartMarker && !!marker && record.processStartMarker !== marker;
    if (changed) {
      if (event !== "SessionStart" || record.capture)
        throw new Error(`Previous capture needs recovery: agentprof-muse recover --session ${id}`);
      record.pid = pid;
      record.processStartMarker = marker;
      record.cwd = string(payload.cwd) || record.cwd;
      record.binary = await binaryForPid(pid);
      record.watcher = undefined;
      record.watcherStartMarker = undefined;
      record.configuration = undefined;
    } else if (!record.processStartMarker)
      record.processStartMarker = marker;
    record.lastSeen = at;
    if (payload.model)
      record.model = string(payload.model);
    if (payload.model_provider)
      record.provider = string(payload.model_provider);
    if (event === "PreLLMCall") {
      const options = object(payload.options);
      const effort = options["meta.reasoning.effort"] ?? options["reasoning.effort"] ?? options.reasoning_effort;
      record.effort = string(effort) || undefined;
      const h = { at, session: id, event, model: record.model, provider: record.provider, effort: record.effort };
      const previous = record.configuration?.at(-1);
      if (!previous || previous.model !== h.model || previous.provider !== h.provider || previous.effort !== h.effort) {
        record.configuration ??= [];
        record.configuration.push(h);
        if (record.configuration.length > 4096)
          record.configuration.shift();
      }
    }
    if (record.capture && !record.stopping && ["PreLLMCall", "PreCompact", "PostCompact"].includes(event)) {
      record.capture.hooks.push({
        at,
        session: id,
        event,
        model: record.model,
        provider: record.provider,
        effort: record.effort,
        trigger: string(payload.trigger) || undefined
      });
      if (BigInt(at) - BigInt(record.capture.clocks.at(-1).realtimeNs) > 60000000000n)
        record.capture.clocks.push(clock());
    }
    missingWatcher = !!record.capture && !record.stopping && (!record.watcher || !sameProcess(record.watcher, record.watcherStartMarker));
    await atomicJson(path, record);
  });
  if (event === "SubagentStart" && validSession(string(payload.child_session_id))) {
    const child = string(payload.child_session_id), parent = await readJson(statePath(data, id));
    if (child !== id)
      await locked(data, child, async (path) => {
        const record = await readJson(path) ?? {
          session: child,
          pid,
          processStartMarker: marker,
          cwd: parent.cwd,
          binary: parent.binary,
          lastSeen: at
        };
        record.parentSession = id;
        await atomicJson(path, record);
      });
  }
  if (event === "UserPromptSubmit" && controlPrompt(command)) {
    const driveMatch = /^(?:\/)?tracing drive(?:\s+(status|dismiss))?$/.exec(command);
    if (driveMatch) {
      const sub = driveMatch[1] ?? "status";
      const message = sub === "dismiss" ? `Agent Profiler: Google Drive startup hint hidden (${dismissDriveSetup()}).` : `Agent Profiler: ${formatDriveStatus(readDriveConfig(), driveConfigPath())}`;
      return { decision: "block", reason: message, systemMessage: message };
    }
    const [, action, output] = /^(?:\/)?tracing (start|stop|status)(?:\s+(.+))?$/.exec(command);
    const result = await control(data, id, action, output);
    if (result.state === "recording")
      await onWatcherNeeded?.();
    const driveLink = typeof result.summary?.driveLink === "string" ? result.summary.driveLink : undefined;
    const driveWarning = typeof result.summary?.driveWarning === "string" ? result.summary.driveWarning : undefined;
    const driveNote = driveLink ? `
Open in UI: ${driveLink}` : driveWarning ? `
${driveWarning}` : "";
    const message = `Agent Profiler: ${result.state}${result.output_path ? ` — ${result.output_path}` : ""}${driveNote}`;
    return { decision: "block", reason: message, systemMessage: message };
  }
  const autoSetting = (process.env.AGENTPROF_AUTO_TRACE ?? "").toLowerCase();
  const isRootStartup = event === "SessionStart" && payload.source !== "fork" && !(await readJson(statePath(data, id)))?.parentSession;
  const driveHint = isRootStartup && payload.source === "startup" ? driveSetupHint(process.env, "tracing drive dismiss") : undefined;
  if (isRootStartup && (autoSetting === "1" || autoSetting === "true" || !["0", "false"].includes(autoSetting) && (process.env.AGENTPROF_MUSE_AUTO_START === "1" || (await readJson(join3(data, "config.json")))?.auto_start))) {
    const result = await control(data, id, "start");
    if (result.state === "recording")
      await onWatcherNeeded?.();
    const msg = `Agent Profiler recording: ${result.output_path}`;
    return { systemMessage: driveHint ? `${driveHint}
${msg}` : msg };
  }
  if (driveHint)
    return { systemMessage: driveHint };
  if (event === "SessionEnd") {
    const result = await control(data, id, "finish");
    if (result.state === "saved") {
      const driveLink = typeof result.summary?.driveLink === "string" ? result.summary.driveLink : undefined;
      const driveWarning = typeof result.summary?.driveWarning === "string" ? result.summary.driveWarning : undefined;
      const driveNote = driveLink ? `
Open in UI: ${driveLink}` : driveWarning ? `
${driveWarning}` : "";
      return { systemMessage: `Agent Profiler trace saved: ${result.output_path}${driveNote}` };
    }
  }
  if (missingWatcher)
    await onWatcherNeeded?.();
  return {};
}
async function ensureWatcher(data, id, script) {
  await locked(data, id, async (path) => {
    const record = await readJson(path);
    if (!record?.capture || record.watcher && sameProcess(record.watcher, record.watcherStartMarker))
      return;
    const log = await open2(join3(data, "watcher.log"), "a", 384);
    try {
      const child = spawn2(process.execPath, [script, "watch", "--session", id], {
        env: { ...process.env, MUSE_PLUGIN_DATA_DIR: data },
        detached: true,
        windowsHide: true,
        stdio: ["ignore", log.fd, log.fd]
      });
      await new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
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
      const driveLink = typeof result.summary?.driveLink === "string" ? result.summary.driveLink : undefined;
      const driveWarning = typeof result.summary?.driveWarning === "string" ? result.summary.driveWarning : undefined;
      const driveNote = driveLink ? `
Open in UI: ${driveLink}` : driveWarning ? `
${driveWarning}` : "";
      console.log(`Agent Profiler trace saved: ${result.output_path}${driveNote}`);
      return;
    }
    await delay(1000);
  }
}

// packages/muse-tracing/main.ts
var tools = ["start", "stop", "status"].map((action) => ({
  name: `tracing_${action}`,
  description: action === "start" ? "Start recording this Muse Code session and its recorded subagents. Returns the local Perfetto trace output path." : action === "stop" ? "Stop recording and save this session’s Perfetto trace. Returns the saved file path." : "Get this session’s recording state and output path.",
  inputSchema: { type: "object", properties: action === "start" ? { output_path: { type: "string", description: "New .pftrace path, relative to the session working directory." } } : {}, additionalProperties: false },
  annotations: { readOnlyHint: action === "status", destructiveHint: false, openWorldHint: false }
}));
var script = fileURLToPath(import.meta.url);
async function mcp(data) {
  const session = process.env.MUSE_SESSION_ID ?? "";
  const lines = createInterface2({ input: process.stdin, crlfDelay: Infinity });
  const reply = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  for await (const line of lines) {
    if (line.length > 1024 * 1024)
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
      reply(m.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "agentprof", version: "0.2.0" } });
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
      console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }));
      continue;
    }
    try {
      const params = object(m.params), name = string(params.name), args = object(params.arguments);
      if (!tools.some((t) => t.name === name))
        throw new Error("Unknown tracing tool");
      if (Object.keys(args).some((k) => name !== "tracing_start" || k !== "output_path") || args.output_path !== undefined && typeof args.output_path !== "string")
        throw new Error("Invalid tracing arguments");
      const result = await control(data, session, name.slice(8), args.output_path);
      if (result.state === "recording")
        await ensureWatcher(data, session, script);
      reply(m.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
    } catch (e) {
      reply(m.id, { isError: true, content: [{ type: "text", text: String(e) }] });
    }
  }
}
var args = process.argv.slice(2);
var action = args.shift();
var data = dataDirectory();
try {
  if (action === "hook") {
    const payload = object(JSON.parse(readFileSync6(0, "utf8")));
    try {
      const result = await hook(data, payload, process.ppid, () => ensureWatcher(data, string(payload.session_id), script));
      console.log(JSON.stringify(result));
    } catch (error) {
      const message = `Agent Profiler: ${String(error)}`;
      console.log(JSON.stringify(payload.hook_event_name === "UserPromptSubmit" && controlPrompt(string(payload.prompt)) ? { decision: "block", reason: message, systemMessage: message } : { systemMessage: message }));
    }
  } else if (action === "mcp")
    await mcp(data);
  else if (action === "watch")
    await watch(data, args[args.indexOf("--session") + 1] ?? "");
  else if (action === "install") {
    const plugin = resolve2(dirname4(fileURLToPath(import.meta.url)), "..");
    const install = spawnSync("muse", ["plugins", "install", plugin, "--scope", args.includes("--project") ? "project" : "user"], { stdio: "inherit", env: { ...process.env, MUSE_NO_AUTO_UPDATE: "1" } });
    if (install.status !== 0)
      throw new Error(`Muse plugin installation failed: ${install.error ?? install.status}`);
    await mkdir3(data, { recursive: true, mode: 448 });
    try {
      await atomicJson(join4(data, "catalog.json"), { at: Date.now(), models: await catalog("muse", data) });
    } catch {}
    console.log(`Installed Agent Profiler. Review and enable its hooks and tools with:
  muse plugins approve agentprof
Then start Muse normally and type: tracing start
Type tracing stop to save, or exit Muse to finish recording.`);
  } else if (action === "configure") {
    if (args.length !== 1 || !["--auto-start", "--manual", "--no-content", "--capture-content"].includes(args[0]))
      throw new Error("Use configure --auto-start|--manual|--no-content|--capture-content");
    await mkdir3(data, { recursive: true, mode: 448 });
    const previous = await readJson(join4(data, "config.json")) ?? {};
    const next = args[0] === "--auto-start" ? { auto_start: true } : args[0] === "--manual" ? { auto_start: false } : { capture_contents: args[0] === "--capture-content" };
    await atomicJson(join4(data, "config.json"), { ...previous, ...next });
    console.log(`Muse tracing: ${args[0]}`);
  } else if (["start", "stop", "status", "recover"].includes(action ?? "")) {
    const index = args.indexOf("--session"), id = index >= 0 ? args.splice(index, 2)[1] : process.env.MUSE_SESSION_ID;
    if (!id)
      throw new Error("Provide --session SESSION_ID, or use the recording controls inside Muse.");
    const result = await control(data, id, action, args[0]);
    if (result.state === "recording")
      await ensureWatcher(data, id, script);
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log("Usage: agentprof-muse install [--project] | configure --auto-start|--manual|--no-content|--capture-content | start [OUTPUT.pftrace] --session ID | stop|status|recover --session ID");
    if (action && action !== "--help")
      process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}

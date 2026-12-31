#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// packages/codex-tracing/plugin.ts
import { spawn as spawn3 } from "node:child_process";
import { createHash as createHash5, randomBytes as randomBytes3 } from "node:crypto";
import { existsSync as existsSync7, mkdirSync as mkdirSync6, openSync as openSync2, closeSync as closeSync2, readFileSync as readFileSync10, renameSync as renameSync3, rmdirSync as rmdirSync2, rmSync as rmSync4, unlinkSync as unlinkSync4 } from "node:fs";
import { request as httpRequest2 } from "node:http";
import { connect } from "node:net";
import { createInterface as createInterface2 } from "node:readline";
import { dirname as dirname6, join as join7, resolve as resolve3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { setTimeout as delay3 } from "node:timers/promises";

// packages/codex-tracing/plugin-config.ts
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { homedir } from "node:os";
function privateSocketPath(generation) {
  if (!/^[0-9a-f]{32}$/.test(generation))
    throw new Error("Invalid receiver generation.");
  const directory = mkdtempSync("/tmp/agentprof-codex-");
  chmodSync(directory, 448);
  return join(directory, `receiver-${generation}.sock`);
}
function privateSocketDirectory(socket, generation) {
  const directory = dirname(socket);
  if (dirname(directory) !== "/tmp" || !/^agentprof-codex-[A-Za-z0-9]{6}$/.test(basename(directory)) || socket !== join(directory, `receiver-${generation}.sock`))
    return;
  if (existsSync(directory)) {
    const stat = statSync(directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 511) !== 448)
      throw new Error("Unsafe Codex recorder socket directory.");
  }
  return directory;
}
function stateDirectory(pluginData) {
  if (pluginData) {
    let directory = resolve(pluginData);
    while (dirname(directory) !== directory) {
      if (basename(directory) === "plugins")
        return join(dirname(directory), "agentprof");
      directory = dirname(directory);
    }
    throw new Error("Cannot locate Codex home from plugin data or root.");
  }
  return join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "agentprof");
}
function readConnection(state) {
  const value = JSON.parse(readFileSync(join(state, "connection.json"), "utf8"));
  const legacyPort = Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535;
  const privateSocket = value.run === true && typeof value.socket === "string" && /^[0-9a-f]{32}$/.test(value.generation) && privateSocketDirectory(value.socket, value.generation);
  if (!legacyPort && !privateSocket || !/^[0-9a-f]{64}$/.test(value.token) || value.generation !== undefined && !/^[0-9a-f]{32}$/.test(value.generation) || value.run !== undefined && value.run !== true)
    throw new Error("Invalid Agent Profiler connection configuration.");
  return value;
}

// packages/codex-tracing/plugin-collector.ts
import { createServer as createServer2 } from "node:http";
import { createHash as createHash3 } from "node:crypto";
import { fileURLToPath } from "node:url";
import { writeFileSync as writeFileSync4, readFileSync as readFileSync8, existsSync as existsSync5, mkdirSync as mkdirSync4, unlinkSync as unlinkSync3, chmodSync as chmodSync2, rmdirSync } from "node:fs";
import { join as join5, dirname as dirname5 } from "node:path";
import { gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";

// packages/codex-tracing/plugin-journal.ts
import { mkdirSync as mkdirSync2, openSync, writeSync, fsyncSync, closeSync, readFileSync as readFileSync6, writeFileSync as writeFileSync2, existsSync as existsSync3, linkSync as linkSync2, unlinkSync as unlinkSync2 } from "node:fs";
import { dirname as dirname3, join as join3, resolve as resolve2, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

// packages/pi-tracing/extensions/pi-tracing/tracer.ts
import { constants as fsConstants2, readFileSync as readFileSync5 } from "node:fs";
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
var metadataAttribute = /^(?:event\.(?:name|timestamp|kind|sequence)|agentprof\.control_script|(?:conversation|thread|turn|session)\.id|(?:gen_ai\.system|model|provider_name|reasoning_effort|app\.version|tool_name|call_id|cell\.id|outcome|success|reason|status_code|tool_use_id)|[\w.]+(?:_tokens?|_count|_bytes|_length|_ms|_ns|_id|_code))$/i;
function omitContent(value) {
  if (Array.isArray(value))
    return value.map(omitContent);
  if (value === null || typeof value !== "object")
    return value;
  const source = value;
  if (typeof source.key === "string" && (!metadataAttribute.test(source.key) || /(?:prompt|argument|output|input|content|body|text|tool_response|tool_result)/i.test(source.key) && !/(?:length|bytes|tokens|count|duration|status|exit_code)$/i.test(source.key)))
    return;
  return Object.fromEntries(Object.entries(source).flatMap(([key, entry]) => {
    if (/(?:^|[._-])(?:prompt|arguments?|output|input|content|body|text|tool_response|tool_result|error|message|description|stack|script)(?:$|[._-])/i.test(key) && !/(?:length|bytes|tokens|count|duration|status|exit_code)$/i.test(key))
      return [];
    const safe = omitContent(entry);
    return safe === undefined ? [] : [[key, safe]];
  }));
}

// packages/agent-tracing/system-trace.ts
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync as existsSync2,
  linkSync,
  mkdirSync,
  mkdtempSync as mkdtempSync2,
  readFileSync as readFileSync4,
  rmSync,
  statSync as statSync2,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname as dirname2, join as join2 } from "node:path";

// packages/pi-tracing/extensions/pi-tracing/machine.ts
import { execFileSync } from "node:child_process";
import { readFileSync as readFileSync2 } from "node:fs";
var FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
var FNV1A_64_PRIME = 0x100000001b3n;
var UINT64_MASK = 0xffffffffffffffffn;
var UINT32_MASK = 0xffffffffn;
var utf8 = new TextEncoder;
var defaultDependencies = {
  readTextFile(path) {
    return readFileSync2(path, "utf8");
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
    const candidate = join2(dir, name);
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
  if (perfetto && existsSync2(consumerSock)) {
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
    if (checkWritable(join2(base, "tracing_on"))) {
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
    const stateFile = join2(stateDir, DETACHED_STATE_FILE);
    if (existsSync2(stateFile)) {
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
    workDir = mkdtempSync2(join2(tmpdir(), "agentprof-systrace-"));
    const configPath = join2(workDir, "config.pbtxt");
    const rawPath = join2(workDir, "raw.pftrace");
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
      childEnv.PERFETTO_CONSUMER_SOCK_NAME = join2(workDir, "c.sock");
      childEnv.PERFETTO_PRODUCER_SOCK_NAME = join2(workDir, "p.sock");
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
    writeFileSync(join2(stateDir, DETACHED_STATE_FILE), JSON.stringify(state), { mode: 384 });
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
  const stateFile = join2(stateDir, DETACHED_STATE_FILE);
  if (!existsSync2(stateFile))
    return;
  let state;
  try {
    state = JSON.parse(readFileSync4(stateFile, "utf8"));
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
    if (!existsSync2(state.rawPath) || statSync2(state.rawPath).size === 0) {
      return { saved: false, tiers: state.tiers, warning: "companion system trace produced no output" };
    }
    if (existsSync2(outputPath)) {
      return { saved: false, tiers: state.tiers, warning: `system trace already exists: ${outputPath}` };
    }
    mkdirSync(dirname2(outputPath), { recursive: true });
    const raw = readFileSync4(state.rawPath);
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
function scriptAnnotations(language, code) {
  if (typeof code !== "string")
    return { language };
  if (!code.length)
    return { language, line_count: 0 };
  let lines = 1;
  for (let i = 0;i < code.length; i++) {
    const char = code.charCodeAt(i);
    if (char === 13) {
      lines++;
      if (code.charCodeAt(i + 1) === 10)
        i++;
    } else if (char === 10)
      lines++;
  }
  if (/[\r\n]$/.test(code))
    lines--;
  return { language, line_count: lines };
}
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
var obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var str = (v) => typeof v === "string" ? v : "";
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
function contentChars(value) {
  if (typeof value === "string")
    return value.length;
  if (!Array.isArray(value))
    return 0;
  return value.reduce((n, raw) => {
    const b = obj(raw);
    return n + str(b.text ?? b.thinking).length + (b.type === "toolCall" || b.type === "tool_use" ? str(b.name).length + JSON.stringify(b.arguments ?? b.input ?? {}).length : 0);
  }, 0);
}
function transcriptItems(messages) {
  if (!Array.isArray(messages))
    return [];
  const items = [];
  const sections = new Map, tools = new Map;
  messages.forEach((raw, index) => {
    const m = obj(raw), role = str(m.role), id = str(m.id ?? m.uuid) || `message:${role}:${m.timestamp ?? index}`;
    const category = role === "system" ? "system" : role === "assistant" ? "assistant" : role === "toolResult" || role === "tool" ? "results" : /compaction|summary/i.test(role) ? "summaries" : role === "user" ? "prompts" : "unattributed";
    const chars = contentChars(m.content ?? m.text ?? m.summary);
    if (chars)
      items.push({
        id,
        category,
        chars,
        tokens: estimateContextTokens(chars),
        source_id: str(m.toolCallId ?? m.tool_use_id),
        source_kind: category === "results" ? "tool" : category === "prompts" ? "prompt" : "response",
        label: category === "results" ? str(m.toolName ?? m.name) || "Tool result" : CONTEXT_CATEGORIES[category]
      });
    for (const [name, text] of Object.entries(obj(m.sections))) {
      if (text === null)
        sections.delete(name);
      else if (typeof text === "string")
        sections.set(name, {
          id: `section:${name}`,
          category: instructionCategory(name),
          chars: text.length,
          tokens: estimateContextTokens(text.length),
          label: name.slice(0, 96)
        });
    }
    for (const [i, tool] of (Array.isArray(m.toolsAdded) ? m.toolsAdded : []).entries()) {
      const chars = JSON.stringify(tool).length;
      const name = str(obj(tool).name) || String(i);
      tools.set(name, {
        id: `tool:${name}`,
        category: "tools",
        tokens: estimateContextTokens(chars),
        chars,
        label: name.slice(0, 96)
      });
    }
    for (const tool of Array.isArray(m.toolsRemoved) ? m.toolsRemoved : [])
      tools.delete(typeof tool === "string" ? tool : str(obj(tool).name));
  });
  return [...items, ...sections.values(), ...tools.values()];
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

// packages/codex-tracing/otel.ts
import { createHash } from "node:crypto";
var object = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
var array = (v) => Array.isArray(v) ? v : [];
var string = (v) => typeof v === "string" ? v : "";
function number(v) {
  const n = typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}
var integer = (v) => {
  const n = number(v);
  return Number.isSafeInteger(n) ? n : undefined;
};
function ns(v) {
  if (typeof v === "string" && /^\d+$/.test(v))
    return BigInt(v);
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0)
    return BigInt(v);
  return;
}
function isoTime(v) {
  if (typeof v !== "string")
    return;
  const value = Date.parse(v);
  return Number.isFinite(value) && value >= 0 ? BigInt(value) * 1000000n : undefined;
}
function attributes(raw) {
  const result = Object.create(null);
  for (const entry of array(raw)) {
    const a = object(entry), v = object(a.value), key = string(a.key);
    if (typeof v.stringValue === "string")
      result[key] = v.stringValue;
    else if (typeof v.boolValue === "boolean")
      result[key] = v.boolValue;
    else if (integer(v.intValue) !== undefined)
      result[key] = integer(v.intValue);
    else if (number(v.doubleValue) !== undefined)
      result[key] = number(v.doubleValue);
  }
  return result;
}
function readOtel(rows) {
  const spans = new Map, logs = new Map;
  for (const row of rows) {
    for (const resource of array(row.data.resourceSpans))
      for (const scope of array(object(resource).scopeSpans)) {
        for (const entry of array(object(scope).spans)) {
          const s = object(entry), start = ns(s.startTimeUnixNano), end = ns(s.endTimeUnixNano);
          if (start === undefined || end === undefined || end < start || !s.spanId || !s.traceId)
            continue;
          const trace = string(s.traceId), key = `${trace}:${s.spanId}`;
          spans.set(key, {
            key,
            trace,
            parent: `${trace}:${s.parentSpanId ?? ""}`,
            name: string(s.name),
            start,
            end,
            attrs: attributes(s.attributes),
            error: [2, "STATUS_CODE_ERROR"].includes(object(s.status).code)
          });
        }
      }
    for (const resource of array(row.data.resourceLogs))
      for (const scope of array(object(resource).scopeLogs)) {
        for (const entry of array(object(scope).logRecords)) {
          const l = object(entry), attrs = attributes(l.attributes);
          const at = ns(l.timeUnixNano) || isoTime(attrs["event.timestamp"]);
          if (at === undefined)
            continue;
          const key = createHash("sha256").update(JSON.stringify([at.toString(), l.traceId, l.spanId, Object.entries(attrs).sort()])).digest("hex");
          logs.set(key, { key, trace: string(l.traceId), span: `${l.traceId}:${l.spanId}`, at, attrs });
        }
      }
  }
  return { spans, logs: [...logs.values()] };
}

// packages/codex-tracing/plugin-observations.ts
var isControl = (name) => /(?:^|__)tracing_(?:start|stop|status)$/.test(name);
var isControlScript = (source) => {
  const calls = [...source.matchAll(/\btools\.([\w]+)\s*\(/g)];
  return calls.length > 0 && calls.every((call) => isControl(call[1]));
};
function tagControlScripts(wire) {
  for (const resource of array(wire.resourceLogs))
    for (const scope of array(object(resource).scopeLogs))
      for (const raw of array(object(scope).logRecords)) {
        const log = object(raw), attrs = attributes(log.attributes);
        if (attrs["event.name"] !== "codex.tool_result" || typeof attrs.arguments !== "string" || attrs.arguments.length > 4096)
          continue;
        array(log.attributes).push({ key: "agentprof.control_script", value: { boolValue: isControlScript(attrs.arguments) } });
      }
}
function addHooks(rows, spans, logs, first, last, captureContents = true) {
  const extra = [], tools = new Map, compactions = new Map;
  const hooks = rows.filter((row) => row.source === "codex.hook");
  for (const control of rows.filter((row) => row.source === "codex.control")) {
    for (const [key, span] of spans) {
      if (span.name === "session_task.turn" && control.data.turn_id && span.attrs["turn.id"] === control.data.turn_id && (span.attrs["conversation.id"] ?? span.attrs["thread.id"]) === control.data.session_id)
        spans.delete(key);
    }
    const at = BigInt(control.timestamp);
    const candidates = logs.filter((log) => log.attrs["event.name"] === "codex.user_prompt" && log.attrs["conversation.id"] === control.data.session_id && integer(log.attrs.prompt_length) === control.data.prompt_length && log.at <= at && at - log.at < 2000000000n);
    const prompt = candidates.reduce((nearest, log) => !nearest || log.at > nearest.at ? log : nearest, undefined);
    if (prompt)
      logs.splice(logs.indexOf(prompt), 1);
  }
  const prompts = hooks.filter((row) => row.data.hook_event_name === "UserPromptSubmit");
  for (let i = logs.length - 1;i >= 0; i--) {
    const log = logs[i];
    if (log.attrs["event.name"] === "codex.user_prompt" && prompts.some((row) => row.data.session_id === log.attrs["conversation.id"] && (BigInt(row.timestamp) - log.at < 1000000000n && log.at - BigInt(row.timestamp) < 1000000000n)))
      logs.splice(i, 1);
  }
  for (const span of spans.values()) {
    if (span.start < first || span.end > last)
      span.attrs["capture.incomplete"] = true;
    if (span.end > last)
      span.attrs["capture.end_incomplete"] = true;
    span.start = span.start < first ? first : span.start;
    span.end = span.end > last ? last : span.end;
    if (span.end < span.start)
      spans.delete(span.key);
  }
  const turns = new Map;
  for (const row of hooks) {
    const data = row.data, id = string(data.session_id), event = string(data.hook_event_name);
    const at = BigInt(row.timestamp), turn = string(data.turn_id), key = `hook:${id}:${turn}`;
    const attrs = { "conversation.id": id };
    const log = (name, fields) => logs.push({
      key: `${key}:${logs.length}`,
      trace: key,
      span: "",
      at,
      attrs: { ...attrs, "event.name": name, ...fields }
    });
    if (event === "SessionStart")
      log("codex.conversation_starts", { model: string(data.model) });
    if (event === "SubagentStart")
      logs.push({
        key: `${key}:child`,
        trace: key,
        span: "",
        at,
        attrs: { "conversation.id": string(data.agent_id), "event.name": "codex.conversation_starts", model: string(data.model) }
      });
    if (event === "UserPromptSubmit") {
      log("codex.user_prompt", {
        prompt_length: integer(data.prompt_length) ?? string(data.prompt).length,
        ...captureContents ? { prompt: string(data.prompt) } : {}
      });
      const native = [...spans.values()].find((span) => span.name === "session_task.turn" && (span.attrs["conversation.id"] ?? span.attrs["thread.id"]) === id && span.attrs["turn.id"] === turn);
      if (native) {
        native.start = at;
        native.attrs["capture.started_before"] = data.started_before_capture === true;
        native.attrs["capture.incomplete"] = data.started_before_capture === true || native.attrs["capture.end_incomplete"] === true;
        turns.set(key, native);
      } else {
        const span = {
          key,
          trace: key,
          parent: "",
          name: "session_task.turn",
          start: at,
          end: last,
          error: false,
          attrs: { ...attrs, "turn.id": turn, "capture.incomplete": true, "capture.started_before": data.started_before_capture === true }
        };
        spans.set(key, span);
        turns.set(key, span);
      }
    }
    if (event === "Stop" || event === "Interrupt") {
      const span = turns.get(key);
      if (span) {
        span.end = at;
        span.attrs["capture.incomplete"] = event === "Interrupt" || span.attrs["capture.started_before"] === true;
      }
    }
    const call = string(data.tool_use_id), tool = string(data.tool_name);
    if (event === "PreToolUse" && !isControl(tool)) {
      const native = logs.some((log) => log.attrs["event.name"] === "codex.tool_result" && log.attrs["conversation.id"] === id && log.attrs.call_id === call);
      if (!native) {
        const annotation = data.tool_input === undefined ? {} : toolArgumentAnnotations(data.tool_input, captureContents);
        if (annotation.truncated !== undefined) {
          annotation.args_truncated = annotation.truncated;
          delete annotation.truncated;
        }
        const slice = {
          id: `hook-tool:${id}:${call}`,
          session: id,
          track: "Tool dispatch",
          name: tool === "Bash" ? "bash" : tool,
          start: at,
          end: last,
          flows: [],
          attrs: { kind: "tool-execution", call_id: call, timing: "hook-dispatch", incomplete: true, ...annotation }
        };
        tools.set(`${id}:${call}`, slice);
        extra.push(slice);
      }
    }
    if (event === "PostToolUse") {
      const slice = tools.get(`${id}:${call}`);
      if (slice) {
        slice.end = at;
        slice.attrs.incomplete = false;
        const result = object(data.tool_response);
        const exit = typeof result.exit_code === "number" ? result.exit_code : integer(data.exit_code);
        if (exit !== undefined) {
          slice.attrs.exit_code = exit;
          slice.attrs.is_error = exit !== 0;
        } else if (typeof result.isError === "boolean" || typeof data.is_error === "boolean")
          slice.attrs.is_error = typeof result.isError === "boolean" ? result.isError : data.is_error;
        const limit = toolOutputLimit();
        if (captureContents && limit > 0 && data.tool_response !== undefined)
          Object.assign(slice.attrs, toolOutputAnnotations(typeof data.tool_response === "string" ? data.tool_response : JSON.stringify(data.tool_response), true, limit));
      }
    }
    if (event === "PreCompact") {
      const slice = {
        id: `compact:${id}:${at}`,
        session: id,
        track: "Compaction",
        name: "compaction",
        start: at,
        end: last,
        flows: [],
        attrs: { kind: "compaction", trigger: string(data.trigger), incomplete: true }
      };
      extra.push(slice);
      compactions.set(id, slice);
    }
    if (event === "PostCompact") {
      const slice = compactions.get(id);
      if (slice) {
        slice.end = at;
        slice.attrs.incomplete = false;
        compactions.delete(id);
      }
    }
  }
  return extra;
}

// packages/codex-tracing/convert.ts
var uuidPattern = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
var ms = (value) => BigInt(Math.round(value * 1e6));
var min = (a, b) => a < b ? a : b;
var max = (a, b) => a > b ? a : b;
function convertObservations(rows) {
  const processStart = rows.find((r) => r.source === "process_start");
  const pid = integer(processStart?.data.pid), capture = string(processStart?.data.captureId);
  if (!pid || !capture || !processStart)
    throw new Error("Missing recorded Codex process identity");
  const captureContents = processStart.data.capture_contents !== false;
  const first = BigInt(processStart.timestamp), processEnd = findLast(rows, (r) => r.source === "process_end");
  const last = BigInt(processEnd?.timestamp ?? rows.at(-1)?.timestamp ?? processStart.timestamp);
  const { spans, logs } = readOtel(rows);
  const plugin = processStart.data.recorder === "codex-plugin-1";
  const nativeTelemetry = rows.some((row) => row.source === "/v1/logs" || row.source === "/v1/traces");
  const extra = plugin ? addHooks(rows, spans, logs, first, last, captureContents) : [];
  const ordered = [...spans.values()].sort((a, b) => compareTime(a.start, b.start));
  logs.sort((a, b) => compareTime(a.at, b.at));
  const cli = rows.filter((r) => r.source === "cli").map((r) => r.data);
  const rootSession = string(processStart.data.sessionId) || string(cli.find((r) => r.type === "thread.started")?.thread_id) || string(logs.find((l) => l.attrs["event.name"] === "codex.user_prompt")?.attrs["conversation.id"]);
  if (!rootSession)
    throw new Error("No Codex session identity was captured.");
  const traceSessions = new Map;
  const remember = (trace, id) => {
    if (!trace || !uuidPattern.test(id))
      return;
    const ids = traceSessions.get(trace) ?? new Set;
    ids.add(id);
    traceSessions.set(trace, ids);
  };
  for (const log of logs)
    remember(log.trace, string(log.attrs["conversation.id"]));
  for (const span of ordered)
    remember(span.trace, string(span.attrs["conversation.id"]) || string(span.attrs["thread.id"]));
  const ancestors = (s) => {
    const result = [], seen = new Set;
    let current = s;
    while (current && !seen.has(current.key)) {
      seen.add(current.key);
      result.push(current);
      current = spans.get(current.parent);
    }
    return result;
  };
  const spanSession = (s) => {
    for (const a of ancestors(s)) {
      const id = string(a.attrs["conversation.id"]) || string(a.attrs["thread.id"]);
      if (uuidPattern.test(id))
        return id;
    }
    const ids = traceSessions.get(s.trace);
    return ids?.size === 1 ? [...ids][0] : "";
  };
  const sessions = new Map;
  const getSession = (id) => {
    let s = sessions.get(id);
    if (!s) {
      s = {
        id,
        start: id === rootSession ? first : last,
        end: id === rootSession ? last : first,
        attrs: {
          harness: "codex",
          recorder_version: plugin ? "codex-plugin-1" : "codex-prototype-1",
          timing: plugin && !nativeTelemetry ? "hooks-and-transcript" : "native-otel",
          ...!processEnd || processEnd.data.dropped !== 0 || processEnd.data.incomplete || rows.some((r) => r.source === "recovery") ? { incomplete: true } : {}
        }
      };
      sessions.set(id, s);
    }
    return s;
  };
  getSession(rootSession);
  for (const row of rows.filter((r) => r.source === "codex.hook")) {
    const id = string(row.data.session_id);
    const s = getSession(id);
    if (row.data.parent_session)
      s.attrs.parent_session = string(row.data.parent_session);
    if (row.data.hook_event_name === "SubagentStart") {
      const child = getSession(string(row.data.agent_id));
      child.attrs.parent_session = id;
      child.attrs.child_role = string(row.data.agent_type) || "subagent";
    }
  }
  for (const log of logs) {
    const id = string(log.attrs["conversation.id"]);
    if (!uuidPattern.test(id))
      continue;
    const s = getSession(id);
    s.start = min(s.start, log.at);
    s.end = max(s.end, log.at);
    if (log.attrs["event.name"] === "codex.conversation_starts") {
      for (const [key, field] of [["model", "model"], ["provider_name", "provider"], ["reasoning_effort", "effort"], ["app.version", "harness_version"]]) {
        if (log.attrs[key])
          s.attrs[field] = field === "provider" ? string(log.attrs[key]).toLowerCase() : log.attrs[key];
      }
    }
  }
  for (const span of ordered) {
    const id = spanSession(span);
    if (!id)
      continue;
    const s = getSession(id);
    s.start = min(s.start, span.start);
    s.end = max(s.end, span.end);
  }
  const metadata = rows.filter((r) => r.source === "session_metadata").map((r) => ({ session: string(r.data.session_id), record: object(r.data.record) }));
  const tokenMetadata = new Map;
  const configurations = new Map;
  for (const { session, record } of metadata) {
    if (!sessions.has(session))
      continue;
    const p = object(record.payload), s = getSession(session);
    if (record.type === "session_meta") {
      const spawn = object(object(object(p.source).subagent).thread_spawn);
      if (uuidPattern.test(string(spawn.parent_thread_id))) {
        s.attrs.parent_session = string(spawn.parent_thread_id);
        s.attrs.child_role = string(spawn.agent_role) || "subagent";
      }
      if (p.model_provider && !s.attrs.provider)
        s.attrs.provider = string(p.model_provider);
      if (p.cli_version)
        s.attrs.harness_version = string(p.cli_version);
    }
    if (record.type === "turn_context" && plugin) {
      const at = isoTime(record.timestamp);
      if (at !== undefined && at <= last) {
        const values = configurations.get(session) ?? [];
        values.push({ at, model: string(p.model), effort: string(p.effort) });
        configurations.set(session, values);
      }
    }
    if (record.type === "event_msg" && p.type === "token_count") {
      const info = object(p.info), at = isoTime(record.timestamp);
      if (at === undefined || at < first || at > last)
        continue;
      const values = tokenMetadata.get(session) ?? [];
      values.push({ at, usage: object(info.last_token_usage), limit: integer(info.model_context_window) });
      tokenMetadata.set(session, values);
    }
  }
  for (const [id, values] of configurations) {
    values.sort((a, b) => compareTime(a.at, b.at));
    const initial = findLast(values, (value) => value.at <= first) ?? values[0];
    const session = getSession(id);
    if (initial.model)
      session.attrs.model = initial.model;
    if (initial.effort)
      session.attrs.effort = initial.effort;
  }
  const slices = [...extra], counters = [];
  const add = (session, id, track, name, start, end, attrs) => {
    const slice = { session, id, track, name, start, end, attrs, flows: [] };
    slices.push(slice);
    return slice;
  };
  const edge = (from, to) => {
    if (!from || !to || to.start < from.start)
      return;
    const flow = fnv1a64(`${capture}:flow:${from.id}:${to.id}`) || 1n;
    from.flows.push(flow);
    to.flows.push(flow);
  };
  const prompts = [];
  const inputs = new Map;
  const usedPrompts = new Set;
  for (const turn of ordered.filter((s) => s.name === "session_task.turn")) {
    const id = spanSession(turn);
    if (!id)
      continue;
    const log = logs.find((l) => !usedPrompts.has(l) && l.attrs["event.name"] === "codex.user_prompt" && l.attrs["conversation.id"] === id && l.at >= turn.start - ms(1000) && l.at <= turn.end);
    if (log)
      usedPrompts.add(log);
    const start = log?.at ?? turn.start;
    const input = add(id, `${turn.key}:input`, "Inputs", "prompt-input", start, undefined, { source: id === rootSession ? "user" : "agent" });
    const prompt = add(id, turn.key, "Turns", "prompt", start, turn.end, {
      kind: "prompt",
      turn_id: string(turn.attrs["turn.id"]),
      ...turn.attrs["capture.incomplete"] ? { incomplete: true } : {},
      ...promptAnnotations(log?.attrs.prompt === "[REDACTED]" ? undefined : log?.attrs.prompt, captureContents),
      ...integer(log?.attrs.prompt_length) !== undefined ? { length: integer(log?.attrs.prompt_length) } : {}
    });
    edge(input, prompt);
    prompts.push(prompt);
    if (!inputs.has(id))
      inputs.set(id, input);
  }
  for (const log of logs.filter((l) => l.attrs["event.name"] === "codex.user_prompt" && !usedPrompts.has(l))) {
    const id = string(log.attrs["conversation.id"]);
    if (!sessions.has(id))
      continue;
    const input = add(id, `${log.key}:input`, "Inputs", "prompt-input", log.at, undefined, { source: "user" });
    const prompt = add(id, log.key, "Turns", "prompt", log.at, getSession(id).end, {
      kind: "prompt",
      incomplete: true,
      ...promptAnnotations(log.attrs.prompt, captureContents),
      ...integer(log.attrs.prompt_length) !== undefined ? { length: integer(log.attrs.prompt_length) } : {}
    });
    edge(input, prompt);
    prompts.push(prompt);
    inputs.set(id, input);
  }
  const ownerPrompt = (slice) => prompts.find((p) => p.session === slice.session && p.start <= slice.start && p.end >= slice.start);
  const requests = ordered.filter((s) => ["responses_websocket.stream_request", "responses.stream_request"].includes(s.name));
  const prewarm = (s) => ancestors(s).some((a) => a.name === "startup_prewarm" || a.attrs["websocket.warmup"] === true) || ordered.some((a) => a.trace === s.trace && a.name === "startup_prewarm" && a.start <= s.start && a.end >= s.end);
  const usedRequests = new Set;
  const responses = [];
  const compactionResponses = [];
  let unmeasuredResponses = 0, prewarms = 0;
  for (const log of logs.filter((l) => l.attrs["event.kind"] === "response.completed")) {
    const id = string(log.attrs["conversation.id"]);
    if (!sessions.has(id))
      continue;
    const matches = requests.filter((s) => !usedRequests.has(s) && spanSession(s) === id && s.start <= log.at + ms(1) && s.end >= log.at - ms(1) && s.end <= log.at + ms(5));
    const request = matches.length === 1 ? matches[0] : undefined;
    if (request)
      usedRequests.add(request);
    const start = request?.start ?? log.at, end = request?.end ?? log.at;
    const warm = request !== undefined && prewarm(request);
    const compaction = extra.some((slice) => slice.session === id && slice.attrs.kind === "compaction" && slice.start <= start && slice.end >= end);
    const configuration = findLast(configurations.get(id), (value) => value.at <= start);
    const attrs = {
      kind: warm ? "startup" : compaction ? "compaction-response" : "assistant-message",
      model: string(log.attrs.model) || configuration?.model || string(getSession(id).attrs.model),
      ...getSession(id).attrs.provider ? { provider: getSession(id).attrs.provider } : {},
      timing: request ? "native-stream" : "unmeasured",
      ...request ? { is_error: request.error, ...request.attrs["capture.incomplete"] ? { incomplete: true } : {} } : { incomplete: true }
    };
    for (const [source, target] of [
      ["input_token_count", "input_tokens"],
      ["output_token_count", "output_tokens"],
      ["cached_token_count", "cache_read_tokens"],
      ["cache_write_token_count", "cache_write_tokens"],
      ["reasoning_token_count", "reasoning_tokens"]
    ]) {
      const value = integer(log.attrs[source]);
      if (value !== undefined)
        attrs[target] = value;
    }
    if (typeof attrs.input_tokens === "number")
      attrs.prompt_tokens = attrs.input_tokens;
    const effort = log.attrs.model_reasoning_effort ?? (configuration ? configuration.effort : getSession(id).attrs.effort);
    if (effort !== undefined && effort !== "")
      attrs.effort = effort;
    const responseId = string(log.attrs.response_id ?? log.attrs["gen_ai.response.id"] ?? request?.attrs.response_id ?? request?.attrs["gen_ai.response.id"]).trim();
    if (responseId && responseId.length <= 200)
      attrs.response_id = responseId;
    const requestId = string(log.attrs.request_id ?? log.attrs["http.request.header.x_request_id"] ?? request?.attrs.request_id ?? request?.attrs["x_request_id"] ?? request?.attrs["http.request.header.x_request_id"]).trim();
    if (requestId && requestId.length <= 200)
      attrs.request_id = requestId;
    const traceId = string(log.attrs.trace_id ?? request?.trace).trim();
    if (traceId && traceId.length <= 200 && !/^0+$/.test(traceId))
      attrs.trace_id = traceId;
    const ttft = number(log.attrs.ttft_ms);
    if (ttft !== undefined)
      attrs.ttft_ns = Math.round(ttft * 1e6);
    const slice = add(id, log.key, warm ? "Tracing" : compaction ? "Compaction responses" : "Responses", warm ? "prewarm" : "response", start, end, attrs);
    if (warm) {
      prewarms++;
      continue;
    }
    if (!request)
      unmeasuredResponses++;
    const samples = tokenMetadata.get(id) ?? [];
    const sample = samples.find((v) => v.at >= end - ms(5) && v.at <= end + ms(1000) && v.usage.input_tokens === attrs.input_tokens && v.usage.output_tokens === attrs.output_tokens);
    const limit = sample?.limit;
    if (limit)
      attrs.context_window_tokens = limit;
    if (attrs.input_tokens !== undefined)
      attrs.context_tokens = attrs.input_tokens;
    if (compaction) {
      compactionResponses.push(slice);
      continue;
    }
    responses.push(slice);
    add(id, `${log.key}:turn`, "Steps", "step", start, end, { kind: "turn", ...request ? {} : { incomplete: true } });
    edge(ownerPrompt(slice), slice);
  }
  if (plugin && !nativeTelemetry)
    for (const [id, samples] of tokenMetadata)
      for (const sample of samples) {
        if (!sessions.has(id) || integer(sample.usage.input_tokens) === undefined && integer(sample.usage.output_tokens) === undefined)
          continue;
        const configuration = findLast(configurations.get(id), (value) => value.at <= sample.at);
        const session = getSession(id);
        const compact = extra.some((slice) => slice.session === id && slice.attrs.kind === "compaction" && slice.start <= sample.at && slice.end !== undefined && slice.end >= sample.at);
        const attrs = {
          kind: compact ? "compaction-response" : "assistant-message",
          timing: "transcript-completion",
          incomplete: true,
          model: configuration?.model || string(session.attrs.model),
          ...session.attrs.provider ? { provider: session.attrs.provider } : {},
          ...configuration?.effort || session.attrs.effort ? { effort: configuration?.effort || session.attrs.effort } : {}
        };
        for (const [source, target] of [
          ["input_tokens", "input_tokens"],
          ["output_tokens", "output_tokens"],
          ["cached_input_tokens", "cache_read_tokens"],
          ["reasoning_output_tokens", "reasoning_tokens"]
        ]) {
          const value = integer(sample.usage[source]);
          if (value !== undefined)
            attrs[target] = value;
        }
        if (typeof attrs.input_tokens === "number")
          attrs.prompt_tokens = attrs.input_tokens;
        if (sample.limit)
          attrs.context_window_tokens = sample.limit;
        if (attrs.input_tokens !== undefined)
          attrs.context_tokens = attrs.input_tokens;
        const response = add(id, `transcript:${sample.at}:${responses.length + compactionResponses.length}`, compact ? "Compaction responses" : "Responses", "response", sample.at, sample.at, attrs);
        unmeasuredResponses++;
        if (compact)
          compactionResponses.push(response);
        else {
          responses.push(response);
          add(id, `${response.id}:turn`, "Steps", "step", sample.at, sample.at, { kind: "turn", incomplete: true });
          edge(ownerPrompt(response), response);
        }
      }
  for (const request of requests.filter((s) => !usedRequests.has(s))) {
    const id = spanSession(request);
    if (!id)
      continue;
    const warm = prewarm(request);
    const reqAttrs = {
      kind: warm ? "startup" : "provider-request",
      timing: "native-stream",
      ...request.error ? { is_error: true } : {},
      ...!warm ? { incomplete: true, reason: "completion_not_received" } : {}
    };
    const responseId = string(request.attrs.response_id ?? request.attrs["gen_ai.response.id"]).trim();
    if (responseId && responseId.length <= 200)
      reqAttrs.response_id = responseId;
    const requestId = string(request.attrs.request_id ?? request.attrs["x_request_id"] ?? request.attrs["http.request.header.x_request_id"]).trim();
    if (requestId && requestId.length <= 200)
      reqAttrs.request_id = requestId;
    const traceId = string(request.attrs.trace_id ?? request.trace).trim();
    if (traceId && traceId.length <= 200 && !/^0+$/.test(traceId))
      reqAttrs.trace_id = traceId;
    add(id, request.key, warm ? "Tracing" : "Requests", warm ? "prewarm" : "request", request.start, request.end, reqAttrs);
  }
  const scripts = new Map;
  const scriptsByCall = new Map;
  const toolSlices = [];
  for (const log of logs.filter((l) => l.attrs["event.name"] === "codex.tool_result")) {
    const id = string(log.attrs["conversation.id"]), duration = number(log.attrs.duration_ms);
    if (!sessions.has(id) || duration === undefined)
      continue;
    const call = string(log.attrs.call_id), name = string(log.attrs.tool_name) || "tool";
    if (isControl(name))
      continue;
    const native = ordered.find((s) => s.name === "code_mode.handler.execute" && s.attrs.call_id === call && spanSession(s) === id);
    const start = native?.start ?? log.at - ms(duration), end = native?.end ?? log.at;
    const source = string(log.attrs.arguments);
    if (native && (log.attrs["agentprof.control_script"] === true || captureContents && isControlScript(source)))
      continue;
    let args;
    if (captureContents && source) {
      try {
        args = JSON.parse(source);
      } catch {
        args = { code: source };
      }
    }
    const annotation = captureContents && source ? toolArgumentAnnotations(args, true) : {};
    if (annotation.truncated !== undefined) {
      annotation.args_truncated = annotation.truncated;
      delete annotation.truncated;
    }
    const output = captureContents ? string(log.attrs.output) : "";
    const exit = ["exec_command", "write_stdin", "shell", "shell_command"].includes(name) ? output.match(/(?:Process exited with code |"exit_code"\s*:\s*)(-?\d+)/) : null;
    const denied = logs.some((l) => l.attrs["event.name"] === "codex.sandbox_outcome" && l.attrs["conversation.id"] === id && l.attrs.call_id === call && l.attrs.outcome === "denied");
    const failed = log.attrs.success === false || log.attrs.success === "false" || native?.error || denied;
    const attrs = {
      kind: native ? "script" : "tool-execution",
      call_id: call,
      ...annotation,
      timing: native ? "native-span" : "native-tool-duration",
      ...failed ? { is_error: true } : native?.attrs.outcome === "completed" ? { is_error: false } : exit ? { is_error: Number(exit[1]) !== 0 } : {},
      ...exit ? { exit_code: Number(exit[1]) } : {},
      ...native ? scriptAnnotations("JavaScript", captureContents ? source : undefined) : {},
      ...native ? {} : toolOutputAnnotations(output, captureContents)
    };
    if (native?.attrs["capture.incomplete"])
      attrs.incomplete = true;
    const intent = captureContents ? object(args).description ?? object(args).justification : undefined;
    if (captureContents && typeof intent === "string" && intent)
      attrs.intent = intent;
    const slice = add(id, log.key, "Tools", name, start, end, attrs);
    if (plugin && start < first) {
      slice.start = first;
      slice.attrs.incomplete = true;
    }
    if (native) {
      scripts.set(`${id}:${native.attrs["cell.id"]}`, slice);
      if (call)
        scriptsByCall.set(`${id}:${call}`, slice);
      getSession(id).attrs.session_labels = ["scripted tools"];
    }
    toolSlices.push({ slice, log });
    edge(ownerPrompt(slice), slice);
  }
  for (const { slice, log } of toolSlices) {
    if (slice.attrs.kind === "script")
      continue;
    const call = string(slice.attrs.call_id);
    let script;
    const callSpan = call ? ordered.find((s) => s.attrs.call_id === call && s.attrs.tool_source === "code_mode" && spanSession(s) === slice.session) : undefined;
    if (callSpan) {
      const handler = ancestors(callSpan).find((a) => a.name === "code_mode.handler.execute");
      if (handler) {
        script = scriptsByCall.get(`${slice.session}:${string(handler.attrs.call_id)}`) ?? scripts.get(`${slice.session}:${handler.attrs["cell.id"]}`);
      }
    }
    if (!script) {
      const brokers = ordered.filter((s) => s.trace === log.trace && s.name === "code_mode.broker.invoke_tool" && spanSession(s) === slice.session);
      if (brokers.length === 1) {
        script = scripts.get(`${slice.session}:${brokers[0].attrs["cell.id"]}`);
      }
    }
    if (script) {
      slice.attrs.parent_call_id = script.attrs.call_id;
      edge(script, slice);
    }
    const response = responses.filter((s) => s.session === slice.session && s.start <= slice.start).sort((a, b) => compareTime(b.start, a.start))[0];
    edge(response, slice);
  }
  for (const session of sessions.values()) {
    const parent = string(session.attrs.parent_session);
    if (!parent)
      continue;
    const launch = captureContents ? toolSlices.find(({ slice, log }) => slice.session === parent && slice.name.endsWith("spawn_agent") && string(log.attrs.output).includes(session.id))?.slice : undefined;
    if (launch) {
      launch.attrs.delegation = true;
      launch.attrs.child_session = session.id;
      edge(launch, inputs.get(session.id));
    }
  }
  for (const session of sessions.values()) {
    const work = responses.filter((s) => s.session === session.id).sort((a, b) => compareTime(a.start, b.start));
    const limits = [...new Set(work.map((s) => integer(s.attrs.context_window_tokens)).filter((v) => v !== undefined))];
    if (limits.length === 1)
      session.attrs.context_window_tokens = limits[0];
    const configs = [];
    let previous = "";
    for (const response of work) {
      const attrs = { harness: "codex" };
      for (const key of ["provider", "model", "effort", "context_window_tokens"])
        if (response.attrs[key] !== undefined)
          attrs[key] = response.attrs[key];
      if (session.attrs.session_labels)
        attrs.session_labels = session.attrs.session_labels;
      const value = JSON.stringify(attrs);
      if (value === previous)
        continue;
      if (configs.length > 0)
        configs.at(-1).end = response.start;
      configs.push({ id: `config:${response.id}`, start: response.start, end: session.end, attrs });
      previous = value;
    }
    if (configs.length === 1) {
      for (const key of ["provider", "model", "effort", "context_window_tokens"]) {
        if (session.attrs[key] === undefined && configs[0].attrs[key] !== undefined)
          session.attrs[key] = configs[0].attrs[key];
      }
    } else if (configs.length > 1) {
      for (const cfg of configs)
        add(session.id, cfg.id, "Session", "run-configuration", cfg.start, cfg.end, cfg.attrs);
    }
    for (const [name, field] of [
      ["Input tokens", "input_tokens"],
      ["Output tokens", "output_tokens"],
      ["Context size", "context_tokens"],
      ["Context window", "context_window_tokens"]
    ]) {
      let total = 0;
      const cumulative = field === "input_tokens" || field === "output_tokens";
      const samples = [];
      const usage = [...work, ...compactionResponses.filter((slice) => slice.session === session.id)];
      for (const response of usage.sort((a, b) => compareTime(cumulative ? a.end : a.start, cumulative ? b.end : b.start))) {
        const value = integer(response.attrs[field]);
        if (value === undefined) {
          if (field === "context_window_tokens" && samples.length)
            samples.push({ at: response.start, value: 0 });
          continue;
        }
        total += value;
        samples.push({ at: cumulative ? response.end : response.start, value: cumulative ? total : value });
      }
      counters.push({ session: session.id, name, unit: "tokens", ...!cumulative ? { axis: "llm.context.tokens" } : {}, samples });
    }
  }
  if (!plugin && !responses.length && !toolSlices.length)
    throw new Error("No Codex model/tool telemetry captured; check the installed CLI telemetry support.");
  if (plugin)
    for (const session of sessions.values()) {
      session.start = max(first, session.start);
      session.end = min(last, session.end);
    }
  for (const { session, record } of metadata)
    if (record.type === "context_snapshot") {
      const at = isoTime(record.timestamp);
      if (at === undefined || at < first || at > last)
        continue;
      const operation = slices.filter((s) => s.session === session && s.attrs.kind === "assistant-message" && s.start <= at).sort((a, b) => compareTime(b.start, a.start))[0];
      if (operation)
        attachContext(operation, record.payload, counters, at);
    }
  const trace = writeTrace({
    capture,
    pid,
    machineId: integer(processStart.data.machineId) ?? 0,
    processName: "codex",
    processLabel: "Codex",
    category: "codex",
    mainThread: pid > 0 ? { tid: pid, name: "codex" } : undefined,
    sessions: [...sessions.values()].filter((s) => s.end >= s.start),
    slices,
    counters,
    clocks: rows.filter((r) => r.source === "clock_snapshot").map((r) => {
      const realtimeNs = ns(r.data.realtimeNs), boottimeNs = ns(r.data.boottimeNs);
      if (realtimeNs === undefined || boottimeNs === undefined)
        throw new Error("Invalid clock snapshot");
      return { realtimeNs, boottimeNs };
    })
  });
  return { trace, summary: {
    sessions: sessions.size,
    responses: responses.length,
    scripts: scripts.size,
    tools: slices.filter((slice) => slice.attrs.kind === "tool-execution").length,
    nestedTools: toolSlices.filter((t) => t.slice.attrs.parent_call_id).length,
    prewarms,
    unmeasuredResponses,
    compactions: extra.filter((slice) => slice.attrs.kind === "compaction").length,
    inputTokens: [...responses, ...compactionResponses].reduce((sum, s) => sum + (integer(s.attrs.input_tokens) ?? 0), 0),
    outputTokens: [...responses, ...compactionResponses].reduce((sum, s) => sum + (integer(s.attrs.output_tokens) ?? 0), 0),
    dropped: processEnd?.data.dropped ?? null,
    processExitCode: processEnd?.data.code ?? null,
    limitations: [
      "Context is sampled request input; reported input includes cached tokens.",
      "TTFT is retained separately from first-content timing.",
      "CPU/heap sampling is not supported."
    ]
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

// packages/codex-tracing/plugin-journal.ts
var now = () => String(BigInt(Date.now()) * 1000000n);

class Journal {
  sessionId;
  captureContents;
  output;
  directory;
  start = now();
  fd;
  bytes = 0;
  dropped = 0;
  constructor(sessionId, pid, cwd, path, captureContents = true, traceDir, auto = false) {
    this.sessionId = sessionId;
    this.captureContents = captureContents;
    if (path !== undefined && (!path.trim() || !path.endsWith(".pftrace") || path.includes("\x00")))
      throw new Error("output_path must name a .pftrace file.");
    const captureId = randomUUID();
    const ts = new Date().toISOString();
    const name = auto ? `codex-${sessionId.replace(/[^A-Za-z0-9_-]+/g, "_")}-${ts.slice(0, 10).replace(/-/g, "")}-${ts.slice(11, 19).replace(/:/g, "")}-${captureId.slice(0, 6)}.pftrace` : `codex-${ts.replace(/[:.]/g, "-")}-${captureId.slice(0, 8)}.pftrace`;
    this.output = resolve2(cwd, path ?? (traceDir ? join3(traceDir, name) : join3("agentprof-traces", name)));
    this.directory = `${this.output}.capture`;
    if (existsSync3(this.output))
      throw new Error(`Output already exists: ${this.output}`);
    mkdirSync2(dirname3(this.output), { recursive: true });
    mkdirSync2(this.directory, { mode: 448 });
    const machineId = currentMachineIdentity().id;
    this.fd = openSync(join3(this.directory, "observations.jsonl"), "wx", 384);
    this.add({ source: "process_start", timestamp: this.start, data: {
      pid,
      captureId,
      sessionId,
      output: this.output,
      machineId,
      recorder: "codex-plugin-1",
      capture_contents: this.captureContents
    } });
    this.clock();
    startDetachedSystemTraceSync(this.directory, { machineId, targetPid: pid, cwd });
  }
  clock() {
    this.add({ source: "clock_snapshot", timestamp: now(), data: Object.fromEntries(Object.entries(captureClockReadings()).map(([key, value]) => [key, String(value)])) });
  }
  add(row) {
    const safe = this.captureContents || ["process_start", "process_end", "clock_snapshot", "session_metadata"].includes(row.source) ? row : { ...row, data: row.source === "codex.hook" ? Object.fromEntries(Object.entries(row.data).filter(([key]) => [
      "hook_event_name",
      "session_id",
      "parent_session",
      "agent_id",
      "agent_type",
      "turn_id",
      "tool_name",
      "tool_use_id",
      "model",
      "source",
      "trigger",
      "prompt_length",
      "started_before_capture",
      "exit_code",
      "is_error"
    ].includes(key))) : omitContent(row.data) };
    const line = JSON.stringify(safe) + `
`;
    const size = Buffer.byteLength(line);
    if (this.bytes + size > 128 * 1024 * 1024 && row.source !== "process_end") {
      this.dropped++;
      return;
    }
    writeSync(this.fd, line);
    this.bytes += size;
  }
  flush() {
    fsyncSync(this.fd);
  }
  close(end, incomplete) {
    this.add({ source: "process_end", timestamp: end, data: { dropped: this.dropped, incomplete } });
    this.flush();
    closeSync(this.fd);
  }
}
function publish(directory, output) {
  const { rows, corruptRecords } = parseObservationJournal(readFileSync6(join3(directory, "observations.jsonl"), "utf8"));
  if (corruptRecords)
    rows.push({
      source: "recovery",
      timestamp: rows.at(-1)?.timestamp ?? now(),
      data: { incomplete: true, corrupt_records: corruptRecords }
    });
  const original = rows.find((r) => r.source === "process_start")?.data.output;
  if (!output && (typeof original !== "string" || !isAbsolute(original) || !resolve2(directory).endsWith(".pftrace.capture") || resolve2(original) !== resolve2(directory).slice(0, -".capture".length)))
    throw new Error("Invalid Codex capture identity or output path.");
  const target = output ? resolve2(output) : original;
  if (!target || !target.endsWith(".pftrace"))
    throw new Error("Missing trace output path.");
  if (existsSync3(target))
    throw new Error(`Output already exists: ${target}`);
  const result = convertObservations(rows);
  const temporary = join3(directory, `recording-${randomUUID()}.tmp`);
  writeFileSync2(temporary, result.trace, { flag: "wx", mode: 384 });
  try {
    linkSync2(temporary, target);
  } finally {
    unlinkSync2(temporary);
  }
  const sysResult = stopDetachedSystemTraceSync(directory, companionSystemTracePath(target));
  const summary = {
    output: target,
    ...result.summary,
    corruptRecords,
    ...sysResult?.saved && sysResult.path ? { systemTracePath: sysResult.path } : {},
    ...sysResult?.warning ? { systemTraceWarning: sysResult.warning } : {}
  };
  writeFileSync2(join3(directory, "summary.json"), JSON.stringify(summary, null, 2) + `
`, { mode: 384 });
  return summary;
}

// packages/codex-tracing/metadata.ts
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
async function readKnownSession(path, id, emit) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let matched = false, owner = id;
  let items = [];
  let model;
  const tracker = new ContextTracker;
  let context;
  for await (const line of lines) {
    if (line.length > 8 * 1024 * 1024)
      continue;
    let r;
    try {
      r = object(JSON.parse(line));
    } catch {
      continue;
    }
    const p = object(r.payload);
    if (r.type === "session_meta") {
      if (matched) {
        owner = "";
        continue;
      }
      if ((p.id ?? p.session_id) !== id)
        break;
      matched = true;
      const spawn = object(object(object(p.source).subagent).thread_spawn);
      emit({ session_id: id, record: { type: r.type, timestamp: r.timestamp, payload: {
        id,
        model_provider: string(p.model_provider),
        cli_version: string(p.cli_version),
        source: { subagent: { thread_spawn: { parent_thread_id: string(spawn.parent_thread_id), agent_role: string(spawn.agent_role) } } }
      } } });
    }
    if (!matched)
      continue;
    if (owner === id && r.type === "response_item") {
      if (p.type === "message")
        items.push(...transcriptItems([{ ...p, id: string(p.id) || `message:${items.length}` }]));
      if (["function_call_output", "custom_tool_call_output"].includes(string(p.type))) {
        const chars = typeof p.output === "string" ? p.output.length : JSON.stringify(p.output ?? "").length;
        items.push({
          id: `result:${p.call_id}`,
          category: "results",
          tokens: estimateContextTokens(chars),
          chars,
          source_id: string(p.call_id),
          source_kind: "tool",
          label: "Tool result"
        });
      }
      if (["function_call", "custom_tool_call"].includes(string(p.type))) {
        const chars = string(p.arguments ?? p.input).length;
        items.push({
          id: `call:${p.call_id}`,
          category: "assistant",
          tokens: estimateContextTokens(chars),
          chars,
          source_id: string(p.call_id),
          source_kind: "tool",
          label: "Tool arguments"
        });
      }
    }
    if (owner === id && r.type === "compacted") {
      items = Array.isArray(p.replacement_history) ? p.replacement_history.flatMap((m, i) => transcriptItems([{ ...object(m), id: `compact:${i}` }])) : [];
      if (typeof p.message === "string")
        items.push({
          id: "summary",
          category: "summaries",
          chars: p.message.length,
          tokens: estimateContextTokens(p.message.length),
          label: "Compaction summary"
        });
    }
    if (r.type === "turn_context" && owner === id)
      model = string(p.model) || undefined;
    if (r.type === "turn_context")
      context = {
        type: r.type,
        timestamp: r.timestamp,
        payload: { model: p.model, effort: p.effort, turn_id: p.turn_id }
      };
    if (r.type === "token_usage_record") {
      owner = string(p.thread_id);
      if (owner === id && context && object(context.payload).turn_id === p.turn_id) {
        model = string(object(context.payload).model) || undefined;
        emit({ session_id: id, record: context });
        context = undefined;
      }
    }
    if (r.type === "event_msg" && p.type === "token_count" && owner === id) {
      const info = object(p.info);
      if (items.length)
        emit({ session_id: id, record: {
          type: "context_snapshot",
          timestamp: r.timestamp,
          payload: tracker.snapshot(items, {
            stage: "transcript-observed",
            basis: "chars/4",
            coverage: "partial",
            model,
            window_tokens: typeof info.model_context_window === "number" ? info.model_context_window : undefined
          })
        } });
      emit({ session_id: id, record: { type: r.type, timestamp: r.timestamp, payload: {
        type: "token_count",
        info: {
          model_context_window: info.model_context_window,
          last_token_usage: info.last_token_usage,
          total_token_usage: info.total_token_usage
        }
      } } });
    }
  }
  return matched;
}

// packages/agent-tracing/drive.ts
import { createHash as createHash2, randomBytes as randomBytes2, randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync4, mkdirSync as mkdirSync3, readFileSync as readFileSync7, renameSync, rmSync as rmSync2, writeFileSync as writeFileSync3 } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir as homedir2 } from "node:os";
import { basename as basename2, dirname as dirname4, join as join4 } from "node:path";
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
    return join4(xdg, "agentprof", "drive.json");
  const home = env.HOME?.trim() || homedir2();
  return join4(home, ".config", "agentprof", "drive.json");
}
function readDriveConfig(env = process.env) {
  const file = driveConfigPath(env);
  if (!existsSync4(file))
    return { version: 1 };
  try {
    const parsed = JSON.parse(readFileSync7(file, "utf8"));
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
  const dir = dirname4(file);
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
  const bytes = readFileSync7(filePath);
  const name = options.name ?? basename2(filePath);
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
  if (!existsSync4(tracePath)) {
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

// packages/codex-tracing/plugin-collector.ts
var validId = (id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

class Collector {
  state;
  drainMs;
  captureContents;
  identity;
  sessions = new Map;
  pendingGenerations = new Map;
  captures = new Map;
  terminalResults = new Map;
  routes = new Map;
  pending = new Map;
  pendingBytes = 0;
  spans = new Map;
  lastClock = Date.now();
  constructor(state, drainMs = 7000, captureContents = true, identity = { start: processStartMarker, same: sameProcess }) {
    this.state = state;
    this.drainMs = drainMs;
    this.captureContents = captureContents;
    this.identity = identity;
    mkdirSync4(state, { recursive: true, mode: 448 });
  }
  recordState(id, value) {
    writeFileSync4(join5(this.state, `${id}.json`), JSON.stringify(value), { mode: 384 });
  }
  rememberTerminal(id, result) {
    this.terminalResults.set(id, result);
    if (this.terminalResults.size > 256)
      this.terminalResults.delete(this.terminalResults.keys().next().value);
  }
  status(id) {
    if (!validId(id))
      throw new Error("Missing current Codex session identity.");
    const capture = this.captureFor(id);
    if (capture)
      return {
        state: capture.end ? "saving" : "recording",
        output: capture.journal.output,
        session_id: capture.journal.sessionId,
        native_telemetry_received: capture.telemetry
      };
    const terminal = this.terminalResults.get(id);
    if (terminal)
      return terminal;
    const path = join5(this.state, `${id}.json`);
    if (existsSync5(path)) {
      const status = JSON.parse(readFileSync8(path, "utf8"));
      if (["recording", "saving"].includes(status.state) && typeof status.output === "string") {
        const directory = `${status.output}.capture`, summary = join5(directory, "summary.json");
        try {
          if (existsSync5(status.output) && existsSync5(summary))
            return { state: "saved", ...JSON.parse(readFileSync8(summary, "utf8")) };
        } catch {}
        const error = join5(directory, "error.txt");
        try {
          if (existsSync5(error))
            return {
              state: "error",
              output: status.output,
              journal: directory,
              error: readFileSync8(error, "utf8").trim()
            };
        } catch {}
      }
      if (["recording", "saving"].includes(status.state))
        return {
          ...status,
          state: "interrupted",
          message: "Recorder restarted. Recover the retained capture journal."
        };
      return status;
    }
    return { state: "idle", session_id: id };
  }
  captureFor(id) {
    const seen = new Set;
    while (id && !seen.has(id)) {
      seen.add(id);
      const capture = this.captures.get(id);
      if (capture)
        return capture;
      id = this.sessions.get(id)?.parent ?? "";
    }
  }
  add(capture, row) {
    if (capture.end && BigInt(row.timestamp) > BigInt(capture.end))
      return;
    capture.journal.add(row);
  }
  start(id, output, requestedContents = this.captureContents, options) {
    const session = this.sessions.get(id);
    if (!session || session.ended)
      throw new Error("No live Codex session. Enable and trust the Agent Profiler hooks.");
    if (session.parent)
      throw new Error("Start recording in the primary session; its subagents share the trace.");
    const existing = this.captureFor(id);
    if (existing) {
      if (existing.end)
        throw new Error("The previous recording is still being saved.");
      if (output)
        throw new Error(`Already recording to ${existing.journal.output}`);
      return this.status(id);
    }
    const policy = this.captureContents && session.captureContents !== false && requestedContents;
    const journal = new Journal(id, session.pid, session.cwd, output, policy, options?.traceDir ?? session.tracingDir, options?.auto === true);
    journal.dropped += session.skippedEvents ?? 0;
    session.skippedEvents = 0;
    const capture = { journal, sessions: new Set([id]), telemetry: false };
    this.terminalResults.delete(id);
    this.captures.set(id, capture);
    for (const item of this.sessions.values()) {
      if (this.captureFor(item.id) !== capture || item.ended)
        continue;
      capture.sessions.add(item.id);
      journal.add({ source: "codex.hook", timestamp: journal.start, data: {
        hook_event_name: "SessionStart",
        session_id: item.id,
        model: item.model,
        parent_session: item.parent,
        source: "recording"
      } });
      if (item.prompt)
        journal.add({
          ...item.prompt,
          timestamp: journal.start,
          data: { ...item.prompt.data, started_before_capture: true }
        });
    }
    journal.flush();
    const status = this.status(id);
    this.recordState(id, status);
    return status;
  }
  stop(id, incomplete = false) {
    const capture = this.captureFor(id);
    if (!capture)
      return this.status(id);
    if (capture.journal.sessionId !== id)
      throw new Error("Stop the recording from its primary session.");
    if (capture.saving)
      return this.status(id);
    capture.end = now();
    const saving = this.status(id);
    try {
      this.recordState(id, saving);
    } catch {}
    capture.saving = (async () => {
      try {
        await delay(this.drainMs);
        this.flushPending();
        for (const sessionId of capture.sessions) {
          const path = this.sessions.get(sessionId)?.transcript;
          if (!path)
            continue;
          try {
            await readKnownSession(path, sessionId, (data) => capture.journal.add({ source: "session_metadata", timestamp: now(), data }));
          } catch {
            capture.journal.dropped++;
          }
        }
        capture.journal.close(capture.end, incomplete);
        const summary = publish(capture.journal.directory);
        const upload = await autoUploadTrace(summary.output);
        const result = {
          state: "saved",
          ...summary,
          ...upload.uploaded && upload.link ? { driveLink: upload.link, driveFileId: upload.fileId } : {},
          ...upload.warning ? { driveWarning: upload.warning } : {}
        };
        try {
          this.recordState(id, result);
          this.terminalResults.delete(id);
        } catch {
          this.rememberTerminal(id, result);
        }
        return result;
      } catch (error) {
        const result = {
          state: "error",
          output: capture.journal.output,
          journal: capture.journal.directory,
          error: String(error)
        };
        try {
          this.recordState(id, result);
          this.terminalResults.delete(id);
        } catch {
          this.rememberTerminal(id, result);
        }
        try {
          writeFileSync4(join5(capture.journal.directory, "error.txt"), String(error), { mode: 384 });
        } catch {}
        return result;
      } finally {
        const waiting = [...this.pendingGenerations].filter(([pendingId]) => this.captureFor(pendingId) === capture);
        this.captures.delete(id);
        for (const [pendingId, pending] of waiting) {
          this.pendingGenerations.delete(pendingId);
          this.sessions.set(pendingId, pending);
          if (pending.autoStart && !pending.parent && !pending.ended)
            try {
              this.start(pendingId, undefined, this.captureContents, { auto: pending.autoTrace === true });
            } catch {}
        }
      }
    })();
    return saving;
  }
  async hook(data, pid, timestamp, autoStart = false, requestedContents = this.captureContents, reportedMarker, autoTrace, tracingDir) {
    const event = string(data.hook_event_name);
    if (data.agent_id && !["SubagentStart", "SubagentStop"].includes(event))
      data = { ...data, parent_session: data.session_id, session_id: data.agent_id };
    const id = string(data.session_id);
    if (!validId(id) || !Number.isInteger(pid) || pid <= 0)
      throw new Error("Invalid hook identity.");
    let session = this.sessions.get(id);
    const marker = reportedMarker && /^\d+$/.test(reportedMarker) ? reportedMarker : this.identity.start(pid);
    const pending = this.pendingGenerations.get(id);
    if (pending) {
      if (pending.pid !== pid || pending.processStartMarker && marker && pending.processStartMarker !== marker)
        throw new Error("Another Codex process generation is waiting for its prior recording to save.");
      if (data.transcript_path)
        pending.transcript = string(data.transcript_path);
      if (data.model)
        pending.model = string(data.model);
      if (event === "SessionEnd")
        pending.ended = true;
      if (event === "UserPromptSubmit") {
        const command = string(data.prompt).trim();
        if (/^tracing status$/.test(command))
          return { decision: "block", reason: "Agent Profiler: previous recording is saving; use tracing_status to check publication." };
        if (/^tracing (?:start|stop)(?:\s|$)/.test(command))
          return { decision: "block", reason: "Agent Profiler: previous recording is saving. Retry this control after publication." };
        if (pending.prompt)
          pending.skippedEvents = (pending.skippedEvents ?? 0) + 1;
        pending.prompt = { source: "codex.hook", timestamp, data: pending.captureContents ? data : { ...data, prompt: undefined, prompt_length: string(data.prompt).length } };
      } else if (event !== "SessionStart")
        pending.skippedEvents = (pending.skippedEvents ?? 0) + 1;
      return {};
    }
    const changed = !!session && (session.pid !== pid || !!session.processStartMarker && !!marker && session.processStartMarker !== marker);
    if (changed) {
      if (event !== "SessionStart")
        throw new Error("Codex process generation changed; start a new session before recording more work.");
      const previous = this.captureFor(id);
      if (previous && !previous.end)
        this.stop(previous.journal.sessionId, true);
      if (previous) {
        this.pendingGenerations.set(id, {
          id,
          pid,
          processStartMarker: marker,
          cwd: string(data.cwd),
          transcript: string(data.transcript_path),
          model: string(data.model),
          parent: session?.parent,
          captureContents: requestedContents && this.captureContents,
          autoTrace,
          tracingDir,
          autoStart: (autoTrace === true || autoTrace !== false && autoStart) && ["startup", "resume"].includes(string(data.source))
        });
        return { systemMessage: "Previous Agent Profiler recording is saving; this Codex process can record after publication." };
      }
      session = undefined;
    }
    const firstStart = !session || session.ended;
    if (!session) {
      session = { id, pid, processStartMarker: marker, cwd: string(data.cwd), transcript: string(data.transcript_path), model: string(data.model) };
      this.sessions.set(id, session);
    }
    session.captureContents = session.captureContents !== false && requestedContents && this.captureContents;
    if (autoTrace !== undefined)
      session.autoTrace = autoTrace;
    if (tracingDir !== undefined)
      session.tracingDir = tracingDir === "" ? undefined : tracingDir;
    const liveCapture = this.captureFor(id);
    if (session.captureContents === false && liveCapture)
      liveCapture.journal.captureContents = false;
    session.pid = pid;
    session.processStartMarker = marker ?? session.processStartMarker;
    if (data.cwd)
      session.cwd = string(data.cwd);
    if (data.transcript_path && event !== "SubagentStart")
      session.transcript = string(data.transcript_path);
    if (data.model && event !== "SubagentStart")
      session.model = string(data.model);
    if (data.parent_session)
      session.parent = string(data.parent_session);
    if (event === "SessionStart")
      session.ended = false;
    const driveHint = event === "SessionStart" && firstStart && !session.parent && string(data.source) === "startup" ? driveSetupHint(process.env, "tracing drive dismiss") : undefined;
    if (event === "SessionStart" && firstStart && (session.autoTrace === true || session.autoTrace !== false && autoStart) && ["startup", "resume"].includes(string(data.source))) {
      const result = this.start(id, undefined, this.captureContents, { auto: session.autoTrace === true });
      const msg = `Agent Profiler: recording to ${result.output}`;
      return { systemMessage: driveHint ? `${driveHint}
${msg}` : msg };
    }
    if (driveHint)
      return { systemMessage: driveHint };
    if (event === "UserPromptSubmit") {
      const driveControl = string(data.prompt).trim().match(/^tracing drive(?:\s+(status|dismiss))?$/);
      if (driveControl) {
        const sub = driveControl[1] ?? "status";
        const msg = sub === "dismiss" ? `Google Drive startup hint hidden (${dismissDriveSetup()}).` : formatDriveStatus(readDriveConfig(), driveConfigPath());
        return { decision: "block", reason: `Agent Profiler: ${msg}` };
      }
      const control = string(data.prompt).trim().match(/^tracing (start|stop|status)(?:\s+(.+))?$/);
      if (control) {
        const capture = this.captureFor(id);
        const observation = { source: "codex.control", timestamp, data: {
          session_id: id,
          turn_id: data.turn_id,
          action: control[1],
          prompt_length: Buffer.byteLength(string(data.prompt))
        } };
        if (capture && !capture.end)
          capture.journal.add(observation);
        let result;
        try {
          result = control[1] === "start" ? this.start(id, control[2]) : control[1] === "stop" ? this.stop(id) : this.status(id);
        } catch (error) {
          result = { state: "error", error: String(error) };
        }
        if (!capture && control[1] === "start")
          this.captureFor(id)?.journal.add(observation);
        const status = object(result);
        const driveSuffix = status.driveLink ? `
Open in UI: ${status.driveLink}` : status.driveWarning ? `
${status.driveWarning}` : "";
        const savingDriveNote = status.state === "saving" && isAutoUploadEnabled(readDriveConfig()) ? " (uploading to Google Drive; run tracing status for the UI link)" : "";
        const message = status.state === "recording" ? `Recording to ${status.output}` : status.state === "saved" ? `Saved ${status.output}${driveSuffix}` : status.state === "saving" ? `Saving ${status.output}${savingDriveNote}` : status.state === "idle" ? "Not recording." : string(status.error) || string(status.message);
        return { decision: "block", reason: `Agent Profiler: ${message}` };
      }
      session.prompt = { source: "codex.hook", timestamp, data: session.captureContents ? data : { ...data, prompt: undefined, prompt_length: string(data.prompt).length } };
    }
    if (event === "SubagentStart" || event === "SubagentStop") {
      const childId = string(data.agent_id);
      if (validId(childId)) {
        let child = this.sessions.get(childId);
        if (!child) {
          child = { ...session, id: childId, prompt: undefined, transcript: "" };
          this.sessions.set(childId, child);
        }
        child.parent = id;
        child.ended = event === "SubagentStop";
        if (event === "SubagentStart" && data.transcript_path)
          child.transcript = string(data.transcript_path);
        if (data.model)
          child.model = string(data.model);
        if (data.agent_transcript_path)
          child.transcript = string(data.agent_transcript_path);
      }
    }
    const capture = this.captureFor(id);
    if (capture && !capture.end) {
      capture.sessions.add(id);
      if (data.agent_id)
        capture.sessions.add(string(data.agent_id));
      const response = object(data.tool_response);
      this.add(capture, { source: "codex.hook", timestamp, data: session.captureContents && capture.journal.captureContents ? data : {
        ...data,
        prompt: undefined,
        prompt_length: typeof data.prompt === "string" ? data.prompt.length : data.prompt_length,
        ...typeof response.exit_code === "number" ? { exit_code: response.exit_code } : {},
        ...typeof response.isError === "boolean" ? { is_error: response.isError } : {}
      } });
    }
    if (event === "Stop" || event === "Interrupt")
      session.prompt = undefined;
    if (event === "SessionEnd") {
      session.ended = true;
      if (capture && !capture.end && capture.journal.sessionId === id)
        this.stop(id);
    }
    this.flushPending();
    return {};
  }
  ingest(data) {
    if ([...this.captures.values()].some((c) => !c.journal.captureContents))
      tagControlScripts(data);
    const parsed = readOtel([{ source: "otel", timestamp: now(), data: omitContent(data) }]);
    const remember = (trace, id) => {
      if (!trace || !id)
        return;
      const ids = this.routes.get(trace) ?? new Set;
      ids.add(id);
      this.routes.set(trace, ids);
    };
    for (const log of parsed.logs)
      remember(log.trace, string(log.attrs["conversation.id"]));
    for (const span of parsed.spans.values()) {
      remember(span.trace, string(span.attrs["conversation.id"]) || string(span.attrs["thread.id"]));
      this.spans.set(span.key, { ...span, attrs: {
        "conversation.id": string(span.attrs["conversation.id"]),
        "thread.id": string(span.attrs["thread.id"])
      } });
    }
    for (const resource of array(data.resourceLogs))
      for (const scope of array(object(resource).scopeLogs))
        for (const log of array(object(scope).logRecords)) {
          const attrs = attributes(object(log).attributes), id = string(attrs["conversation.id"]);
          const capture = this.captureFor(id);
          if (!capture)
            continue;
          const row = { source: "/v1/logs", timestamp: now(), data: { resourceLogs: [{ scopeLogs: [{ logRecords: [log] }] }] } };
          const at = ns(object(log).timeUnixNano) || isoTime(attrs["event.timestamp"]);
          if (at === undefined || at < BigInt(capture.journal.start) || capture.end && at > BigInt(capture.end))
            continue;
          capture.sessions.add(id);
          capture.telemetry = true;
          capture.journal.add(row);
        }
    for (const resource of array(data.resourceSpans))
      for (const scope of array(object(resource).scopeSpans))
        for (const wire of array(object(scope).spans)) {
          const value = object(wire), key = `${value.traceId}:${value.spanId}`, span = parsed.spans.get(key);
          if (span) {
            const bytes = Buffer.byteLength(JSON.stringify(omitContent(wire))) + array(value.attributes).reduce((total, raw) => {
              const text = object(object(raw).value).stringValue;
              return total + (typeof text === "string" ? text.length * 6 : 0);
            }, 0);
            this.pendingBytes += bytes - (this.pending.get(key)?.bytes ?? 0);
            this.pending.set(key, { span, wire, bytes });
          }
        }
    this.flushPending();
    if (this.pending.size > 8192 || this.pendingBytes > 16 * 1024 * 1024 || this.spans.size > 32768 || this.routes.size > 32768) {
      for (const capture of this.captures.values())
        capture.journal.dropped++;
      this.pending.clear();
      this.pendingBytes = 0;
      this.spans.clear();
      this.routes.clear();
    }
    if (!this.captures.size) {
      this.pending.clear();
      this.pendingBytes = 0;
      this.spans.clear();
      this.routes.clear();
    }
  }
  flushPending() {
    for (const [key, { span, wire, bytes }] of this.pending) {
      let parent = span, id = "";
      const seen = new Set;
      while (parent && !seen.has(parent.key)) {
        seen.add(parent.key);
        id = string(parent.attrs["conversation.id"]) || string(parent.attrs["thread.id"]);
        if (id)
          break;
        parent = this.spans.get(parent.parent);
      }
      const route = this.routes.get(span.trace);
      if (!id && route?.size === 1)
        id = [...route][0];
      if (!id)
        continue;
      const capture = this.captureFor(id);
      if (capture && span.end >= BigInt(capture.journal.start) && (!capture.end || span.start <= BigInt(capture.end))) {
        capture.sessions.add(id);
        capture.telemetry = true;
        const value = object(wire);
        const attrs = [...array(value.attributes), { key: "conversation.id", value: { stringValue: id } }];
        capture.journal.add({ source: "/v1/traces", timestamp: now(), data: { resourceSpans: [{ scopeSpans: [{ spans: [{ ...value, attributes: attrs }] }] }] } });
      }
      this.pending.delete(key);
      this.pendingBytes -= bytes;
    }
  }
  tick() {
    for (const capture of this.captures.values())
      if (!capture.end) {
        capture.journal.flush();
        if (Date.now() - this.lastClock >= 60000)
          capture.journal.clock();
        const root = this.sessions.get(capture.journal.sessionId);
        if (root && !this.identity.same(root.pid, root.processStartMarker)) {
          root.ended = true;
          this.stop(root.id, true);
        }
      }
    if (Date.now() - this.lastClock >= 60000)
      this.lastClock = Date.now();
    for (const [id, session] of this.sessions)
      if (!this.captureFor(id) && (session.ended || !this.identity.same(session.pid, session.processStartMarker)))
        this.sessions.delete(id);
  }
}
async function serve(state, runConnection, persist = writeFileSync4) {
  const connection = runConnection ?? readConnection(state), collector = new Collector(state, runConnection?.socket ? 500 : 7000);
  const build = createHash3("sha256").update(readFileSync8(fileURLToPath(import.meta.url))).digest("hex");
  let timer, lastActivity = Date.now();
  const server = createServer2(async (request, response) => {
    const reply = (status, data) => {
      response.writeHead(status, {
        "content-type": "application/json",
        ...connection.generation ? { "x-agentprof-generation": connection.generation } : {},
        "x-agentprof-build": build
      });
      response.end(JSON.stringify(data));
    };
    if (request.method !== "POST" || request.headers.authorization !== `Bearer ${connection.token}`)
      return reply(403, { error: "Forbidden" });
    lastActivity = Date.now();
    try {
      let bytes = 0;
      const chunks = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) {
          reply(413, { error: "Request too large" });
          return;
        }
        chunks.push(chunk);
      }
      let body = Buffer.concat(chunks);
      if (request.headers["content-encoding"] === "gzip")
        body = gunzipSync(body, { maxOutputLength: 8 * 1024 * 1024 });
      const data = object(JSON.parse(body.toString("utf8")));
      if (request.url === "/health")
        return reply(200, {
          ready: true,
          generation: connection.generation,
          build,
          active_captures: collector.captures.size
        });
      if (request.url === "/shutdown") {
        if (runConnection)
          return reply(409, { error: "The plugin receiver exits when its Codex sessions end." });
        if (collector.captures.size)
          return reply(409, { error: "Recording is still active." });
        reply(200, { stopping: true });
        setTimeout(() => {
          if (timer)
            clearInterval(timer);
          server.close();
        }, 0);
        return;
      }
      if ((request.url === "/v1/logs" || request.url === "/v1/traces") && !runConnection?.socket) {
        collector.ingest(data);
        return reply(200, {});
      }
      if (request.url === "/hook")
        return reply(200, await collector.hook(object(data.hook), Number(data.pid), string(data.timestamp), data.auto_start === true, data.capture_contents !== false, string(data.process_start_marker) || undefined, data.auto_trace === true ? true : data.auto_trace === false ? false : undefined, typeof data.tracing_dir === "string" ? data.tracing_dir : undefined));
      const id = string(data.session_id);
      if (request.url === "/start")
        return reply(200, collector.start(id, typeof data.output_path === "string" ? data.output_path : undefined, data.capture_contents !== false));
      if (request.url === "/stop")
        return reply(200, collector.stop(id));
      if (request.url === "/status")
        return reply(200, collector.status(id));
      reply(404, { error: "Unknown operation" });
    } catch (error) {
      reply(400, { error: String(error) });
    }
  });
  server.requestTimeout = 12000;
  await new Promise((done, reject) => {
    server.once("error", reject);
    if (connection.socket)
      server.listen(connection.socket, done);
    else
      server.listen(connection.port, "127.0.0.1", done);
  });
  let published = false;
  try {
    if (runConnection) {
      if (connection.socket)
        chmodSync2(connection.socket, 384);
      persist(join5(state, "connection.json"), JSON.stringify({ ...connection, run: true }), { flag: "wx", mode: 384 });
      published = true;
    }
    persist(join5(state, "receiver-owner.json"), JSON.stringify({
      pid: process.pid,
      marker: processStartMarker(process.pid),
      generation: connection.generation
    }), { mode: 384 });
    timer = setInterval(() => {
      collector.tick();
      if (runConnection?.socket && !collector.captures.size && !collector.sessions.size && Date.now() - lastActivity > 2500)
        shutdown();
    }, 1000);
  } catch (error) {
    await new Promise((done) => server.close(() => done()));
    if (published)
      try {
        unlinkSync3(join5(state, "connection.json"));
      } catch {}
    throw error;
  }
  async function shutdown() {
    if (timer)
      clearInterval(timer);
    if (server.listening)
      await new Promise((done, reject) => {
        server.close((error) => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : done());
      });
    if (connection.socket) {
      try {
        unlinkSync3(connection.socket);
      } catch {}
      try {
        rmdirSync(dirname5(connection.socket));
      } catch {}
    }
    try {
      const current = readConnection(state);
      if (current.generation === connection.generation) {
        unlinkSync3(join5(state, "connection.json"));
        unlinkSync3(join5(state, "receiver-owner.json"));
      }
    } catch {}
  }
  return { server, collector, close: shutdown };
}

// packages/agent-tracing/lease.ts
import { existsSync as existsSync6, mkdirSync as mkdirSync5, readFileSync as readFileSync9, realpathSync, renameSync as renameSync2, rmSync as rmSync3, statSync as statSync3, writeFileSync as writeFileSync5 } from "node:fs";
import { join as join6, win32 } from "node:path";
import { randomUUID as randomUUID3, createHash as createHash4 } from "node:crypto";
import { setTimeout as delay2 } from "node:timers/promises";
import { spawn as spawn2 } from "node:child_process";
function reaperCommand(path, timeoutMs, platform = process.platform) {
  const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
  const command = 'printf "READY\\n"; cat >/dev/null';
  if (platform === "win32") {
    let parent = win32.dirname(path);
    try {
      parent = realpathSync.native(parent);
    } catch {}
    const canonical = win32.join(parent, win32.basename(path)).toLowerCase();
    const name = `Global\\agentprof_${createHash4("sha256").update(canonical).digest("hex").slice(0, 32)}`;
    const powershell = `$m = [System.Threading.Mutex]::new($false, '${name}'); ` + `$locked = $false; try {$locked = $m.WaitOne(${timeoutMs})} ` + `catch [System.Threading.AbandonedMutexException] {$locked = $true}; ` + `if (!$locked) {exit 2}; [Console]::Out.WriteLine('READY'); ` + `[Console]::In.ReadToEnd() | Out-Null; $m.ReleaseMutex(); $m.Dispose()`;
    return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", powershell]];
  }
  if (platform === "darwin")
    return ["lockf", ["-t", seconds, `${path}.reaper.lock`, "sh", "-c", command]];
  return ["flock", ["-x", "-w", seconds, `${path}.reaper.lock`, "sh", "-c", command]];
}
async function acquireReaper(path, timeoutMs) {
  const [binary, args] = reaperCommand(path, timeoutMs);
  const child = spawn2(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Timed out waiting for stale-owner recovery lock"));
    }, timeoutMs + 1000);
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (/READY\r?\n/.test(output)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Stale-owner recovery lock failed (${code}): ${stderr}`));
    });
  });
  return () => {
    child.stdin.end();
  };
}
async function acquireDirectoryLease(path, timeoutMs = 5000) {
  const nonce = randomUUID3(), deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      mkdirSync5(path, { mode: 448 });
      try {
        writeFileSync5(join6(path, "owner.json"), JSON.stringify({
          pid: process.pid,
          marker: processStartMarker(process.pid),
          nonce
        }), { flag: "wx", mode: 384 });
      } catch (error) {
        rmSync3(path, { recursive: true, force: true });
        throw error;
      }
      const owner = statSync3(path);
      return () => {
        try {
          const current = statSync3(path), stored = JSON.parse(readFileSync9(join6(path, "owner.json"), "utf8"));
          if (current.dev !== owner.dev || current.ino !== owner.ino || stored.nonce !== nonce)
            return;
          const quarantine = `${path}.release-${nonce}`;
          renameSync2(path, quarantine);
          const moved = statSync3(quarantine);
          if (moved.dev === owner.dev && moved.ino === owner.ino)
            rmSync3(quarantine, { recursive: true, force: true });
          else if (!existsSync6(path))
            renameSync2(quarantine, path);
        } catch {}
      };
    } catch (error) {
      if (error.code !== "EEXIST")
        throw error;
      try {
        const before = statSync3(path);
        let stale = false;
        try {
          const owner = JSON.parse(readFileSync9(join6(path, "owner.json"), "utf8"));
          stale = typeof owner.pid === "number" && !sameProcess(owner.pid, owner.marker);
        } catch {
          stale = Date.now() - before.mtimeMs > 15000;
        }
        if (stale) {
          const releaseReaper = await acquireReaper(path, timeoutMs);
          try {
            const current = statSync3(path);
            let stillStale = false;
            try {
              const owner = JSON.parse(readFileSync9(join6(path, "owner.json"), "utf8"));
              stillStale = typeof owner.pid === "number" && !sameProcess(owner.pid, owner.marker);
            } catch {
              stillStale = Date.now() - current.mtimeMs > 15000;
            }
            if (stillStale && current.dev === before.dev && current.ino === before.ino && current.mtimeMs === before.mtimeMs) {
              const quarantine = `${path}.stale-${nonce}`;
              renameSync2(path, quarantine);
              rmSync3(quarantine, { recursive: true, force: true });
            }
          } finally {
            releaseReaper();
          }
          continue;
        }
      } catch (error) {
        if (error.code !== "ENOENT")
          throw error;
      }
      await delay2(50);
    }
  }
  throw new Error(`Timed out waiting for receiver lease: ${path}`);
}

// packages/codex-tracing/plugin.ts
var script = fileURLToPath2(import.meta.url);
var buildId = createHash5("sha256").update(readFileSync10(script)).digest("hex");
var captureContents = captureContentsEnabled(process.env.AGENTPROF_CAPTURE_CONTENTS);
var args = process.argv.slice(2);
var command = args.shift();
function option(name) {
  const index = args.indexOf(name);
  if (index < 0)
    return;
  const value = args[index + 1];
  if (!value)
    throw new Error(`Missing value for ${name}`);
  args.splice(index, 2);
  return value;
}
var state = resolve3(option("--state") ?? stateDirectory(option("--plugin-data")));

class TransportError extends Error {
}
var portBound = (port) => new Promise((resolve) => {
  const client = connect({ host: "127.0.0.1", port });
  let done = false;
  const finish = (bound) => {
    if (done)
      return;
    done = true;
    client.destroy();
    resolve(bound);
  };
  client.once("connect", () => finish(true));
  client.once("error", (error) => finish(error.code !== "ECONNREFUSED"));
  client.setTimeout(200, () => finish(true));
});
function ownerConnection() {
  if (!existsSync7(join7(state, "connection.json")))
    return;
  const connection = readConnection(state);
  if (!connection.run || !connection.socket)
    throw new Error("An old fixed-endpoint profile must be migrated before recording. Close old Codex sessions and run agentprof-codex install --migrate.");
  try {
    const owner = JSON.parse(readFileSync10(join7(state, "receiver-owner.json"), "utf8"));
    if (owner.generation === connection.generation && Number.isSafeInteger(owner.pid) && sameProcess(owner.pid, owner.marker))
      return connection;
  } catch {}
}
async function request(path, data, connection) {
  if (!connection.socket || !ownerConnection())
    throw new TransportError("No plugin receiver owns this socket.");
  const body = JSON.stringify({ ...object(data), capture_contents: captureContents });
  const response = await new Promise((done, reject) => {
    const client = httpRequest2({
      socketPath: connection.socket,
      path,
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${connection.token}` },
      timeout: 12000
    }, (reply) => {
      let text = "";
      reply.on("data", (chunk) => {
        text += chunk;
        if (text.length > 1024 * 1024)
          reply.destroy();
      });
      reply.once("end", () => done({ status: reply.statusCode ?? 0, headers: reply.headers, text }));
      reply.once("error", (error) => reject(new TransportError(String(error))));
    });
    client.once("timeout", () => client.destroy(new TransportError("Recorder request timed out.")));
    client.once("error", (error) => reject(new TransportError(String(error))));
    client.end(body);
  });
  if (response.headers["x-agentprof-generation"] !== connection.generation || response.headers["x-agentprof-build"] !== buildId)
    throw new Error("Plugin receiver does not match this installed runtime.");
  const result = object(JSON.parse(response.text));
  if (response.status >= 400)
    throw new Error(string(result.error) || `Recorder returned ${response.status}`);
  return result;
}
async function ensureReceiver() {
  const current = ownerConnection();
  if (current)
    return current;
  mkdirSync6(state, { recursive: true, mode: 448 });
  const release = await acquireDirectoryLease(join7(state, "receiver-lifecycle.lock"), 1e4);
  try {
    const live = ownerConnection();
    if (live)
      return live;
    if (existsSync7(join7(state, "connection.json"))) {
      const previous = readConnection(state);
      if (previous.socket) {
        try {
          unlinkSync4(previous.socket);
        } catch {}
        try {
          rmdirSync2(dirname6(previous.socket));
        } catch {}
      }
      unlinkSync4(join7(state, "connection.json"));
    }
    try {
      unlinkSync4(join7(state, "receiver-owner.json"));
    } catch {}
    const log = openSync2(join7(state, "receiver.log"), "a", 384);
    let child;
    try {
      child = spawn3(process.execPath, [script, "serve", "--state", state], { detached: true, windowsHide: true, stdio: ["ignore", log, log] });
    } finally {
      closeSync2(log);
    }
    await new Promise((done, reject) => {
      child.once("spawn", done);
      child.once("error", reject);
    });
    child.unref();
    for (let attempt = 0;attempt < 100; attempt++) {
      const connection = ownerConnection();
      if (connection)
        try {
          if ((await request("/health", {}, connection)).build === buildId)
            return connection;
        } catch {}
      await delay3(50);
    }
    throw new Error("Plugin receiver did not start. Check agentprof/receiver.log in the Codex home.");
  } finally {
    release();
  }
}
async function requestWithReceiver(path, data) {
  const connection = await ensureReceiver();
  try {
    return await request(path, data, connection);
  } catch (error) {
    if (!(error instanceof TransportError))
      throw error;
    for (let attempt = 0;attempt < 40; attempt++) {
      if (!ownerConnection())
        return request(path, data, await ensureReceiver());
      await delay3(50);
    }
    throw error;
  }
}
var tools = ["start", "stop", "status"].map((action) => ({
  name: `tracing_${action}`,
  description: action === "start" ? "Start a local Agent Profiler recording of this Codex session and its subagents. Returns the trace output path." : action === "stop" ? "Stop this recording and begin saving asynchronously. Returns a saving state and output path immediately; call tracing_status later to confirm saved or error." : "Get this session’s recording state and trace path.",
  inputSchema: { type: "object", properties: action === "start" ? { output_path: { type: "string", description: "Optional new .pftrace path, relative to the session working directory." } } : {}, additionalProperties: false },
  annotations: { readOnlyHint: action === "status", destructiveHint: false, openWorldHint: false }
}));
async function mcp() {
  const lines = createInterface2({ input: process.stdin, crlfDelay: Infinity });
  const reply = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  const handle = async (message) => {
    if (message.id === undefined)
      return;
    const params = object(message.params);
    if (message.method === "initialize")
      return reply(message.id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "agentprof", version: "0.2.0" }
      });
    if (message.method === "tools/list")
      return reply(message.id, { tools });
    if (message.method === "ping")
      return reply(message.id, {});
    if (message.method !== "tools/call")
      return console.log(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Method not found" }
      }));
    try {
      const name = string(params.name);
      if (!tools.some((tool) => tool.name === name))
        throw new Error("Unknown tracing tool.");
      const metadata = object(params._meta);
      const id = string(metadata.threadId) || string(object(metadata["x-codex-turn-metadata"]).thread_id);
      if (!id)
        throw new Error("Codex did not supply the current session identity. Requires Codex CLI 0.160.0 or compatible.");
      const result = await requestWithReceiver(`/${name.slice("tracing_".length)}`, { ...object(params.arguments), session_id: id });
      reply(message.id, { content: [{ type: "text", text: JSON.stringify(result) }], isError: result.state === "error" });
    } catch (error) {
      reply(message.id, { isError: true, content: [{ type: "text", text: `${String(error)}
Enable the Agent Profiler profile with codex -p agentprof and review /hooks.` }] });
    }
  };
  for await (const line of lines) {
    if (line.length > 1024 * 1024)
      continue;
    try {
      handle(object(JSON.parse(line)));
    } catch {}
  }
}
try {
  if (process.platform === "win32" && ["install", "serve", "hook", "mcp", "start", "stop", "status"].includes(command ?? ""))
    throw new Error("The Codex plugin recorder requires a private Unix socket; Windows is not supported yet.");
  if (command === "serve") {
    mkdirSync6(state, { recursive: true, mode: 448 });
    const generation = randomBytes3(16).toString("hex"), socket = privateSocketPath(generation);
    try {
      await serve(state, { socket, token: randomBytes3(32).toString("hex"), generation, run: true });
    } catch (error) {
      rmSync4(dirname6(socket), { recursive: true, force: true });
      throw error;
    }
  } else if (command === "mcp")
    await mcp();
  else if (command === "hook") {
    const timestamp = now(), hook = object(JSON.parse(readFileSync10(0, "utf8")));
    try {
      console.log(JSON.stringify(await requestWithReceiver("/hook", {
        hook,
        pid: process.ppid,
        timestamp,
        process_start_marker: processStartMarker(process.ppid),
        auto_start: args.includes("--auto-start") || process.env.AGENTPROF_CODEX_AUTO_START === "1",
        auto_trace: ["1", "true"].includes((process.env.AGENTPROF_AUTO_TRACE ?? "").toLowerCase()) ? true : ["0", "false"].includes((process.env.AGENTPROF_AUTO_TRACE ?? "").toLowerCase()) ? false : undefined,
        tracing_dir: process.env.AGENTPROF_TRACING_DIR?.trim() || undefined
      })));
    } catch (error) {
      const message = `Agent Profiler: ${String(error)}. Install the native Agent Profiler plugin and review /hooks.`;
      const control = hook.hook_event_name === "UserPromptSubmit" && /^tracing (start|stop|status|drive)(?:\s|$)/.test(string(hook.prompt).trim());
      console.log(JSON.stringify(control ? { decision: "block", reason: message } : { systemMessage: message }));
    }
  } else if (command === "migrate") {
    if (args.some((arg) => arg !== "--confirm-closed"))
      throw new Error("Usage: agentprof-codex migrate --confirm-closed (after closing every old Codex session)");
    mkdirSync6(state, { recursive: true, mode: 448 });
    const release = await acquireDirectoryLease(join7(state, "install.lock"), 1e4);
    let receiverRelease;
    try {
      receiverRelease = await acquireDirectoryLease(join7(state, "receiver-lifecycle.lock"), 30000);
      const profile = join7(dirname6(state), "agentprof.config.toml");
      if (!existsSync7(profile))
        console.log("No generated Agent Profiler profile to migrate.");
      else {
        if (!args.includes("--confirm-closed"))
          throw new Error("Close all Codex sessions using the old profile before migrating.");
        const marker = join7(state, "profile.sha256"), pending = join7(state, "profile-pending.sha256");
        const hash = createHash5("sha256").update(readFileSync10(profile)).digest("hex");
        if (existsSync7(pending) && readFileSync10(pending, "utf8") === hash && !readFileSync10(profile, "utf8").includes("[otel]"))
          renameSync3(pending, marker);
        if (!existsSync7(marker) || hash !== readFileSync10(marker, "utf8"))
          throw new Error("The old profile was edited; nothing was changed. Remove its hook declarations manually.");
        const connectionFile = join7(state, "connection.json");
        const previous = existsSync7(connectionFile) ? readConnection(state) : undefined;
        if (previous?.run && ownerConnection())
          throw new Error("An old plugin receiver is still active. Close its Codex sessions and retry migration.");
        const legacyPort = previous && !previous.run ? previous.port : undefined;
        if (legacyPort && await portBound(legacyPort))
          throw new Error("The old fixed-port receiver is still running; stop it only after every old Codex session exits.");
        if (legacyPort && await portBound(legacyPort))
          throw new Error("The old receiver restarted; profile was retained.");
        unlinkSync4(profile);
        unlinkSync4(marker);
        if (existsSync7(pending))
          unlinkSync4(pending);
        if (legacyPort && existsSync7(connectionFile))
          unlinkSync4(connectionFile);
        console.log("Removed the owned generated hook profile. The native Codex plugin supplies hooks and MCP tools.");
      }
    } finally {
      receiverRelease?.();
      release();
    }
  } else if (command === "install")
    throw new Error("Install through Codex’s marketplace instead: codex plugin marketplace add dreveman/agentprof && codex plugin add agentprof@agentprof. Existing generated profiles: agentprof-codex migrate --confirm-closed.");
  else if (command === "recover" && args[0])
    console.log(JSON.stringify(publish(resolve3(args[0]), args[1])));
  else if (["start", "stop", "status"].includes(command ?? "")) {
    const id = option("--session");
    if (!id)
      throw new Error("Provide --session SESSION_ID, or use the recording tools inside Codex.");
    console.log(JSON.stringify(await requestWithReceiver(`/${command}`, { session_id: id, output_path: args[0] })));
  } else {
    console.log("Usage: agentprof-codex migrate --confirm-closed | start [OUTPUT.pftrace] --session ID | stop --session ID | status --session ID | recover CAPTURE_DIRECTORY [OUTPUT.pftrace]");
    if (command && command !== "--help")
      process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
export {
  tools
};

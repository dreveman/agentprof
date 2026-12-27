// SPDX-License-Identifier: Apache-2.0
// Streaming protobuf pass that stamps TracePacket.machine_id (field 98) onto
// packets in a Perfetto Trace file that omit it, so companion system traces
// merge onto the same machine row, upid, and utid as AgentProf recordings.

import {link, lstat, open, rm} from 'node:fs/promises';
import {encodeVarint} from '../pi-tracing/extensions/pi-tracing/encoder.ts';

const PACKET_FIELD_NUMBER = 1;
const MACHINE_ID_FIELD_NUMBER = 98;
const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_FIXED32 = 5;
const READ_CHUNK_BYTES = 1024 * 1024;
const WRITE_FLUSH_BYTES = 1024 * 1024;

function readVarint(buf: Uint8Array, offset: number, limit: number): {value: bigint; next: number} | undefined {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < limit) {
    const byte = buf[pos++]!;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return {value, next: pos};
    shift += 7n;
    if (shift >= 70n) throw new Error('protobuf varint overflow');
  }
  return undefined;
}

/** Check whether top-level fields of a TracePacket payload already include
 * field 98 (machine_id). Only walks field tags and skips payloads in O(1). */
function packetHasMachineId(payload: Uint8Array): boolean {
  let offset = 0;
  const limit = payload.length;
  while (offset < limit) {
    const tag = readVarint(payload, offset, limit);
    if (tag === undefined) throw new Error('truncated TracePacket tag');
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (fieldNumber === MACHINE_ID_FIELD_NUMBER) return true;
    if (wire === WIRE_VARINT) {
      const val = readVarint(payload, offset, limit);
      if (val === undefined) throw new Error('truncated TracePacket varint');
      offset = val.next;
    } else if (wire === WIRE_FIXED64) {
      offset += 8;
    } else if (wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(payload, offset, limit);
      if (len === undefined) throw new Error('truncated TracePacket length');
      offset = len.next + Number(len.value);
    } else if (wire === WIRE_FIXED32) {
      offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire} in TracePacket`);
    }
    if (offset > limit) throw new Error('TracePacket field exceeds payload length');
  }
  return false;
}

function encodeMachineIdField(machineId: number): Uint8Array {
  if (!Number.isInteger(machineId) || machineId <= 0 || machineId > 0xffffffff) {
    throw new Error(`invalid machine_id: ${machineId}`);
  }
  const tag = encodeVarint((MACHINE_ID_FIELD_NUMBER << 3) | WIRE_VARINT);
  const val = encodeVarint(machineId);
  const out = new Uint8Array(tag.length + val.length);
  out.set(tag, 0);
  out.set(val, tag.length);
  return out;
}

function frameField1Header(length: number): Uint8Array {
  const lenBytes = encodeVarint(length);
  const header = new Uint8Array(1 + lenBytes.length);
  header[0] = (PACKET_FIELD_NUMBER << 3) | WIRE_LENGTH_DELIMITED;
  header.set(lenBytes, 1);
  return header;
}

/** In-memory helper: returns bytes with field 98 stamped onto every TracePacket
 * lacking machine_id. Returns a copy unchanged when machineId === 0. */
export function stampMachineIdInBytes(bytes: Uint8Array, machineId: number): Uint8Array {
  if (machineId === 0) return Uint8Array.from(bytes);
  const suffix = encodeMachineIdField(machineId);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const limit = bytes.length;
  while (offset < limit) {
    const start = offset;
    const tag = readVarint(bytes, offset, limit);
    if (tag === undefined) throw new Error('truncated Trace field tag');
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (fieldNumber === PACKET_FIELD_NUMBER && wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(bytes, offset, limit);
      if (len === undefined) throw new Error('truncated TracePacket length');
      const payloadStart = len.next;
      const payloadEnd = payloadStart + Number(len.value);
      if (payloadEnd > limit) throw new Error('truncated TracePacket payload');
      const payload = bytes.subarray(payloadStart, payloadEnd);
      if (packetHasMachineId(payload)) {
        chunks.push(bytes.subarray(start, payloadEnd));
      } else {
        chunks.push(frameField1Header(payload.length + suffix.length), payload, suffix);
      }
      offset = payloadEnd;
    } else if (wire === WIRE_VARINT) {
      const val = readVarint(bytes, offset, limit);
      if (val === undefined) throw new Error('truncated outer varint');
      offset = val.next;
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_FIXED64) {
      offset += 8;
      if (offset > limit) throw new Error('truncated outer fixed64');
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_LENGTH_DELIMITED) {
      const len = readVarint(bytes, offset, limit);
      if (len === undefined) throw new Error('truncated outer length');
      offset = len.next + Number(len.value);
      if (offset > limit) throw new Error('truncated outer field');
      chunks.push(bytes.subarray(start, offset));
    } else if (wire === WIRE_FIXED32) {
      offset += 4;
      if (offset > limit) throw new Error('truncated outer fixed32');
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

export interface StampResult {
  packets: number;
  stamped: number;
  bytes: number;
}

/** Stream inputPath -> outputPath stamping machine_id onto packets without one.
 * Publishes atomically via exclusive hard-link so outputPath is never
 * overwritten or left half-written. */
export async function stampMachineIdFile(
  inputPath: string,
  outputPath: string,
  machineId: number,
): Promise<StampResult> {
  try {
    await lstat(outputPath);
    throw new Error(`system trace already exists: ${outputPath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const suffix = machineId === 0 ? undefined : encodeMachineIdField(machineId);
  const tempPath = `${outputPath}.part`;
  const reader = await open(inputPath, 'r');
  const writer = await open(tempPath, 'wx', 0o600);
  let packets = 0;
  let stamped = 0;
  let totalBytes = 0;
  let outChunks: Uint8Array[] = [];
  let outBuffered = 0;
  const flush = async () => {
    if (outBuffered === 0) return;
    const merged = outChunks.length === 1 ? outChunks[0]! : Buffer.concat(outChunks, outBuffered);
    await writer.writeFile(merged);
    totalBytes += merged.length;
    outChunks = [];
    outBuffered = 0;
  };
  const push = async (chunk: Uint8Array) => {
    // Copy slices backed by the reusable read buffer before buffering.
    outChunks.push(chunk);
    outBuffered += chunk.length;
    if (outBuffered >= WRITE_FLUSH_BYTES) await flush();
  };
  try {
    let pending: Uint8Array = new Uint8Array(0);
    const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let eof = false;
    while (true) {
      let offset = 0;
      while (offset < pending.length) {
        const start = offset;
        const tag = readVarint(pending, offset, pending.length);
        if (tag === undefined) break;
        const fieldNumber = Number(tag.value >> 3n);
        const wire = Number(tag.value & 7n);
        if (fieldNumber === PACKET_FIELD_NUMBER && wire === WIRE_LENGTH_DELIMITED) {
          const len = readVarint(pending, tag.next, pending.length);
          if (len === undefined) break;
          const payloadStart = len.next;
          const payloadEnd = payloadStart + Number(len.value);
          if (payloadEnd > pending.length) break;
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
        } else if (wire === WIRE_VARINT) {
          const val = readVarint(pending, tag.next, pending.length);
          if (val === undefined) break;
          await push(Uint8Array.from(pending.subarray(start, val.next)));
          offset = val.next;
        } else if (wire === WIRE_FIXED64) {
          if (tag.next + 8 > pending.length) break;
          await push(Uint8Array.from(pending.subarray(start, tag.next + 8)));
          offset = tag.next + 8;
        } else if (wire === WIRE_LENGTH_DELIMITED) {
          const len = readVarint(pending, tag.next, pending.length);
          if (len === undefined) break;
          const end = len.next + Number(len.value);
          if (end > pending.length) break;
          await push(Uint8Array.from(pending.subarray(start, end)));
          offset = end;
        } else if (wire === WIRE_FIXED32) {
          if (tag.next + 4 > pending.length) break;
          await push(Uint8Array.from(pending.subarray(start, tag.next + 4)));
          offset = tag.next + 4;
        } else {
          throw new Error(`unsupported outer protobuf wire type ${wire}`);
        }
      }
      if (offset > 0) pending = pending.subarray(offset);
      if (eof) {
        if (pending.length > 0) throw new Error('truncated trailing Trace bytes');
        break;
      }
      const {bytesRead} = await reader.read(readBuf, 0, READ_CHUNK_BYTES, null);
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
    await rm(tempPath, {force: true});
    return {packets, stamped, bytes: totalBytes};
  } catch (error) {
    await writer.close().catch(() => {});
    await reader.close().catch(() => {});
    await rm(tempPath, {force: true}).catch(() => {});
    throw error;
  }
}

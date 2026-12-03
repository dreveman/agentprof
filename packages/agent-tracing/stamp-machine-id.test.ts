// SPDX-License-Identifier: Apache-2.0
import {afterEach, expect, test} from 'bun:test';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CLOCK_BOOTTIME,
  TRACK_EVENT_INSTANT,
  buildTracePacket,
  buildTrackEvent,
  framePacket,
} from '../pi-tracing/extensions/pi-tracing/encoder.ts';
import {stampMachineIdFile, stampMachineIdInBytes} from './stamp-machine-id.ts';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, {recursive: true, force: true});
});

function readVarint(buf: Uint8Array, offset: number): [bigint, number] {
  let v = 0n;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    const b = buf[offset++]!;
    v |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [v, offset];
  }
  throw new Error('overflow');
}

function packetMachineIds(trace: Uint8Array): (number | undefined)[] {
  const out: (number | undefined)[] = [];
  let offset = 0;
  while (offset < trace.length) {
    const [tag, afterTag] = readVarint(trace, offset);
    expect(Number(tag >> 3n)).toBe(1);
    const [len, payloadStart] = readVarint(trace, afterTag);
    const payload = trace.subarray(payloadStart, payloadStart + Number(len));
    offset = payloadStart + Number(len);
    let pOff = 0;
    let machineId: number | undefined;
    while (pOff < payload.length) {
      const [pTag, pNext] = readVarint(payload, pOff);
      const field = Number(pTag >> 3n);
      const wire = Number(pTag & 7n);
      if (wire === 0) {
        const [val, next] = readVarint(payload, pNext);
        if (field === 98) machineId = Number(val);
        pOff = next;
      } else if (wire === 2) {
        const [subLen, next] = readVarint(payload, pNext);
        pOff = next + Number(subLen);
      } else if (wire === 1) {
        pOff = pNext + 8;
      } else if (wire === 5) {
        pOff = pNext + 4;
      } else {
        throw new Error(`wire ${wire}`);
      }
    }
    out.push(machineId);
  }
  return out;
}

test('stampMachineIdInBytes stamps missing machine_id and preserves existing ones', () => {
  const event = buildTrackEvent({trackUuid: 1n, categories: ['sys'], name: 'ev', type: TRACK_EVENT_INSTANT});
  const unstamped = framePacket(buildTracePacket({seqId: 1, timestampNs: 100n, clockId: CLOCK_BOOTTIME, trackEvent: event}));
  const already = framePacket(buildTracePacket({seqId: 1, machineId: 777, timestampNs: 200n, clockId: CLOCK_BOOTTIME, trackEvent: event}));
  const input = Buffer.concat([unstamped, already]);

  expect(packetMachineIds(input)).toEqual([undefined, 777]);
  const output = stampMachineIdInBytes(input, 0x12345678);
  expect(packetMachineIds(output)).toEqual([0x12345678, 777]);
  // Re-stamping is a no-op.
  expect(Buffer.from(stampMachineIdInBytes(output, 0x99999999))).toEqual(Buffer.from(output));
});

test('stampMachineIdFile streams across chunk boundaries and never overwrites existing output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentprof-stamp-'));
  dirs.push(dir);
  const event = buildTrackEvent({
    trackUuid: 1n,
    categories: ['sys'],
    name: 'x'.repeat(2048),
    type: TRACK_EVENT_INSTANT,
  });
  const onePacket = framePacket(buildTracePacket({seqId: 1, timestampNs: 500n, clockId: CLOCK_BOOTTIME, trackEvent: event}));
  // > 1 MiB to cross READ_CHUNK_BYTES boundary
  const count = 600;
  const inputBytes = Buffer.concat(Array.from({length: count}, () => onePacket));
  const inputPath = join(dir, 'raw.pftrace');
  const outputPath = join(dir, 'stamped.pftrace');
  await writeFile(inputPath, inputBytes);

  const result = await stampMachineIdFile(inputPath, outputPath, 4242);
  expect(result.packets).toBe(count);
  expect(result.stamped).toBe(count);
  const stampedBytes = new Uint8Array(await readFile(outputPath));
  expect(result.bytes).toBe(stampedBytes.length);
  const ids = packetMachineIds(stampedBytes);
  expect(ids.length).toBe(count);
  expect(ids.every(id => id === 4242)).toBe(true);

  await expect(stampMachineIdFile(inputPath, outputPath, 4242)).rejects.toThrow(/already exists/);
});

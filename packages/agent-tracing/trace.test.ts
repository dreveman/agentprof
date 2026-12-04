// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {
  CLOCK_BOOTTIME,
  CLOCK_REALTIME,
} from '../pi-tracing/extensions/pi-tracing/encoder.ts';
import {realtimeToBoottime, writeTrace} from './trace.ts';

interface Field {number: number; value?: bigint; bytes?: Uint8Array}

function varint(data: Uint8Array, offset: number): [bigint, number] {
  let value = 0n;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    const byte = data[offset++];
    if (byte === undefined) throw new Error('truncated varint');
    value |= BigInt(byte & 127) << shift;
    if (byte < 128) return [value, offset];
  }
  throw new Error('overflow varint');
}

function decodeFields(data: Uint8Array): Field[] {
  const out: Field[] = [];
  let offset = 0;
  while (offset < data.length) {
    const [tag, afterTag] = varint(data, offset);
    offset = afterTag;
    const number = Number(tag >> 3n), wire = Number(tag & 7n);
    if (wire === 0) {
      const [value, next] = varint(data, offset);
      out.push({number, value});
      offset = next;
    } else if (wire === 2) {
      const [len, next] = varint(data, offset);
      out.push({number, bytes: data.subarray(next, next + Number(len))});
      offset = next + Number(len);
    } else if (wire === 1) {
      out.push({number});
      offset += 8;
    } else if (wire === 5) {
      out.push({number});
      offset += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
  return out;
}

test('realtimeToBoottime converts via the latest clock snapshot at or before the event', () => {
  const clocks = [
    {realtimeNs: 1_700_000_000_000_000_000n, boottimeNs: 10_000_000_000n},
    {realtimeNs: 1_700_000_010_000_000_000n, boottimeNs: 20_500_000_000n},
  ];
  expect(realtimeToBoottime(1_700_000_000_000_000_000n, clocks)).toBe(10_000_000_000n);
  expect(realtimeToBoottime(1_700_000_002_000_000_000n, clocks)).toBe(12_000_000_000n);
  expect(realtimeToBoottime(1_700_000_012_000_000_000n, clocks)).toBe(22_500_000_000n);
  // Events before the first snapshot use the earliest snapshot and clamp at 0.
  expect(realtimeToBoottime(1_699_999_995_000_000_000n, clocks)).toBe(5_000_000_000n);
  expect(realtimeToBoottime(1_699_999_900_000_000_000n, clocks)).toBe(0n);
});

test('writeTrace emits CLOCK_BOOTTIME on all events and CLOCK_REALTIME only in ClockSnapshot', () => {
  const realBase = 1_700_000_000_000_000_000n;
  const bootBase = 50_000_000_000n;
  const bytes = writeTrace({
    capture: 'boot-clock-test',
    pid: 4321,
    machineId: 101,
    processName: 'harness',
    processLabel: 'Harness',
    category: 'agentprof',
    clocks: [{realtimeNs: realBase, boottimeNs: bootBase}],
    sessions: [{id: 's1', start: realBase, end: realBase + 5_000_000_000n, attrs: {}}],
    slices: [{
      id: 'slice-1',
      session: 's1',
      track: 'Tools',
      name: 'bash',
      start: realBase + 1_000_000_000n,
      end: realBase + 2_000_000_000n,
      attrs: {kind: 'tool-execution'},
      flows: [],
    }],
    counters: [{
      session: 's1',
      name: 'Input tokens',
      unit: 'tokens',
      samples: [{at: realBase + 1_500_000_000n, value: 120}],
    }],
  });

  const packets = decodeFields(bytes)
    .filter(f => f.number === 1 && f.bytes !== undefined)
    .map(f => decodeFields(f.bytes!));
  expect(packets.length).toBeGreaterThan(2);

  let snapshotCount = 0;
  let timestampedEventCount = 0;
  for (const packet of packets) {
    const clockIds = packet.filter(f => f.number === 58).map(f => Number(f.value));
    const timestamps = packet.filter(f => f.number === 8).map(f => f.value!);
    if (timestamps.length > 0) {
      timestampedEventCount++;
      expect(clockIds).toEqual([CLOCK_BOOTTIME]);
      expect(clockIds).not.toContain(CLOCK_REALTIME);
      expect(timestamps[0]!).toBeGreaterThanOrEqual(bootBase);
      expect(timestamps[0]!).toBeLessThanOrEqual(bootBase + 5_000_000_000n);
    }
    for (const snap of packet.filter(f => f.number === 6 && f.bytes !== undefined)) {
      snapshotCount++;
      const snapFields = decodeFields(snap.bytes!);
      const primary = snapFields.filter(f => f.number === 2).map(f => Number(f.value));
      expect(primary).toEqual([CLOCK_BOOTTIME]);
      const snapClocks = snapFields
        .filter(f => f.number === 1 && f.bytes !== undefined)
        .map(f => Number(decodeFields(f.bytes!).find(cf => cf.number === 1)?.value));
      expect(snapClocks).toEqual([CLOCK_BOOTTIME, CLOCK_REALTIME]);
    }
  }
  expect(snapshotCount).toBe(1);
  expect(timestampedEventCount).toBeGreaterThan(0);
});

test('writeTrace emits thread-bound mainThread descriptor for onMainThread slices', () => {
  const realBase = 1_700_000_000_000_000_000n;
  const bootBase = 50_000_000_000n;
  const bytes = writeTrace({
    capture: 'main-thread-test',
    pid: 7777,
    machineId: 101,
    processName: 'claude',
    processLabel: 'Claude Code',
    category: 'claude',
    mainThread: {tid: 7777, name: 'claude'},
    clocks: [{realtimeNs: realBase, boottimeNs: bootBase}],
    sessions: [{id: 's1', start: realBase, end: realBase + 5_000_000_000n, attrs: {}}],
    slices: [{
      id: 'tw-1',
      session: 's1',
      track: 'Main thread',
      name: 'tool-prepare:Bash',
      start: realBase + 100_000_000n,
      end: realBase + 105_000_000n,
      attrs: {kind: 'thread-work'},
      flows: [],
      onMainThread: true,
    }],
    counters: [],
  });
  const packets = decodeFields(bytes)
    .filter(f => f.number === 1 && f.bytes !== undefined)
    .map(f => decodeFields(f.bytes!));
  const threadDescriptors = packets
    .flatMap(p => p.filter(f => f.number === 60 && f.bytes !== undefined))
    .map(d => decodeFields(d.bytes!))
    .filter(d => d.some(f => f.number === 4)); // TrackDescriptor.thread = field 4
  expect(threadDescriptors).toHaveLength(1);
});

test('writeTrace anchors async response and tool waits with 3-hop main-thread flows', () => {
  const realBase = 1_700_000_000_000_000_000n;
  const bootBase = 50_000_000_000n;
  const bytes = writeTrace({
    capture: 'wait-flow-test',
    pid: 8888,
    machineId: 101,
    processName: 'claude',
    processLabel: 'Claude Code',
    category: 'claude',
    mainThread: {tid: 8888, name: 'claude'},
    clocks: [{realtimeNs: realBase, boottimeNs: bootBase}],
    sessions: [{id: 's1', start: realBase, end: realBase + 5_000_000_000n, attrs: {}}],
    slices: [
      {
        id: 'resp-1',
        session: 's1',
        track: 'Responses',
        name: 'response',
        start: realBase + 100_000_000n,
        end: realBase + 900_000_000n,
        attrs: {kind: 'assistant-message'},
        flows: [],
      },
      {
        id: 'tool-1',
        session: 's1',
        track: 'Tools',
        name: 'Bash',
        start: realBase + 1_000_000_000n,
        end: realBase + 1_300_000_000n,
        attrs: {kind: 'tool-execution', call_id: 'c1'},
        flows: [],
      },
    ],
    counters: [],
  });
  const packets = decodeFields(bytes)
    .filter(f => f.number === 1 && f.bytes !== undefined)
    .map(f => decodeFields(f.bytes!));
  const trackEvents = packets
    .flatMap(p => p.filter(f => f.number === 11 && f.bytes !== undefined))
    .map(e => decodeFields(e.bytes!));
  const names = trackEvents
    .map(e => e.find(f => f.number === 23)?.bytes)
    .filter((b): b is Uint8Array => b !== undefined)
    .map(b => new TextDecoder().decode(b));
  expect(names).toContain('model-request');
  expect(names).toContain('response-complete');
  expect(names).toContain('tool-dispatch:Bash');
  expect(names).toContain('tool-complete:Bash');
  // Every wait emits flow_ids (field 47) on origin + wait and terminating_flow_ids (field 48) on completion.
  const withFlow = trackEvents.filter(e => e.some(f => f.number === 47));
  const withTerm = trackEvents.filter(e => e.some(f => f.number === 48));
  expect(withFlow.length).toBeGreaterThanOrEqual(4);
  expect(withTerm.length).toBe(2);
});

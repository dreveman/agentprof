// SPDX-License-Identifier: Apache-2.0
// Serialization for offline harness adapters. Event timestamps always use
// CLOCK_BOOTTIME; CLOCK_REALTIME is emitted only inside ClockSnapshot.
import {buildClockSnapshot, buildTracePacket, buildTrackDescriptor, buildTrackEvent, framePacket,
  CLOCK_REALTIME, CLOCK_BOOTTIME, TRACK_EVENT_BEGIN, TRACK_EVENT_END, TRACK_EVENT_INSTANT, TRACK_EVENT_COUNTER,
  SIBLING_MERGE_BY_TRACK_NAME, SIBLING_MERGE_NONE, type DebugAnnotationValue} from '../pi-tracing/extensions/pi-tracing/encoder.ts';
import {fnv1a64} from '../pi-tracing/extensions/pi-tracing/machine.ts';

export type Attrs = Record<string, DebugAnnotationValue>;
export interface Observation {source: string; timestamp: string; data: Record<string, unknown>}
export interface Slice {
  id: string;
  session: string;
  track: string;
  name: string;
  start: bigint;
  end?: bigint;
  attrs: Attrs;
  flows: bigint[];
  terminatingFlows?: bigint[];
  /** Emit onto the process's OS main-thread track (for synchronous harness work). */
  onMainThread?: boolean;
}
export interface Session {id: string; start: bigint; end: bigint; attrs: Attrs}
export interface Counter {session: string; name: string; unit: string; axis?: string; group?: 'Context'; double?: boolean; samples: {at: bigint; value: number}[]}
export interface ClockPair {realtimeNs: bigint; boottimeNs: bigint}
export const compareTime = (a: bigint, b: bigint) => a < b ? -1 : a > b ? 1 : 0;

/** Convert a wall-clock REALTIME timestamp (ns) into CLOCK_BOOTTIME (ns) using
 * the latest captured snapshot at or before that instant (or the earliest
 * snapshot for earlier timestamps). */
export function realtimeToBoottime(realtimeNs: bigint, clocks: readonly ClockPair[]): bigint {
  if (!clocks.length) throw new Error('Missing boot/realtime clock snapshot');
  let chosen = clocks[0]!;
  for (const snapshot of clocks) {
    if (snapshot.realtimeNs <= realtimeNs) chosen = snapshot;
    else break;
  }
  const boottime = realtimeNs + (chosen.boottimeNs - chosen.realtimeNs);
  return boottime < 0n ? 0n : boottime;
}

export function writeTrace(options: {
  capture: string; pid: number; machineId: number; processName: string; processLabel: string; category: string;
  clocks: ClockPair[]; sessions: Session[]; slices: Slice[]; counters: Counter[];
  mainThread?: {tid: number; name?: string};
}): Uint8Array {
  if (!options.capture || !Number.isInteger(options.pid) || options.pid <= 0) throw new Error('Missing process/capture identity');
  if (!options.clocks.length) throw new Error('Missing boot/realtime clock snapshot');
  const sortedClocks = [...options.clocks].sort((a, b) => compareTime(a.realtimeNs, b.realtimeNs));
  const toBoot = (at: bigint) => realtimeToBoottime(at, sortedClocks);
  const uuid = (key: string) => fnv1a64(`${options.capture}:${key}`) || 1n;
  const seqId = Number(uuid('sequence') & 0xffffffffn) || 1;
  const packets: Uint8Array[] = [];
  const packet = (data: {trackDescriptor?: Uint8Array; trackEvent?: Uint8Array; clockSnapshot?: Uint8Array}, at?: bigint) =>
    packets.push(framePacket(buildTracePacket({seqId, machineId: options.machineId,
      ...(at === undefined ? {} : {timestampNs: toBoot(at), clockId: CLOCK_BOOTTIME}), ...data})));
  for (const clock of sortedClocks) packet({clockSnapshot: buildClockSnapshot([
    {clockId: CLOCK_BOOTTIME, timestampNs: clock.boottimeNs},
    {clockId: CLOCK_REALTIME, timestampNs: clock.realtimeNs},
  ], CLOCK_BOOTTIME)});
  const process = uuid('process');
  packet({trackDescriptor: buildTrackDescriptor({uuid: process, process: {pid: options.pid,
    processName: options.processName, labels: [options.processLabel]}})});
  const mainThreadSlices: Slice[] = options.mainThread
    ? options.slices.filter(s => s.onMainThread === true).map(s => ({
      ...s,
      flows: [...s.flows],
      terminatingFlows: [...(s.terminatingFlows ?? [])],
    }))
    : [];
  const waitFlowsBySlice = new Map<Slice, bigint[]>();
  if (options.mainThread) {
    // Anchor every async wait (model response or tool execution) with a real
    // OS main-thread origin event and completion event connected via a 3-hop
    // Perfetto flow (origin -> async wait -> completion).
    const NEAR_NS = 5_000_000n;
    for (const slice of options.slices) {
      if (slice.onMainThread) continue;
      const kind = slice.attrs.kind;
      if (kind !== 'assistant-message' && kind !== 'tool-execution') continue;
      if (slice.end === undefined || slice.end <= slice.start) continue;
      const flowId = uuid(`wait-flow:${slice.session}:${slice.id}`);
      const list = waitFlowsBySlice.get(slice) ?? [];
      list.push(flowId);
      waitFlowsBySlice.set(slice, list);

      const isTool = kind === 'tool-execution';
      const callId = typeof slice.attrs.call_id === 'string' ? slice.attrs.call_id : undefined;
      const existingOrigin = mainThreadSlices.find(m =>
        m.session === slice.session &&
        ((isTool && callId && m.attrs.call_id === callId && m.name.startsWith('tool-prepare:')) ||
          (!isTool && m.name === 'model-request' && m.start >= slice.start - NEAR_NS && m.start <= slice.start + NEAR_NS)));
      if (existingOrigin) {
        existingOrigin.flows.push(flowId);
      } else {
        mainThreadSlices.push({
          id: `origin:${slice.id}`,
          session: slice.session,
          track: 'Main thread',
          name: isTool ? `tool-dispatch:${slice.name}` : 'model-request',
          start: slice.start > 0n ? slice.start - 1n : slice.start,
          attrs: {kind: 'thread-work', ...(callId ? {call_id: callId} : {})},
          flows: [flowId],
          onMainThread: true,
        });
      }

      const existingDone = mainThreadSlices.find(m =>
        m.session === slice.session &&
        ((isTool && callId && m.attrs.call_id === callId && m.name.startsWith('tool-ingest:')) ||
          (!isTool && m.name === 'response-finalize' && m.start >= slice.end! - NEAR_NS && m.start <= slice.end! + NEAR_NS)));
      if (existingDone) {
        existingDone.terminatingFlows ??= [];
        existingDone.terminatingFlows.push(flowId);
      } else {
        mainThreadSlices.push({
          id: `complete:${slice.id}`,
          session: slice.session,
          track: 'Main thread',
          name: isTool ? `tool-complete:${slice.name}` : 'response-complete',
          start: slice.end + 1n,
          attrs: {kind: 'thread-work', ...(callId ? {call_id: callId} : {})},
          flows: [],
          terminatingFlows: [flowId],
          onMainThread: true,
        });
      }
    }
  }
  const mainThreadUuid = options.mainThread && mainThreadSlices.length > 0
    ? uuid(`thread:${options.mainThread.tid}`)
    : undefined;
  if (mainThreadUuid !== undefined && options.mainThread) {
    packet({trackDescriptor: buildTrackDescriptor({uuid: mainThreadUuid, thread: {
      pid: options.pid,
      tid: options.mainThread.tid,
      threadName: options.mainThread.name ?? options.processName,
    }})});
  }
  const events: {at: bigint; rank: number; data: Uint8Array}[] = [];
  const event = (at: bigint, rank: number, trackUuid: bigint, type: number, name?: string,
                 attrs?: Attrs, flows?: bigint[], counterValue?: bigint, terminatingFlows?: bigint[],
                 doubleCounterValue?: number) => {
    events.push({at, rank, data: buildTrackEvent({trackUuid, type, name,
      categories: type === TRACK_EVENT_END ? [] : [`${options.category}.${name?.startsWith('profile (') || name === 'run-configuration' ? 'metadata' : 'activity'}`],
      debugAnnotations: attrs, flowIds: flows, terminatingFlowIds: terminatingFlows, counterValue, doubleCounterValue})});
  };
  if (mainThreadUuid !== undefined) {
    // Keep synchronous main-thread spans strictly non-overlapping on the OS thread track.
    let cursor = -1n;
    for (const slice of [...mainThreadSlices].sort((a, b) => compareTime(a.start, b.start))) {
      const start = cursor >= 0n && slice.start < cursor ? cursor : slice.start;
      const rawEnd = slice.end;
      const attrs: Attrs = {...slice.attrs, capture_id: uuid(`capture:${slice.session}`).toString(16)};
      const outFlows = [...new Set(slice.flows)];
      const termFlows = [...new Set(slice.terminatingFlows ?? [])];
      if (rawEnd === undefined) {
        event(start, -1, mainThreadUuid, TRACK_EVENT_INSTANT, slice.name, attrs,
          outFlows.length ? outFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
      } else {
        const end = rawEnd < start ? start : rawEnd;
        event(start, 0, mainThreadUuid, TRACK_EVENT_BEGIN, slice.name, attrs,
          outFlows.length ? outFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
        event(end, end === start ? 1 : -2, mainThreadUuid, TRACK_EVENT_END);
        cursor = end;
      }
    }
  }
  for (const session of options.sessions) {
    const root = uuid(`capture:${session.id}`), profile = uuid(`profile:${session.id}`);
    packet({trackDescriptor: buildTrackDescriptor({uuid: root, parentUuid: process, name: 'agentprof.capture', siblingMergeBehavior: SIBLING_MERGE_NONE})});
    packet({trackDescriptor: buildTrackDescriptor({uuid: profile, parentUuid: root, name: 'Session'})});
    event(session.start, -4, profile, TRACK_EVENT_BEGIN, 'profile (1)',
      {...session.attrs, kind: 'capture', schema_version: 1, session_id: session.id, capture_id: root.toString(16)});
    // Nest mid-session run-configuration change spans directly inside profile (1)
    // on the Session track rather than creating a separate Configuration track.
    const configSlices = options.slices
      .filter(s => s.session === session.id && s.name === 'run-configuration')
      .sort((a, b) => compareTime(a.start, b.start));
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
    const groups = new Map<string, Slice[]>();
    for (const slice of options.slices.filter(s => s.session === session.id &&
      s.name !== 'run-configuration' &&
      !(mainThreadUuid !== undefined && s.onMainThread === true))) {
      const group = groups.get(slice.track) ?? []; group.push(slice); groups.set(slice.track, group);
    }
    for (const [name, slices] of groups) {
      const lanes: {uuid: bigint; end: bigint}[] = [];
      for (const slice of slices.sort((a, b) => compareTime(a.start, b.start))) {
        let lane = lanes.find(l => l.end <= slice.start);
        if (!lane) {
          lane = {uuid: uuid(`${session.id}:${name}:${lanes.length}`), end: slice.start}; lanes.push(lane);
          packet({trackDescriptor: buildTrackDescriptor({uuid: lane.uuid, parentUuid: root, name, siblingMergeBehavior: SIBLING_MERGE_BY_TRACK_NAME})});
        }
        lane.end = slice.end === slice.start ? slice.start + 1n : slice.end ?? slice.start;
        const combinedFlows = [...new Set([...slice.flows, ...(waitFlowsBySlice.get(slice) ?? [])])];
        const termFlows = [...new Set(slice.terminatingFlows ?? [])];
        event(slice.start, slice.end === undefined ? -1 : 0, lane.uuid,
          slice.end === undefined ? TRACK_EVENT_INSTANT : TRACK_EVENT_BEGIN, slice.name, slice.attrs,
          combinedFlows.length ? combinedFlows : undefined, undefined, termFlows.length ? termFlows : undefined);
        if (slice.end !== undefined) event(slice.end, slice.end === slice.start ? 1 : -2, lane.uuid, TRACK_EVENT_END);
      }
    }
    const describedGroups = new Set<string>();
    for (const counter of options.counters.filter(c => c.session === session.id && c.samples.length)) {
      const id = uuid(`${session.id}:counter:${counter.name}`);
      const parent = counter.group ? uuid(`${session.id}:group:${counter.group}`) : root;
      if (counter.group && !describedGroups.has(counter.group)) {
        packet({trackDescriptor: buildTrackDescriptor({uuid: parent, parentUuid: root, name: counter.group})});
        describedGroups.add(counter.group);
      }
      packet({trackDescriptor: buildTrackDescriptor({uuid: id, parentUuid: parent, name: counter.name,
        counter: {unit: 0, unitName: counter.unit, ...(counter.axis ? {yAxisShareKey: counter.axis} : {})}})});
      if (counter.double) {
        if (!counter.group) event(session.start, -3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, 0);
        for (const sample of counter.samples.sort((a, b) => compareTime(a.at, b.at)))
          event(sample.at, 2, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, sample.value);
        event(session.end, 3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, undefined, undefined, 0);
      } else {
        if (!counter.group) event(session.start, -3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, 0n);
        for (const sample of counter.samples.sort((a, b) => compareTime(a.at, b.at)))
          event(sample.at, 2, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, BigInt(sample.value));
        event(session.end, 3, id, TRACK_EVENT_COUNTER, undefined, undefined, undefined, 0n);
      }
    }
  }
  events.sort((a, b) => compareTime(a.at, b.at) || a.rank - b.rank);
  for (const e of events) packet({trackEvent: e.data}, e.at);
  return Buffer.concat(packets);
}

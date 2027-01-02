// SPDX-License-Identifier: Apache-2.0
// Large made-up traces for tools/bench-sql.ts. They contain every kind of data the
// SQL modules read, and all of it grows with `scale`, so a query that slows down
// faster than its input shows up. Same scale, same bytes.
import {
  buildTracePacket, buildTrackDescriptor, buildTrackEvent, CLOCK_BOOTTIME, concat, COUNTER_UNIT_COUNT,
  encodeBytesField as bytes, encodeFixed64, encodeStringField as str, encodeUint64Field as int, encodeTag,
  framePacket, toU8, TRACK_EVENT_BEGIN, TRACK_EVENT_COUNTER, TRACK_EVENT_END, TRACK_EVENT_INSTANT,
  type DebugAnnotationValue, type TrackDescriptorArgs,
} from '../packages/pi-tracing/extensions/pi-tracing/encoder.ts';

type Args = Record<string, DebugAnnotationValue>;
interface Slice {
  readonly category: string;
  readonly name: string;
  readonly ts: number;
  readonly dur: number;
  readonly args?: Args;
  readonly flows?: readonly number[];
  /** Encoded TrackEvent extension fields. */
  readonly extra?: number[];
}

const US = 1_000;
const MS = 1_000_000;
const CPUS = 4;

/** Times are in ns from the start of the trace. */
class Trace {
  private readonly packets: {ts: number; data: Uint8Array}[] = [];
  private nextUuid = 1n;
  private nextFlow = 1;
  private seed = 1;

  /** A repeatable random whole number below `max`. */
  random(max: number): number {
    this.seed = (this.seed * 48_271) % 2_147_483_647;
    return this.seed % max;
  }

  flow(): number {
    return this.nextFlow++;
  }

  packet(ts: number, ...fields: number[][]): void {
    this.add(ts, toU8(concat(int(8, BigInt(ts)), int(10, 1), ...fields)));
  }

  track(args: Omit<TrackDescriptorArgs, 'uuid'>): bigint {
    const uuid = this.nextUuid++;
    this.add(0, buildTracePacket({seqId: 1, trackDescriptor: buildTrackDescriptor({...args, uuid})}));
    return uuid;
  }

  counter(parentUuid: bigint, name: string): bigint {
    return this.track({name, parentUuid, counter: {unit: COUNTER_UNIT_COUNT, unitName: 'count'}});
  }

  sample(trackUuid: bigint, ts: number, value: number): void {
    this.event(ts, buildTrackEvent({type: TRACK_EVENT_COUNTER, trackUuid, categories: [], counterValue: BigInt(value)}));
  }

  slice(trackUuid: bigint, {category, name, ts, dur, args, flows, extra = []}: Slice): void {
    const begin = buildTrackEvent({
      type: dur === 0 ? TRACK_EVENT_INSTANT : TRACK_EVENT_BEGIN, trackUuid, categories: category.split(','), name,
      debugAnnotations: args, flowIds: flows?.map(BigInt),
    });
    this.event(ts, toU8(concat(begin, extra)));
    if (dur > 0) this.event(ts + dur, buildTrackEvent({type: TRACK_EVENT_END, trackUuid, categories: []}));
  }

  attribute(name: string, value: unknown): void {
    this.packet(0, bytes(126, bytes(1, concat(str(1, name), str(3, JSON.stringify(value))))));
  }

  encode(): Uint8Array {
    // Array.sort is stable: events with one timestamp keep the order they were added in.
    return Buffer.concat(this.packets.sort((a, b) => a.ts - b.ts).map(({data}) => framePacket(data)));
  }

  private event(ts: number, trackEvent: Uint8Array): void {
    this.add(ts, buildTracePacket({timestampNs: BigInt(ts), clockId: CLOCK_BOOTTIME, seqId: 1, trackEvent}));
  }

  private add(ts: number, data: Uint8Array): void {
    this.packets.push({ts, data});
  }
}

/** Processes, threads, scheduling, memory and CPU counters, as Linux system tracing records them. */
class System {
  private readonly threads: {pid: number; tid: number; name: string; from: number; to: number}[] = [];
  private readonly processes: {pid: number; from: number; to: number}[] = [];

  constructor(private readonly trace: Trace) {}

  process(pid: number, parent: number, name: string, from: number, to: number, threads = 1): void {
    this.processes.push({pid, from, to});
    const list = [bytes(1, concat(int(1, pid), int(2, parent), str(3, name), int(7, from)))];
    for (let i = 0; i < threads; i++) {
      this.threads.push({pid, tid: pid + i, name: i === 0 ? name : `${name}-${i}`, from, to});
      if (i > 0) list.push(bytes(2, concat(int(1, pid + i), int(3, pid), str(2, `${name}-${i}`))));
    }
    this.trace.packet(from, bytes(2, concat(...list)));
  }

  /** Runs each thread now and then until the trace ends at `end`. */
  record(end: number, switches: number): void {
    const {trace} = this;
    const step = Math.floor(end / switches);
    const running = Array.from({length: CPUS}, () => ({tid: 0, name: 'swapper'}));
    const alive: typeof this.threads = [];
    const upcoming = [...this.threads].sort((a, b) => a.from - b.from);
    for (let i = 0; i < switches; i++) {
      const ts = (i + 1) * step;
      while (upcoming[0] !== undefined && upcoming[0].from < ts) alive.push(upcoming.shift()!);
      for (let j = alive.length - 1; j >= 0; j--) if (alive[j]!.to < ts) alive.splice(j, 1);
      const cpu = i % CPUS;
      const next = alive.length === 0 ? undefined : alive[trace.random(alive.length)];
      const idle = next === undefined || running.some(({tid}) => tid === next.tid);
      const to = idle ? {tid: 0, name: 'swapper'} : next;
      const from = running[cpu]!;
      running[cpu] = to;
      const event = (time: number, field: number, ...fields: number[][]) =>
        bytes(2, concat(int(1, time), int(2, to.tid), bytes(field, concat(...fields))));
      const events = [];
      if (!idle) {
        events.push(event(ts - 20 * US, 20, str(1, to.name), int(2, to.tid), int(3, 120), int(5, cpu)));
        // The reason belongs to the wait that ended with this wakeup.
        events.push(event(ts - 10 * US, 18, int(1, to.tid), int(2, 1), int(3, 1)));
      }
      // Threads leave the CPU sleeping, waiting for I/O, or still ready to run.
      events.push(event(ts, 4, str(1, from.name), int(2, from.tid), int(3, 120), int(4, i % 3),
        str(5, to.name), int(6, to.tid), int(7, 120)));
      trace.packet(ts, int(13, 2), bytes(1, concat(int(1, cpu), ...events)));
      if (i % 8 === 0 && to.tid !== 0) this.perfSample(ts + US, cpu, to.tid);
    }
    for (const {pid, from, to} of this.processes) {
      for (let i = 1; i <= 8; i++) {
        const memory = concat(int(1, pid), int(3, 40_000 + i * 1000), int(10, i * 100));
        trace.packet(from + Math.floor((to - from) * i / 9), bytes(9, bytes(1, memory)));
      }
    }
    const samples = Math.ceil(switches / 50);
    for (let i = 0; i < samples; i++) {
      const cpus = Array.from({length: CPUS}, (_, cpu) =>
        bytes(3, concat(int(1, cpu), int(2, i * 5 * MS), int(3, 0), int(4, i * MS), int(5, i * 3 * MS), int(6, i * MS))));
      trace.packet(Math.floor(end * (i + 1) / (samples + 1)), bytes(7, concat(
        bytes(1, concat(int(1, 1), int(2, 64_000_000))), bytes(1, concat(int(1, 3), int(2, 30_000_000 + i))),
        bytes(2, concat(int(1, 50), int(2, i))), ...cpus, int(4, i * 3),
        ...Array.from({length: CPUS}, () => int(11, 3_000_000)))));
    }
  }

  private perfSample(ts: number, cpu: number, tid: number): void {
    const pid = this.threads.find((thread) => thread.tid === tid)!.pid;
    this.trace.packet(ts, bytes(66, concat(int(1, cpu), int(2, pid), int(3, tid), int(5, 2), int(6, 1))));
  }
}

/** PyTorch's Kineto profiler: operators with their inputs, launches, and the kernels they start. */
class Kineto {
  private nextEvent = 1;

  /** @param graphNodes GPU nodes in the CUDA graph of this process. */
  constructor(private readonly trace: Trace) {
    // `kineto` is an extension that recordings describe themselves:
    // message Input { bool present; string dtype; repeated int64 dims; repeated int64 strides; string type_name; }
    // message Event { uint64 correlation_id; repeated Input inputs; }
    const field = (name: string, number: number, type: number, {repeated = false, message = ''} = {}) => concat(
      str(1, name), int(3, number), int(4, repeated ? 3 : 1), int(5, type), message === '' ? [] : str(6, message));
    const input = concat(str(1, 'BenchInput'), ...[field('present', 1, 8), field('dtype', 2, 9),
      field('dims', 3, 3, {repeated: true}), field('strides', 4, 3, {repeated: true}),
      field('type_name', 5, 9)].map((item) => bytes(2, item)));
    const event = concat(str(1, 'BenchEvent'), ...[field('correlation_id', 1, 4),
      field('inputs', 2, 11, {repeated: true, message: '.bench.BenchInput'})].map((item) => bytes(2, item)));
    const holder = concat(str(1, 'BenchExtension'), bytes(6, concat(
      field('kineto', 9_000, 11, {message: '.bench.BenchEvent'}), str(2, '.perfetto.protos.TrackEvent'))));
    trace.packet(0, bytes(72, bytes(1, bytes(1, concat(str(1, 'bench.proto'), str(2, 'bench'),
      str(3, 'protos/perfetto/trace/track_event/track_event.proto'),
      bytes(4, input), bytes(4, event), bytes(4, holder), str(12, 'proto2'))))));
  }

  device(gpus: number): void {
    const gpu = concat(str(1, 'NVIDIA H100'), str(2, 'NVIDIA'), str(3, 'H100'), str(4, 'Hopper'));
    this.trace.packet(0, bytes(128, concat(...Array.from({length: gpus}, () => bytes(1, gpu)))));
  }

  /** Ties GPU work with context `pid` to its process. All kernel names must be known here. */
  context(pids: readonly number[], kernels: readonly string[]): void {
    this.trace.packet(0, int(13, 1), bytes(12, concat(
      ...pids.map((pid) => bytes(23, concat(int(1, pid), int(2, pid), int(3, 4)))),
      ...[0, 1].map((stream) => bytes(24, concat(int(1, stream + 1), str(2, `Stream #${stream}`)))),
      bytes(24, concat(int(1, 9), str(2, 'MemoryTransfer'))),
      ...kernels.map((name, i) => bytes(24, concat(int(1, 10 + i), str(2, name), int(4, 2)))),
      // Also used by System, which shares this packet sequence.
      bytes(26, concat(int(1, 1), str(2, 'io_schedule'))))));
  }

  operator(track: bigint, name: string, ts: number, dur: number, variant: number): void {
    const tensor = (first: number) => bytes(2, concat(int(1, 1), str(2, 'SCALAR_TYPE_FLOAT'),
      int(3, first), int(3, 64), int(4, 64), int(4, 1), str(5, 'Tensor')));
    const extra = bytes(9_000, concat(int(1, this.nextEvent++), tensor(8 + variant % 16), tensor(32)));
    this.trace.slice(track, {category: 'cpu_op', name, ts, dur, extra});
  }

  /** A launch that starts `kernels` one after the other. Returns when the last one ends. */
  launch(track: bigint, name: string, ts: number, gpu: {
    readonly pid: number;
    readonly index: number;
    readonly start: number;
    readonly dur: number;
    readonly kernels: readonly number[];
    readonly graph?: number;
    readonly transfer?: boolean;
  }): number {
    const id = this.nextEvent;
    this.nextEvent += gpu.kernels.length;
    // The launch lists what it submitted, and shares the first correlation ID.
    const correlation = bytes(3_000, concat(...gpu.kernels.map((_, i) => int(1, id + i))));
    this.trace.slice(track, {category: 'cuda_runtime', name, ts, dur: 4 * US,
      extra: concat(correlation, int(3_001, 4), bytes(9_000, int(1, id)))});
    const info = (key: string, value: string | number) => bytes(6, concat(str(1, key), str(2, String(value))));
    let start = gpu.start;
    for (const [i, kernel] of gpu.kernels.entries()) {
      const stream = i % 2;
      const kind = gpu.transfer ? [int(14, 9), info('bytes', 4096)] : [int(14, 10 + kernel)];
      const graph = gpu.graph === undefined ? [] : [info('graph id', gpu.graph), info('graph node id', i + 1),
        info('graph_node_deps', i), ...(i === 0 ? [] : [int(18, id + i - 1)])];
      this.trace.packet(start, int(13, 2), bytes(53, concat(int(1, id + i), int(2, gpu.dur), int(5, gpu.pid),
        int(10, id + i), int(11, gpu.index), int(13, stream + 1), info('stream', stream), info('device', gpu.index),
        ...kind, ...graph)));
      start += gpu.dur;
    }
    return start;
  }

  /** Values of the GPU counters the modules look for, `samples` times. */
  counters(gpus: number, from: number, to: number, samples: number): void {
    const names = ['GPU Utilization', 'Memory Utilization', 'GPU Memory', 'hbm__bytes.sum', 'llc__bytes.sum', 'llc__read_hit_rate.pct'];
    const double = (field: number, value: number) => {
      const data = new Uint8Array(8);
      new DataView(data.buffer).setFloat64(0, value, true);
      return concat(encodeTag(field, 1), data);
    };
    for (let gpu = 0; gpu < gpus; gpu++) {
      const specs = names.map((name, i) => bytes(1, concat(int(1, i + 1), str(2, name))));
      this.trace.packet(1, bytes(12, bytes(47, concat(int(1, gpu + 1), int(3, gpu), bytes(2, concat(...specs))))));
      for (let i = 0; i < samples; i++) {
        this.trace.packet(from + Math.floor((to - from) * i / samples), int(13, 2), bytes(52, concat(int(4, gpu + 1),
          ...names.map((_, id) => bytes(2, concat(int(1, id + 1), double(3, 10 + (i + id) % 80)))))));
      }
    }
  }
}

const TOOLS = ['read', 'bash', 'edit', 'grep', 'codemode'];
const TEXT = 'Fix the failing test and explain the cause in two sentences. '.repeat(4);

/**
 * One long agent session with subagents, on a machine that also recorded its
 * scheduling, and the inference server that answered some of its requests.
 */
export function agentTrace(scale: number): Uint8Array {
  const trace = new Trace();
  const system = new System(trace);
  const kineto = new Kineto(trace);
  const turns = 50 * scale;
  const responsesPerTurn = 5;
  const children = 10 * scale;
  const matched = 60 * scale;
  const end = turns * responsesPerTurn * 100 * MS + 200 * MS;
  const serverPid = 100_000;
  const calls: {id: string; ts: number}[] = [];

  const capture = (index: number, from: number, prompts: number, parent?: {id: string; flow: number}) => {
    const pid = 1_000 + index * 10;
    const id = `session-${index}`;
    const to = from + prompts * responsesPerTurn * 100 * MS;
    const model = index % 2 === 0 ? 'model-a' : 'model-b';
    const processTrack = trace.track({name: 'pi', process: {pid, processName: 'pi', labels: [`session:${id}`]}});
    const root = trace.track({name: 'agentprof.capture', parentUuid: processTrack});
    const thread = trace.track({thread: {pid, tid: pid, threadName: 'pi'}, parentUuid: processTrack});
    const [requests, responses, session, ...lanes] = ['Requests', 'Responses', 'Session', 'Tools', 'Tools', 'Tools']
      .map((name) => trace.track({name, parentUuid: root}));
    const counters = ['Input tokens', 'Output tokens', 'Context size', 'Context: User prompts', 'Resident memory',
      'JS heap', 'CPU time (interval)', 'Dropped events', 'Queue depth', 'Lane overflows'].map((name) => trace.counter(root, name));
    const metadata = {provider: 'provider', model, effort: 'high', harness: 'pi', context_window_tokens: 200_000};
    trace.slice(thread!, {category: 'pi.metadata', name: 'profile (1)', ts: from, dur: to - from - 1, args: {
      ...metadata, kind: 'capture', capture_id: root.toString(16), session_id: id, label: `run ${index}`,
      session_labels: ['nightly', 'bench'], unavailable_child_sessions: 0, schema_version: 1,
      ...(parent === undefined ? {} : {parent_session: parent.id, child_role: 'worker'})}});
    if (parent !== undefined) {
      trace.slice(thread!, {category: 'pi.session', name: 'prompt-input', ts: from + US, dur: 0, flows: [parent.flow]});
    }
    trace.slice(session!, {category: 'pi.session', name: 'skill: testing', ts: from + US, dur: 0,
      args: {kind: 'skill', source: 'project', revision: '1', estimated_tokens: 300}});
    system.process(pid, 1, 'pi', 0, end, 4);

    for (let turn = 0; turn < prompts; turn++) {
      const turnStart = from + turn * responsesPerTurn * 100 * MS + 2 * US;
      const turnDur = responsesPerTurn * 100 * MS - 10 * US;
      trace.slice(thread!, {category: 'pi.agent,pi.prompt-data', name: 'prompt', ts: turnStart, dur: turnDur - MS,
        args: {kind: 'prompt', text: TEXT, turn_id: `${id}-${turn}`}});
      if (turn % 10 === 9) {
        trace.slice(session!, {category: 'pi.session', name: 'compact', ts: turnStart + US, dur: MS,
          args: {kind: 'compaction', reason: 'threshold', tokens_before: 150_000, tokens_after: 20_000,
            summary_chars: 900, input_tokens: 150_000, output_tokens: 400, cost_usd: 0.015,
            cost_input_usd: 0.012, cost_output_usd: 0.003}});
        // Ends after the turn, and belongs to no turn.
        trace.slice(lanes[0]!, {category: 'pi.tools', name: 'bash', ts: turnStart + turnDur, dur: 5 * US,
          args: {kind: 'tool-execution', call_id: `${id}-${turn}-late`, is_error: false}});
      }
      for (let step = 0; step < responsesPerTurn; step++) {
        const key = `${id}-${turn}-${step}`;
        const ts = turnStart + step * 100 * MS + 10 * US;
        const tokens = 1_000 + (turn * responsesPerTurn + step) % 100 * 1_000;
        trace.slice(thread!, {category: 'pi.agent', name: 'turn', ts, dur: 98 * MS, args: {kind: 'turn', index: step}});
        trace.slice(requests!, {category: 'pi.llm', name: 'request', ts, dur: 45 * MS, args: {
          kind: 'provider-request', phase: 'response-headers', provider: 'provider', model, request_id: key,
          response_id: `r-${key}`, status_code: 200,
          context: {version: 1, stage: 'transcript-observed', basis: 'chars/4', coverage: 'partial', baseline: step === 0,
            model, estimated_tokens: tokens, reported_tokens: tokens, window_tokens: 200_000, omitted_changes: 0,
            categories: {system: 400, tools: 900, prompts: 300, results: tokens - 1_600},
            changes: [0, 1, 2].map((item) => ({id: `${key}-${item}`, category: item === 0 ? 'assistant' : 'results',
              change: 'added', tokens: 200, delta_tokens: 200, chars: 800, label: 'Tool result', source_kind: 'tool',
              source_id: step === 0 ? '' : `${id}-${turn}-${step - 1}-${item}`}))}}});
        const text: Args = step === responsesPerTurn - 1 ? {text: TEXT, text_truncated: false} : {};
        trace.slice(responses!, {category: 'pi.llm', name: 'response', ts: ts + US, dur: 44 * MS, args: {
          kind: 'assistant-message', provider: 'provider', model, first_content_ns: 9 * MS, duration_ns: 44 * MS,
          input_tokens: 200, output_tokens: 220, cache_read_tokens: tokens - 500, cache_write_tokens: 300,
          cost_input_usd: 0.0006, cost_output_usd: 0.0033, cost_cache_read_usd: (tokens - 500) * 3e-7,
          cost_cache_write_usd: 0.001125, cost_usd: 0.005025 + (tokens - 500) * 3e-7,
          stop_reason: step === responsesPerTurn - 1 ? 'stop' : 'toolUse', request_id: key, response_id: `r-${key}`, ...text}});
        if (index === 0 && calls.length < matched) calls.push({id: key, ts: ts + US});
        for (const [i, value] of [tokens, 220, tokens, 300, 90 * MS, 50 * MS, 2_000, 0, 3, 0].entries()) {
          trace.sample(counters[i]!, ts + 46 * MS, value);
        }
        // Three overlapping tools, one of them a script that makes its own calls.
        for (const [lane, track] of lanes.entries()) {
          const name = TOOLS[(turn + step + lane) % TOOLS.length]!;
          const callId = `${key}-${lane}`;
          const start = ts + 47 * MS + lane * MS;
          const child = index === 0 && lane === 0 && step === 0 && turn % 5 === 0 && turn / 5 < children;
          const flow = trace.flow();
          trace.slice(thread!, {category: 'pi.tools', name: 'tool-preflight', ts: start - US, dur: 0,
            args: {name, call_id: callId, intent: 'Check the result', args: {command: 'npm test'}}});
          trace.slice(track, {category: 'pi.tools', name, ts: start, dur: (30 + lane) * MS, flows: [flow], args: {
            kind: name === 'codemode' ? 'script' : 'tool-execution', name, call_id: callId, is_error: (turn + lane) % 9 === 0,
            args: {command: 'npm test', timeout: 20}, output: TEXT, ...(name === 'codemode' ? {language: 'JavaScript', line_count: 9} : {}),
            ...(child ? {child_session: `session-${turn / 5 + 1}`} : {})}});
          if (name === 'codemode') {
            for (let i = 0; i < 4; i++) {
              trace.slice(track, {category: 'pi.tools', name: i === 3 ? 'classify' : 'read', ts: start + (1 + i * 5) * MS, dur: 4 * MS,
                args: {kind: i === 3 ? 'model-call' : 'tool-execution', call_id: `${callId}.${i}`, parent_call_id: callId,
                  is_error: false, ...(i === 3 ? {provider: 'provider', model, model_kind: 'classifier', input_tokens: 40,
                    output_tokens: 2, total_tokens: 42, cost_usd: 0.001, question_count: 1} : {})}});
            }
          }
          if (name === 'bash') system.process(200_000 + index * 5_000 + (turn * responsesPerTurn + step), pid, 'npm', start + MS, start + 20 * MS);
          if (child) capture(turn / 5 + 1, start + MS, 2, {id, flow});
        }
      }
    }
  };
  capture(0, 100 * MS, turns);

  // Each matched request ran four steps on the server. Every fourth one replayed a graph.
  const kernels = ['attention', 'feed_forward', 'norm', 'sampler'];
  const graphNodes = 16;
  system.process(serverPid, 1, 'server', 0, end, 2);
  kineto.device(1);
  kineto.context([serverPid], kernels);
  const server = trace.track({process: {pid: serverPid, processName: 'server', labels: ['rank #0']}});
  const worker = trace.track({thread: {pid: serverPid, tid: serverPid, threadName: 'scheduler'}, parentUuid: server});
  const profiler = trace.track({name: 'PyTorch Profiler', parentUuid: server});
  trace.slice(trace.track({name: 'Spans', parentUuid: profiler}), {category: 'pytorch', name: 'PyTorch Profiler (0)', ts: 50 * MS, dur: end - 100 * MS});
  // Every fourth step also runs a kernel that records its own operations.
  const progress = trace.track({name: 'Kernel progress', parentUuid: server});
  const cores = Array.from({length: 8}, (_, core) => trace.track({name: `Core #${core}`, parentUuid: server}));
  const steps: object[] = [];
  const annotate = (name: string, ts: number, dur: number, args: Args) =>
    trace.slice(worker, {category: 'user_annotation', name, ts, dur, args});
  const annotation = (args: Args): Args => ({scope: 'user_scope', ...args});
  for (const [index, {id, ts}] of calls.entries()) {
    for (let step = 0; step < 4; step++) {
      const start = ts + 2 * MS + step * 10 * MS;
      const forward = index * 4 + step + 1;
      const stage = step === 0 ? 'EXTEND' : 'DECODE';
      const replay = step === 3;
      const tokens = step === 0 ? 1_000 : 1;
      const shared = step === 1;
      const reqs = shared
        ? [{rid: `rid-${id}`, n_q: tokens, n_kv: 1_000 + step}, {rid: `rid-ext-${forward}`, n_q: 1, n_kv: 2_000}]
        : [{rid: `rid-${id}`, n_q: tokens, n_kv: 1_000 + step}];
      const bs = reqs.length;
      steps.push({forward_id: forward, stage, bs, reqs,
        ...(replay ? {graph_key: 'decode-1'} : {})});
      annotate('sglang.step', start, 9 * MS, annotation({forward_id: forward, mode: stage, batch_size: bs}));
      const gpu = {pid: serverPid, index: 0, dur: 20 * US};
      if (replay) {
        annotate('sglang.graph_replay', start + 10 * US, 100 * US, annotation({graph_key: 'decode-1'}));
        kineto.launch(worker, 'cudaGraphLaunch', start + 20 * US, {...gpu, start: start + 50 * US, graph: 7,
          kernels: Array.from({length: graphNodes}, (_, node) => node % 3)});
        continue;
      }
      for (let layer = 0; layer < 8; layer++) {
        const layerStart = start + (10 + layer * 1_000) * US;
        annotate('sglang.stage', layerStart, 950 * US, annotation({stage: layer % 2 === 0 ? 'attention' : 'ffn', layer_id: layer}));
        for (let op = 0; op < 3; op++) {
          const opStart = layerStart + (10 + op * 300) * US;
          annotate('sglang.op', opStart, 250 * US, annotation({op: `op_${op}`}));
          kineto.operator(worker, 'aten::mm', opStart + 10 * US, 100 * US, layer);
          kineto.launch(worker, 'cudaLaunchKernel', opStart + 20 * US, {...gpu, start: opStart + 60 * US, kernels: [op]});
        }
      }
      if (step !== 2) continue;
      const kernelStart = start + 8_300 * US;
      kineto.launch(worker, 'cudaLaunchKernel', start + 8_200 * US, {...gpu, start: kernelStart, dur: 500 * US, kernels: [0]});
      for (let op = 0; op < 24; op++) {
        trace.slice(progress, {category: 'kernel', name: `op_${op % 3}`, ts: kernelStart + (5 + op * 20) * US, dur: 20 * US, args: {
          launch: index, stage: op % 6 < 3 ? 'attention' : 'ffn', op: `op_${op % 3}`, layer_id: Math.floor(op / 3),
          work_ns: 18 * US, wait_ns: op % 3 * US, max_work_ns: 20 * US, operation: op, workers: 8, last_worker: 'Core #1'}});
        for (const [core, track] of cores.entries()) {
          trace.slice(track, {category: 'kernel', name: `op_${op % 3}`, ts: kernelStart + (5 + op * 20) * US,
            dur: (core === 1 ? 20 : 10 + core) * US, args: {launch: index, operation: op}});
        }
      }
    }
  }
  trace.attribute('sglang_requests', calls.map(({id}) => ({rid: `rid-${id}`, request_id: id, response_id: `r-${id}`,
    prompt_tokens: 1_000, completion_tokens: 220})));
  trace.attribute('sglang_steps', steps);
  trace.attribute('sglang_graph_map', {'decode-1': Array.from({length: graphNodes}, (_, node) => ({seg: 0, idx: node, node: node + 1,
    gpu_idx: node, type: 'kernel', stage: 'attention', op: 'op_0', layer: node % 8}))});
  system.record(end, 10_000 * scale);
  return trace.encode();
}

/** A training run on several ranks, profiled for `20 * scale` steps. */
export function trainingTrace(scale: number): Uint8Array {
  const trace = new Trace();
  const kineto = new Kineto(trace);
  const ranks = 4;
  const steps = 20 * scale;
  const layers = 12;
  const stepDur = 4 * MS;
  const from = 100 * MS;
  const to = from + steps * stepDur;
  const pids = Array.from({length: ranks}, (_, rank) => 1_000 + rank * 10);
  const kernels = ['gemm', 'gemm_backward', 'nccl_all_reduce', 'optimizer_step'];
  kineto.device(ranks);
  kineto.context(pids, kernels);
  trace.attribute('distributedInfo', {backend: 'nccl', rank: 0, world_size: ranks});

  for (const [rank, pid] of pids.entries()) {
    const process = trace.track({process: {pid, processName: 'python3', labels: [`rank #${rank}`]}});
    const thread = trace.track({thread: {pid, tid: pid, threadName: 'main'}, parentUuid: process});
    const autograd = trace.track({thread: {pid, tid: pid + 1, threadName: 'pt_autograd_0'}, parentUuid: process});
    const profiler = trace.track({name: 'PyTorch Profiler', parentUuid: process});
    trace.slice(trace.track({name: 'Spans', parentUuid: profiler}),
      {category: 'pytorch', name: 'PyTorch Profiler (0)', ts: from - MS, dur: to - from + 2 * MS});
    let gpu = from;
    const launch = (track: bigint, ts: number, kernel: number, transfer = false) => {
      gpu = kineto.launch(track, transfer ? 'cudaMemcpyAsync' : 'cudaLaunchKernel', ts,
        {pid, index: rank, start: Math.max(gpu, ts + 10 * US), dur: (20 + trace.random(40)) * US, kernels: [kernel], transfer});
    };
    for (let step = 0; step < steps; step++) {
      const start = from + step * stepDur;
      const annotate = (name: string, offset: number, dur: number, args?: Args) =>
        trace.slice(thread, {category: 'user_annotation', name, ts: start + offset * US, dur: dur * US, args});
      annotate(`ProfilerStep#${step}`, 0, 3_900, {Rank: rank});
      const phase = (name: string, offset: number, dur: number, track: bigint, kernel: number) => {
        annotate(name, offset, dur);
        for (let layer = 0; layer < layers; layer++) {
          const ts = start + (offset + 10 + layer * 100) * US;
          if (track === thread) {
            // record_function() as Python sees it, with the annotation inside.
            trace.slice(track, {category: 'python_function', name: 'torch/autograd/profiler.py: __enter__', ts, dur: 90 * US});
            trace.slice(track, {category: 'python_function', name: 'torch/_ops.py: __call__', ts: ts + US, dur: 87 * US});
            trace.slice(track, {category: 'cpu_op', name: '_record_function_enter_new', ts: ts + 2 * US, dur: 85 * US});
            trace.slice(track, {category: 'user_annotation', name: `layer.${layer}`, ts: ts + 3 * US, dur: 82 * US});
          }
          kineto.operator(track, 'aten::linear', ts + 5 * US, 70 * US, layer);
          kineto.operator(track, 'aten::matmul', ts + 6 * US, 60 * US, layer + step);
          kineto.operator(track, 'aten::mm', ts + 7 * US, 50 * US, layer + rank);
          trace.slice(track, {category: 'cpu_instant_event', name: '[memory]', ts: ts + 8 * US, dur: 0, args: {
            'Device Type': 1, 'Device Id': rank, Bytes: layer % 2 === 0 ? 4_096 * (layer + 1) : -4_096 * layer,
            'Total Allocated': 1_000_000 + layer * 4_096, 'Total Reserved': 2_000_000}});
          launch(track, ts + 20 * US, layer === layers - 1 ? 2 : kernel, layer === 0);
        }
      };
      phase('## forward ##', 10, 1_300, thread, 0);
      phase('## backward ##', 1_320, 1_300, autograd, 1);
      trace.slice(thread, {category: 'python_function', name: 'torch/autograd/graph.py: _engine_run_backward', ts: start + 1_330 * US, dur: 1_200 * US});
      annotate('## optimizer ##', 2_630, 600);
      gpu = kineto.launch(thread, 'cudaGraphLaunch', start + 2_640 * US,
        {pid, index: rank, start: Math.max(gpu, start + 2_650 * US), dur: 10 * US, kernels: [3, 3, 3, 3], graph: 5});
    }
  }
  kineto.counters(ranks, from, to, 1_000 * scale);
  // Results of the benchmark that ran while this was recorded.
  trace.slice(trace.track({name: 'PyTorch Workload'}), {category: 'pytorch', name: 'PyTorch Workload', ts: from, dur: to - from, args: {
    span_index: 0, engine: 'bench', label: 'training', samples_per_second: 120.5, batch_size: 8, duration_s: 1.5}});
  return trace.encode();
}

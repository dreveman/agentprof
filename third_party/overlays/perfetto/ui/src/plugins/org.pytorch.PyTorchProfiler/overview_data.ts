// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 The Android Open Source Project
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {formatBytesSi} from '../../base/bytes_format';
import {Time, type time, type duration} from '../../base/time';
import type {Engine} from '../../trace_processor/engine';
import {
  LONG,
  LONG_NULL,
  NUM,
  NUM_NULL,
  STR,
  STR_NULL,
} from '../../trace_processor/query_result';
import {sqlValueToSqliteString} from '../../trace_processor/sql_utils';
import {z} from 'zod';

const distributedSchema = z.object({
  rank: z.number().int().nonnegative(),
  world_size: z.number().int().positive(),
  backend: z.string().optional(),
});

export interface ProfilerSpanMember {
  readonly id: number;
  readonly ts: time;
  readonly duration: duration;
  readonly upid: number;
}

export interface ProfilerSpan {
  readonly id: number;
  readonly ts: time;
  readonly duration: duration;
  readonly name: string;
  readonly upid: number;
  readonly machineId?: number;
  readonly index?: number;
  readonly members?: ReadonlyArray<ProfilerSpanMember>;
  readonly acceleratorLabels?: ReadonlyArray<string>;
  readonly workloadType?: 'Training' | 'Inference';
}

export function normalizeSpanName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed === '' ||
    trimmed === 'PyTorch Profiler' ||
    trimmed === 'Profile' ||
    /^PyTorch Profiler \(\d+\)$/.test(trimmed)
  ) {
    return 'Profile';
  }
  if (
    trimmed === 'PyTorch Workload' ||
    trimmed === 'Workload' ||
    trimmed === 'Benchmark' ||
    /^PyTorch Workload \(\d+\)$/.test(trimmed)
  ) {
    return 'Workload';
  }
  return trimmed;
}

export function groupProfilerSpans(
  rawSpans: ReadonlyArray<
    ProfilerSpanMember & {
      readonly name: string;
      readonly machineId?: number | null;
      readonly spanIndex?: number | null;
    }
  >,
): ProfilerSpan[] {
  const grouped: Array<{
    id: number;
    ts: time;
    end: time;
    name: string;
    upid: number;
    machineId: number;
    spanIndex?: number;
    upids: Set<number>;
    members: ProfilerSpanMember[];
  }> = [];
  for (const raw of rawSpans) {
    const rawEnd = Time.add(raw.ts, raw.duration);
    const rawMachineId = raw.machineId ?? 0;
    const parsedNameIdx = raw.name.match(/^PyTorch Profiler \((\d+)\)$/);
    const fallbackIdx = parsedNameIdx ? Number(parsedNameIdx[1]) : undefined;
    const rawIdx =
      raw.spanIndex !== null &&
      raw.spanIndex !== undefined &&
      Number.isFinite(raw.spanIndex) &&
      raw.spanIndex >= 0
        ? raw.spanIndex
        : fallbackIdx;
    const normalizedName = normalizeSpanName(raw.name);
    const canGroupMultiRank = normalizedName !== 'Workload' && raw.upid > 0;
    const match = canGroupMultiRank
      ? grouped.find(
          (g) =>
            g.name === normalizedName &&
            !g.upids.has(raw.upid) &&
            (g.spanIndex === undefined ||
              rawIdx === undefined ||
              g.spanIndex === rawIdx) &&
            raw.ts < g.end &&
            rawEnd > g.ts,
        )
      : undefined;
    const member: ProfilerSpanMember = {
      id: raw.id,
      ts: raw.ts,
      duration: raw.duration,
      upid: raw.upid,
    };
    if (match) {
      match.ts = Time.min(match.ts, raw.ts);
      match.end = Time.max(match.end, rawEnd);
      if (match.spanIndex === undefined && rawIdx !== undefined) {
        match.spanIndex = rawIdx;
      }
      match.upids.add(raw.upid);
      match.members.push(member);
    } else {
      grouped.push({
        id: raw.id,
        ts: raw.ts,
        end: rawEnd,
        name: normalizedName,
        upid: raw.upid,
        machineId: rawMachineId,
        spanIndex: rawIdx,
        upids: new Set([raw.upid]),
        members: [member],
      });
    }
  }
  const perMachineCount = new Map<number, number>();
  return grouped.map((g) => {
    const machineOrdinal = perMachineCount.get(g.machineId) ?? 0;
    perMachineCount.set(g.machineId, machineOrdinal + 1);
    return {
      id: g.id,
      ts: g.ts,
      duration: g.end - g.ts,
      name: g.name,
      upid: g.upid,
      machineId: g.machineId,
      index: g.spanIndex ?? machineOrdinal,
      members: g.members,
    };
  });
}

export interface DurationStats {
  readonly count: number;
  readonly total: duration;
  readonly mean: duration;
  readonly min: duration;
  readonly p50: duration;
  readonly p90: duration;
  readonly p95: duration;
  readonly p99: duration;
  readonly max: duration;
}

export function computeDurationStats(
  durations: ReadonlyArray<duration>,
): DurationStats | undefined {
  if (durations.length === 0) return undefined;
  const sorted = [...durations].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let total = 0n;
  for (const d of sorted) {
    total += d;
  }
  const n = sorted.length;
  const pct = (p: number): duration => {
    if (n === 1) return sorted[0]!;
    const pos = (p / 100) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    const loVal = sorted[lo]!;
    const hiVal = sorted[hi]!;
    if (lo === hi) return loVal;
    const frac = pos - lo;
    const diff = Number(hiVal - loVal);
    return loVal + BigInt(Math.round(diff * frac));
  };
  return {
    count: n,
    total,
    mean: total / BigInt(n),
    min: sorted[0]!,
    p50: pct(50),
    p90: pct(90),
    p95: pct(95),
    p99: pct(99),
    max: sorted[n - 1]!,
  };
}

export interface StepMarker {
  readonly id: number;
  readonly ts: time;
  readonly name: string;
  readonly stepNumber: number;
}

export interface StepInterval {
  readonly marker: StepMarker;
  readonly end: time;
  readonly duration: duration;
}

export interface StepTiming {
  readonly markers: ReadonlyArray<StepMarker>;
  readonly intervals: ReadonlyArray<StepInterval>;
  readonly mean?: duration;
  readonly min?: duration;
  readonly p50?: duration;
  readonly p90?: duration;
  readonly p95?: duration;
  readonly p99?: duration;
  readonly max?: duration;
}

export const KERNEL_LAUNCH_METRIC_KEYS = [
  'workgroup_size',
  'grid_size',
  'launch.workgroup_size.x',
  'launch.workgroup_size.y',
  'launch.workgroup_size.z',
  'launch.grid_size.x',
  'launch.grid_size.y',
  'launch.grid_size.z',
  'registers_per_thread',
  'allocatedRegistersPerBlock',
  'shared_mem_dynamic',
  'shared_mem_static',
  'allocatedSharedMemPerBlock',
  'barriers_per_block',
  'thread_count',
  'waves_per_multiprocessor',
  'blocks per SM',
  'func_cache_config',
  'stream',
  'sm__maximum_warps_per_active_cycle_pct',
  'sm__maximum_warps_avg_per_active_cycle',
  'occupancy_limit_blocks',
  'occupancy_limit_registers',
  'occupancy_limit_shared_mem',
  'occupancy_limit_warps',
  'occupancy_limit_barriers',
  'launch__pe_tile_size',
  'launch__pe_tile_x',
  'launch__pe_tile_y',
  'launch__ls_per_pe',
  'launch__layer_count',
  'job_name',
  'executable_id',
  'layer_id',
] as const;

export interface KernelSummary {
  readonly spanId?: number;
  readonly name: string;
  readonly count: number;
  readonly total: duration;
  readonly minDuration?: duration;
  readonly p50Duration?: duration;
  readonly p90Duration?: duration;
  readonly p95Duration?: duration;
  readonly p99Duration?: duration;
  readonly maxDuration?: duration;
  readonly ugpu?: number;
  readonly sampleId: number;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly metrics?: Readonly<Record<string, number | string>>;
}

export interface OperatorSummary {
  readonly spanId?: number;
  readonly name: string;
  readonly count: number;
  readonly self: duration;
  readonly inclusive: duration;
  readonly minDuration?: duration;
  readonly p50Duration?: duration;
  readonly p90Duration?: duration;
  readonly p95Duration?: duration;
  readonly p99Duration?: duration;
  readonly maxDuration?: duration;
  readonly invalidSelf: number;
  readonly sampleId: number;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly kernels?: ReadonlyArray<KernelSummary>;
}

export interface FunctionSummary {
  readonly spanId?: number;
  readonly name: string;
  readonly count: number;
  readonly total: duration;
  readonly minDuration?: duration;
  readonly p50Duration?: duration;
  readonly p90Duration?: duration;
  readonly p95Duration?: duration;
  readonly p99Duration?: duration;
  readonly maxDuration?: duration;
  readonly operatorCalls: number;
  readonly kernelCount?: number;
  readonly sampleId: number;
  readonly sampleTs: time;
  readonly sampleDuration: duration;
  readonly operators: ReadonlyArray<OperatorSummary>;
  readonly kernels?: ReadonlyArray<KernelSummary>;
}

export interface WaterfallEvent {
  readonly kind: 'function' | 'operator' | 'kernel';
  readonly id: number;
  readonly name: string;
  readonly ts: time;
  readonly duration: duration;
  readonly depth: number;
  readonly parentOpId?: number;
}

export interface TensorInputSummary {
  readonly operator: string;
  readonly input: string;
  readonly dtype: string | null;
  readonly dims: ReadonlyArray<string | undefined> | null;
  readonly strides: ReadonlyArray<string | undefined> | null;
  readonly count: number;
}

export interface TensorInputField {
  readonly id: number;
  readonly name: string;
  readonly key: string;
  readonly value: string;
}

export interface TensorMemory {
  readonly deviceType: number;
  readonly deviceId: number;
  readonly events: number;
  readonly peakAllocated: bigint | null;
  readonly peakReserved: bigint | null;
}

export interface MemoryTimelinePoint {
  readonly id: number;
  readonly ts: time;
  readonly deviceType: number;
  readonly deviceId: number;
  readonly deltaBytes: bigint;
  readonly allocatedBytes: bigint;
  readonly reservedBytes: bigint;
  readonly operator: string | null;
}

export interface CudaGraphNode {
  readonly id: number;
  readonly nodeId: number;
  readonly name: string;
  readonly stream: number;
  readonly ts: time;
  readonly duration: duration;
  readonly totalDuration: duration;
  readonly minDuration?: duration;
  readonly p50Duration?: duration;
  readonly p90Duration?: duration;
  readonly p95Duration?: duration;
  readonly p99Duration?: duration;
  readonly maxDuration?: duration;
  readonly callCount: number;
  readonly predecessorNodeIds: ReadonlyArray<number>;
}

export interface CallInstanceRow {
  readonly launchId?: number;
  readonly layer?: number;
  readonly index: number;
  readonly id: number;
  readonly ts: time;
  readonly duration: duration;
  readonly self?: duration;
  readonly kernelCount?: number;
}

export interface CudaGraphSummary {
  readonly graphId: string;
  readonly ugpu: number;
  readonly replayCount: number;
  readonly nodeCount: number;
  readonly streamCount: number;
  readonly totalDuration: duration;
  readonly meanReplayDuration: duration;
  readonly minReplayDuration: duration;
  readonly p50ReplayDuration?: duration;
  readonly p90ReplayDuration?: duration;
  readonly p95ReplayDuration?: duration;
  readonly p99ReplayDuration?: duration;
  readonly maxReplayDuration: duration;
  readonly sampleLaunchId: number | null;
  readonly sampleReplayStart: time;
  readonly sampleReplayDuration: duration;
  readonly hasExplicitDependencies: boolean;
  readonly explicitEdgeCount: number;
  readonly nodes: ReadonlyArray<CudaGraphNode>;
  readonly replays?: ReadonlyArray<CallInstanceRow>;
}

export interface AcceleratorDevice {
  readonly id: number;
  readonly index: number;
  readonly name: string | null;
  readonly vendor: string | null;
  readonly architecture?: string | null;
  readonly smCount?: number | null;
  readonly totalMemory?: bigint | null;
  readonly deviceWork?: number;
  readonly kernelCount?: number;
  readonly kernelTime?: duration;
  readonly busyTime?: duration;
  readonly emptyTime?: duration;
  readonly streamCount?: number;
  readonly utilizationPct?: number | null;
  readonly memoryUtilizationPct?: number | null;
  readonly memoryTransferCount?: number;
  readonly memoryTransferBytes?: number;
  readonly memoryTransferTime?: duration;
  readonly hbmBytes?: number | null;
  readonly llcBytes?: number | null;
  readonly llcReadHitRatePct?: number | null;
  readonly peakMemoryBytes?: number | null;
  readonly kernels?: ReadonlyArray<KernelSummary>;
  readonly cudaGraphs?: ReadonlyArray<CudaGraphSummary>;
}

export interface ExecutionContext {
  readonly pid: number | null;
  readonly pids?: ReadonlyArray<number>;
  readonly processName: string | null;
  readonly ranks: ReadonlyArray<number>;
  readonly worldSize?: number;
  readonly backend?: string;
}

export interface RankStepSpan {
  readonly id: number;
  readonly name: string;
  readonly ts: time;
  readonly duration: duration;
}

export interface RankSummary {
  readonly rank: number;
  // Whether this rank came from a process label, rather than a member ordinal.
  readonly rankRecorded?: boolean;
  readonly upid: number;
  readonly pid: number | null;
  readonly spanId: number;
  readonly spanTs: time;
  readonly spanDuration: duration;
  readonly ugpu: number | null;
  readonly deviceIndex: number | null;
  readonly deviceName: string | null;
  readonly deviceVendor: string | null;
  readonly operatorCalls: number;
  readonly stepCount: number;
  readonly stepTime: duration;
  readonly activeStart: time;
  readonly activeEnd: time;
  readonly activeDuration: duration;
  readonly kernelCount: number;
  readonly kernelTime: duration;
  readonly computeKernelTime: duration;
  readonly collectiveKernelTime: duration;
  readonly deviceBusyTime: duration;
  readonly activityBins: ReadonlyArray<number>;
  readonly steps: ReadonlyArray<RankStepSpan>;
}

export interface WorkloadMetrics {
  readonly sliceId: number;
  readonly ts: time;
  readonly duration: duration;
  readonly name: string;
  readonly trackName: string | null;
  readonly spanIndex: number;
  readonly engine?: string | null;
  readonly label?: string | null;
  readonly latencyBasis?: string | null;
  readonly timestampBasis?: string | null;
  readonly metricBasis?: string | null;
  readonly outputTokenThroughput?: number | null;
  readonly inputTokenThroughput?: number | null;
  readonly totalTokenThroughput?: number | null;
  readonly lastGenerationTokenThroughput?: number | null;
  readonly tpSize?: number | null;
  readonly batchSize?: number | null;
  readonly maxConcurrency?: number | null;
  readonly requestThroughput?: number | null;
  readonly samplesPerSecond?: number | null;
  readonly durationS?: number | null;
  readonly successfulRequests?: number | null;
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly meanTtftMs?: number | null;
  readonly medianTtftMs?: number | null;
  readonly stdTtftMs?: number | null;
  readonly p90TtftMs?: number | null;
  readonly p95TtftMs?: number | null;
  readonly p99TtftMs?: number | null;
  readonly meanTtitMs?: number | null;
  readonly medianTtitMs?: number | null;
  readonly stdTtitMs?: number | null;
  readonly p90TtitMs?: number | null;
  readonly p95TtitMs?: number | null;
  readonly p99TtitMs?: number | null;
  readonly maxTtitMs?: number | null;
  readonly meanE2eLatencyMs?: number | null;
  readonly medianE2eLatencyMs?: number | null;
  readonly stdE2eLatencyMs?: number | null;
  readonly p90E2eLatencyMs?: number | null;
  readonly p95E2eLatencyMs?: number | null;
  readonly p99E2eLatencyMs?: number | null;
}

export interface ProfilerSpanData {
  readonly span: ProfilerSpan;
  readonly timing: StepTiming;
  readonly laneCount: number;
  readonly operatorCalls: number;
  readonly threadCount: number;
  readonly inputCalls: number;
  readonly pythonCalls: number;
  readonly operators: ReadonlyArray<OperatorSummary>;
  readonly memory: ReadonlyArray<TensorMemory>;
  readonly memoryPoints?: ReadonlyArray<MemoryTimelinePoint>;
  readonly tensorInputs: ReadonlyArray<TensorInputSummary>;
  readonly functions: ReadonlyArray<FunctionSummary>;
  readonly context: ExecutionContext;
  readonly ranksSummary?: ReadonlyArray<RankSummary>;
  readonly workloadMetrics?: WorkloadMetrics;
  readonly deviceWork: number;
  readonly acceleratorDevices: ReadonlyArray<AcceleratorDevice>;
  readonly acceleratorApis: ReadonlyArray<string>;
  readonly kernelCount: number;
  readonly kernelTime: duration;
  readonly deviceBusyTime?: duration;
  readonly commandBufferEmptyTime?: duration;
  readonly deviceUtilizationPct?: number | null;
  readonly memoryUtilizationPct?: number | null;
  readonly memoryTransferCount?: number;
  readonly memoryTransferBytes?: number;
  readonly memoryTransferTime?: duration;
  readonly hbmBytes?: number | null;
  readonly llcBytes?: number | null;
  readonly peakMemoryBytes?: number | null;
  readonly deviceEnd: time;
  readonly kernels: ReadonlyArray<KernelSummary>;
  readonly loadTimings?: ReadonlyArray<SpanLoadStepTiming>;
  readonly totalLoadMs?: number;
}

export interface SpanLoadStepTiming {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly status: 'pending' | 'running' | 'done' | 'skipped';
  readonly durationMs?: number;
  readonly startedAtMs?: number;
  readonly rows?: number;
}

export interface SpanLoadProgress {
  readonly currentStepIndex: number;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly currentStepLabel: string;
  readonly currentStepDetail: string;
  readonly startedAtMs: number;
  readonly elapsedMs: number;
  readonly steps: ReadonlyArray<SpanLoadStepTiming>;
}

const SPAN_LOAD_STEP_DEFS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    id: 'step_markers',
    label: 'Step markers',
    detail: 'Scanning ProfilerStep#N annotations and lane counts',
  },
  {
    id: 'span_stats',
    label: 'Profile statistics',
    detail: 'Counting CPU operator calls, threads, and device slices',
  },
  {
    id: 'execution_context',
    label: 'Processes & distributed ranks',
    detail: 'Resolving processes, rank labels, and distributedInfo metadata',
  },
  {
    id: 'workload_metrics',
    label: 'Workload metrics',
    detail: 'Matching Workload Profile slice and benchmark metrics',
  },
  {
    id: 'accelerator_devices',
    label: 'Accelerator devices & transfers',
    detail: 'Computing per-device busy intervals and DMA transfer totals',
  },
  {
    id: 'cpu_operators',
    label: 'CPU operators',
    detail: 'Aggregating cpu_op self and inclusive durations (slices.self_dur)',
  },
  {
    id: 'annotated_functions',
    label: 'Annotated function regions',
    detail: 'Aggregating user_annotation regions and nested CPU operators',
  },
  {
    id: 'tensor_memory',
    label: 'Tensor memory timeline',
    detail: 'Building [memory] allocation timeline and peak bytes',
  },
  {
    id: 'tensor_inputs',
    label: 'Tensor input shapes & strides',
    detail: 'Extracting kineto.inputs[*] dims, dtypes, and strides',
  },
  {
    id: 'gpu_kernels',
    label: 'GPU kernel summaries',
    detail: 'Aggregating kernel durations, launch args, and hardware counters',
  },
  {
    id: 'kernel_attribution',
    label: 'CPU-to-GPU kernel attribution',
    detail: 'Correlating functions and operators to GPU kernels via flows',
  },
  {
    id: 'cuda_graphs',
    label: 'CUDA graph topologies',
    detail: 'Reconstructing CUDA graph kernel launches and dependency edges',
  },
  {
    id: 'device_utilization',
    label: 'Device counter utilization',
    detail: 'Sampling compute, memory, HBM, and LLC counter tracks',
  },
  {
    id: 'multi_rank',
    label: 'Multi-rank comparison',
    detail: 'Computing per-rank CPU step times and device activity windows',
  },
];

export function summarizeSteps(markers: ReadonlyArray<StepMarker>): StepTiming {
  const intervals: StepInterval[] = [];
  for (let i = 0; i + 1 < markers.length; i++) {
    const marker = markers[i]!;
    const next = markers[i + 1]!;
    if (next.stepNumber === marker.stepNumber + 1 && next.ts > marker.ts) {
      intervals.push({marker, end: next.ts, duration: next.ts - marker.ts});
    }
  }
  const stats = computeDurationStats(intervals.map((i) => i.duration));
  if (!stats) return {markers, intervals};
  return {
    markers,
    intervals,
    mean: stats.mean,
    min: stats.min,
    p50: stats.p50,
    p90: stats.p90,
    p95: stats.p95,
    p99: stats.p99,
    max: stats.max,
  };
}

function spanMembers(span: ProfilerSpan): ReadonlyArray<ProfilerSpanMember> {
  return span.members && span.members.length > 0
    ? span.members
    : [{id: span.id, ts: span.ts, duration: span.duration, upid: span.upid}];
}

export function aggregateTensorInputs(
  fields: ReadonlyArray<TensorInputField>,
): TensorInputSummary[] {
  const inputs = new Map<
    string,
    {
      operator: string;
      input: string;
      dtype: string | null;
      dims: Array<string | undefined> | null;
      strides: Array<string | undefined> | null;
    }
  >();
  for (const field of fields) {
    const match = field.key.match(
      /^kineto\.inputs\[(\d+)\](?:\.tensor_list\.tensors\[(\d+)\])?\.(dtype|dims|strides)(?:\[(\d+)\])?$/,
    );
    if (!match) continue;
    const input =
      match[1] + (match[2] === undefined ? '' : ' · tensor ' + match[2]);
    const key = field.id + ':' + input;
    let item = inputs.get(key);
    if (!item) {
      item = {
        operator: field.name,
        input,
        dtype: null,
        dims: null,
        strides: null,
      };
      inputs.set(key, item);
    }
    if (match[3] === 'dtype') {
      item.dtype = field.value.replace(/^SCALAR_TYPE_/, '');
    } else {
      const attribute = match[3] === 'dims' ? 'dims' : 'strides';
      if (match[4] !== undefined) {
        const values = item[attribute] ?? [];
        values[Number(match[4])] = field.value;
        item[attribute] = values;
      } else if (field.value === '[]') {
        item[attribute] = [];
      }
    }
  }
  const groups = new Map<string, TensorInputSummary>();
  for (const input of inputs.values()) {
    const key = JSON.stringify(input);
    const old = groups.get(key);
    groups.set(key, {...input, count: (old?.count ?? 0) + 1});
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.operator.localeCompare(b.operator) ||
      a.input.localeCompare(b.input),
  );
}

export async function loadKernelInstanceMetrics(
  engine: Engine,
  sliceId: number,
): Promise<Record<string, number | string>> {
  const res = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.kernels;
     SELECT key, value FROM org_pytorch_kernel_instance_metrics(${sliceId});`,
  );
  const allowedLaunchKeys = new Set<string>(KERNEL_LAUNCH_METRIC_KEYS);
  const map: Record<string, number | string> = {};
  const it = res.iter({key: STR, value: STR});
  for (; it.valid(); it.next()) {
    if (it.value === '') continue;
    const isCounter =
      !allowedLaunchKeys.has(it.key) &&
      (it.key.includes('__') ||
        it.key.includes('Utilization') ||
        it.key.includes('Memory') ||
        it.key.includes('Power') ||
        it.key.includes('Temperature') ||
        it.key === 'gpufreq');
    if (!allowedLaunchKeys.has(it.key) && !isCounter) continue;
    const num = Number(it.value);
    map[it.key] = Number.isFinite(num) ? num : it.value;
  }
  return map;
}

export async function loadCallInstances(
  engine: Engine,
  kind: 'kernel' | 'operator' | 'function',
  name: string,
  spanId?: number,
  ugpu?: number,
): Promise<CallInstanceRow[]> {
  const escapedName = sqlValueToSqliteString(name);
  const spanFilter = spanId !== undefined ? ` AND span_id = ${spanId}` : '';
  if (kind === 'kernel') {
    const ugpuFilter = ugpu !== undefined ? ` AND ugpu = ${ugpu}` : '';
    const res = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.kernels;
       SELECT id, ts, dur
       FROM org_pytorch_kernel_instances
       WHERE name = ${escapedName}${spanFilter}${ugpuFilter}
       ORDER BY ts, id
       LIMIT 500;`,
    );
    const list: CallInstanceRow[] = [];
    const it = res.iter({id: NUM, ts: LONG, dur: LONG});
    let idx = 1;
    for (; it.valid(); it.next()) {
      list.push({
        index: idx++,
        id: it.id,
        ts: Time.fromRaw(it.ts),
        duration: it.dur,
      });
    }
    return list;
  }
  if (kind === 'operator') {
    const res = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.operators;
       SELECT id, ts, dur, self
       FROM org_pytorch_operator_instances
       WHERE name = ${escapedName}${spanFilter}
       ORDER BY ts, id
       LIMIT 500;`,
    );
    const list: CallInstanceRow[] = [];
    const it = res.iter({id: NUM, ts: LONG, dur: LONG, self: LONG});
    let idx = 1;
    for (; it.valid(); it.next()) {
      list.push({
        index: idx++,
        id: it.id,
        ts: Time.fromRaw(it.ts),
        duration: it.dur,
        self: it.self,
      });
    }
    return list;
  }
  const res = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.operators;
     SELECT id, ts, dur
     FROM org_pytorch_function_instances
     WHERE name = ${escapedName}${spanFilter}
     ORDER BY ts, id
     LIMIT 500;`,
  );
  const list: CallInstanceRow[] = [];
  const it = res.iter({id: NUM, ts: LONG, dur: LONG});
  let idx = 1;
  for (; it.valid(); it.next()) {
    list.push({
      index: idx++,
      id: it.id,
      ts: Time.fromRaw(it.ts),
      duration: it.dur,
    });
  }
  return list;
}

export async function loadSampleWaterfall(
  engine: Engine,
  kind: 'function' | 'operator',
  sampleId: number,
  name: string,
  sampleTs: time,
  sampleDuration: duration,
): Promise<{events: WaterfallEvent[]; totalEvents: number}> {
  const isOperator = kind === 'operator' ? 1 : 0;
  const includeAutograd =
    kind === 'function' && name.toLowerCase().includes('backward') ? 1 : 0;
  const result = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.operators;
     SELECT kind, id, name, ts, dur, depth, parent_op_id, total_events
     FROM org_pytorch_sample_waterfall(
       ${isOperator},
       ${sampleId},
       ${includeAutograd},
       ${sampleTs},
       ${sampleDuration}
     );`,
  );
  const events: WaterfallEvent[] = [];
  let totalEvents = 0;
  const it = result.iter({
    kind: STR,
    id: NUM,
    name: STR,
    ts: LONG,
    dur: LONG,
    depth: NUM,
    parent_op_id: NUM_NULL,
    total_events: NUM,
  });
  for (; it.valid(); it.next()) {
    totalEvents = it.total_events;
    events.push({
      kind:
        it.kind === 'function'
          ? 'function'
          : it.kind === 'kernel'
            ? 'kernel'
            : 'operator',
      id: it.id,
      name: it.name,
      ts: Time.fromRaw(it.ts),
      duration: it.dur,
      depth: it.depth,
      parentOpId: it.parent_op_id ?? undefined,
    });
  }
  return {events, totalEvents};
}

export interface RecordingWaterfallData {
  readonly intervalsByFunction: ReadonlyMap<
    string,
    ReadonlyArray<readonly [time, duration]>
  >;
  readonly depthByFunction: ReadonlyMap<string, number>;
  readonly firstTsByFunction: ReadonlyMap<string, time>;
  readonly functionsOnly: duration;
  readonly kernelsOnly: duration;
  readonly overlap: duration;
}

export async function loadRecordingWaterfall(
  engine: Engine,
  span: ProfilerSpan,
): Promise<RecordingWaterfallData> {
  const result = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.operators;
     SELECT row_kind, name, ts, dur, depth, overlap
     FROM org_pytorch_recording_waterfall(${span.id});`,
  );
  const intervalsByFunction = new Map<
    string,
    Array<readonly [time, duration]>
  >();
  const depthByFunction = new Map<string, number>();
  const firstTsByFunction = new Map<string, time>();
  let functionsOnly = 0n;
  let kernelsOnly = 0n;
  let overlap = 0n;
  const it = result.iter({
    row_kind: STR,
    name: STR,
    ts: LONG,
    dur: LONG,
    depth: NUM,
    overlap: LONG,
  });
  for (; it.valid(); it.next()) {
    if (it.row_kind === 'activity') {
      functionsOnly = it.ts;
      kernelsOnly = it.dur;
      overlap = it.overlap;
      continue;
    }
    const ts = Time.fromRaw(it.ts);
    const list = intervalsByFunction.get(it.name) ?? [];
    list.push([ts, it.dur]);
    intervalsByFunction.set(it.name, list);
    const prevDepth = depthByFunction.get(it.name);
    if (prevDepth === undefined || it.depth < prevDepth) {
      depthByFunction.set(it.name, it.depth);
    }
    const prevFirst = firstTsByFunction.get(it.name);
    if (prevFirst === undefined || ts < prevFirst) {
      firstTsByFunction.set(it.name, ts);
    }
  }
  return {
    intervalsByFunction,
    depthByFunction,
    firstTsByFunction,
    functionsOnly,
    kernelsOnly,
    overlap,
  };
}

export interface RawCudaGraphKernelRow {
  readonly id: number;
  readonly ugpu: number;
  readonly ts: time;
  readonly duration: duration;
  readonly name: string;
  readonly streamId: number;
  readonly graphId: string;
  readonly nodeId: number | null;
  readonly deps: string | null;
  readonly launchId: number | null;
}

function normalizeGraphNodeId(id: number): number {
  return id > 0xffffffff ? Number(BigInt(id) & 0xffffffffn) : id;
}

function parseDepsList(raw: string | null): number[] {
  if (!raw) return [];
  const matches = raw.match(/\d+/g);
  if (!matches) return [];
  return matches
    .map((m) => Number(m))
    .filter((n) => Number.isFinite(n))
    .map((n) => normalizeGraphNodeId(n));
}

export function buildCudaGraphs(
  rows: ReadonlyArray<RawCudaGraphKernelRow>,
  flowEdges: ReadonlyArray<{predId: number; succId: number}> = [],
): CudaGraphSummary[] {
  if (rows.length === 0) return [];
  const groups = new Map<string, RawCudaGraphKernelRow[]>();
  for (const row of rows) {
    const normalizedRow =
      row.nodeId !== null
        ? {...row, nodeId: normalizeGraphNodeId(row.nodeId)}
        : row;
    const key = `${normalizedRow.ugpu}:${normalizedRow.graphId}`;
    const list = groups.get(key) ?? [];
    list.push(normalizedRow);
    groups.set(key, list);
  }

  const flowPredsBySlice = new Map<number, number[]>();
  for (const edge of flowEdges) {
    const list = flowPredsBySlice.get(edge.succId) ?? [];
    list.push(edge.predId);
    flowPredsBySlice.set(edge.succId, list);
  }

  const summaries: CudaGraphSummary[] = [];
  for (const groupRows of groups.values()) {
    const firstRow = groupRows[0];
    if (firstRow === undefined) continue;
    const {ugpu, graphId} = firstRow;
    // Partition into replays by launchId (or by repeating nodeId when launchId is absent).
    const replays: RawCudaGraphKernelRow[][] = [];
    const byLaunch = new Map<number, RawCudaGraphKernelRow[]>();
    for (const r of groupRows) {
      if (r.launchId !== null) {
        const list = byLaunch.get(r.launchId) ?? [];
        list.push(r);
        byLaunch.set(r.launchId, list);
      }
    }
    const hasMultiKernelLaunch = [...byLaunch.values()].some(
      (list) => list.length > 1,
    );
    if (hasMultiKernelLaunch) {
      replays.push(...byLaunch.values());
    } else {
      let current: RawCudaGraphKernelRow[] = [];
      const seenNodes = new Set<number>();
      for (const r of groupRows) {
        if (
          r.nodeId !== null &&
          seenNodes.has(r.nodeId) &&
          current.length > 0
        ) {
          replays.push(current);
          current = [];
          seenNodes.clear();
        }
        if (r.nodeId !== null) seenNodes.add(r.nodeId);
        current.push(r);
      }
      if (current.length > 0) replays.push(current);
    }

    let totalDuration = 0n;
    const replayWallDurations: bigint[] = [];
    const replayInstances: CallInstanceRow[] = [];
    let sampleReplay = replays[0];
    if (sampleReplay === undefined) continue;
    const durationsByNodeKey = new Map<number, bigint[]>();

    for (let rIdx = 0; rIdx < replays.length; rIdx++) {
      const replay = replays[rIdx];
      const firstKernel = replay?.[0];
      if (replay === undefined || firstKernel === undefined) continue;
      if (replay.length > sampleReplay.length) {
        sampleReplay = replay;
      }
      let minTs = BigInt(firstKernel.ts);
      let maxEnd = minTs + BigInt(firstKernel.duration);
      for (let i = 0; i < replay.length; i++) {
        const k = replay[i]!;
        const s = BigInt(k.ts);
        const e = s + BigInt(k.duration);
        if (s < minTs) minTs = s;
        if (e > maxEnd) maxEnd = e;
        totalDuration += k.duration;
        const nKey = k.nodeId ?? i + 1;
        const list = durationsByNodeKey.get(nKey) ?? [];
        list.push(k.duration);
        durationsByNodeKey.set(nKey, list);
      }
      const wallDur = maxEnd > minTs ? maxEnd - minTs : 0n;
      replayWallDurations.push(wallDur);
      replayInstances.push({
        index: rIdx + 1,
        id: firstKernel.id,
        ts: Time.fromRaw(minTs),
        duration: wallDur,
        kernelCount: replay.length,
      });
    }

    const replayStats = computeDurationStats(replayWallDurations);
    const minReplayDuration = replayStats?.min ?? 0n;
    const p50ReplayDuration = replayStats?.p50 ?? 0n;
    const p90ReplayDuration = replayStats?.p90 ?? 0n;
    const p95ReplayDuration = replayStats?.p95 ?? 0n;
    const p99ReplayDuration = replayStats?.p99 ?? 0n;
    const maxReplayDuration = replayStats?.max ?? 0n;
    const meanReplayDuration = replayStats?.mean ?? 0n;

    const sortedSample = [...sampleReplay].sort((a, b) =>
      a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id - b.id,
    );
    const firstSortedSample = sortedSample[0];
    if (firstSortedSample === undefined) continue;
    const nodeIdBySliceId = new Map<number, number>();
    sortedSample.forEach((k, idx) => {
      nodeIdBySliceId.set(k.id, k.nodeId ?? idx + 1);
    });

    const streams = new Set<number>();
    let explicitEdgeCount = 0;
    let sampleMinTs = BigInt(firstSortedSample.ts);
    let sampleMaxEnd = sampleMinTs + BigInt(firstSortedSample.duration);

    const nodes: CudaGraphNode[] = sortedSample.map((k, idx) => {
      const nodeId = k.nodeId ?? idx + 1;
      streams.add(k.streamId);
      const s = BigInt(k.ts);
      const e = s + BigInt(k.duration);
      if (s < sampleMinTs) sampleMinTs = s;
      if (e > sampleMaxEnd) sampleMaxEnd = e;
      const predSet = new Set<number>(parseDepsList(k.deps));
      for (const predSliceId of flowPredsBySlice.get(k.id) ?? []) {
        const mapped = nodeIdBySliceId.get(predSliceId);
        if (mapped !== undefined && mapped !== nodeId) {
          predSet.add(mapped);
        }
      }
      explicitEdgeCount += predSet.size;
      const nodeDurations = durationsByNodeKey.get(nodeId) ?? [k.duration];
      const nodeStats = computeDurationStats(nodeDurations);
      return {
        id: k.id,
        nodeId,
        name: k.name,
        stream: k.streamId,
        ts: k.ts,
        duration: k.duration,
        totalDuration: nodeStats?.total ?? k.duration,
        minDuration: nodeStats?.min ?? k.duration,
        p50Duration: nodeStats?.p50 ?? k.duration,
        p90Duration: nodeStats?.p90 ?? k.duration,
        p95Duration: nodeStats?.p95 ?? k.duration,
        p99Duration: nodeStats?.p99 ?? k.duration,
        maxDuration: nodeStats?.max ?? k.duration,
        callCount: nodeStats?.count ?? 1,
        predecessorNodeIds: [...predSet],
      };
    });

    summaries.push({
      graphId,
      ugpu,
      replayCount: replays.length,
      nodeCount: nodes.length,
      streamCount: streams.size,
      totalDuration,
      meanReplayDuration,
      minReplayDuration,
      p50ReplayDuration,
      p90ReplayDuration,
      p95ReplayDuration,
      p99ReplayDuration,
      maxReplayDuration,
      sampleLaunchId: firstSortedSample.launchId,
      sampleReplayStart: Time.fromRaw(sampleMinTs),
      sampleReplayDuration:
        sampleMaxEnd > sampleMinTs ? sampleMaxEnd - sampleMinTs : 0n,
      hasExplicitDependencies: explicitEdgeCount > 0,
      explicitEdgeCount,
      nodes,
      replays: replayInstances,
    });
  }

  return summaries.sort((a, b) =>
    a.totalDuration > b.totalDuration
      ? -1
      : a.totalDuration < b.totalDuration
        ? 1
        : a.graphId.localeCompare(b.graphId),
  );
}

export function isSidecarTraceFileName(name: string): boolean {
  const base = name.split(/[/\\]/).pop() ?? name;
  return /(?:^|[_.-])(?:workload|gpu_counters|counters)\./i.test(base);
}

export function isPrimaryPyTorchTraceFileName(name: string): boolean {
  const base = name.split(/[/\\]/).pop() ?? name;
  return /\bpt\.trace\b/i.test(base);
}

export function prioritizeTraceFiles<T>(
  files: ReadonlyArray<T>,
  getName: (item: T) => string,
  getSize?: (item: T) => number,
): T[] {
  return [...files]
    .map((item, index) => {
      const name = getName(item);
      const priority = isPrimaryPyTorchTraceFileName(name)
        ? 0
        : isSidecarTraceFileName(name)
          ? 2
          : 1;
      const size = getSize ? getSize(item) : 0;
      return {item, index, priority, size};
    })
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.priority === 2 && a.size !== b.size) return b.size - a.size;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

export function formatTraceFileLabel(name: string, sizeBytes: number): string {
  const shortName = name.split(/[/\\]/).pop() ?? name;
  const safeBytes =
    Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0;
  return `${shortName} (${formatBytesSi(safeBytes)})`;
}

export async function loadTraceArchiveFiles(engine: Engine): Promise<string[]> {
  const res = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.spans;
     SELECT name, size FROM org_pytorch_trace_files;`,
  );
  const raw: Array<{name: string; size: number}> = [];
  const it = res.iter({name: STR, size: NUM});
  for (; it.valid(); it.next()) {
    raw.push({name: it.name, size: Number(it.size)});
  }
  return prioritizeTraceFiles(
    raw,
    (f) => f.name,
    (f) => f.size,
  ).map((f) => formatTraceFileLabel(f.name, f.size));
}

export async function loadProfilerSpans(
  engine: Engine,
): Promise<ProfilerSpan[]> {
  const result = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.spans;
     SELECT id, ts, dur, name, upid, machine_id, span_index
     FROM org_pytorch_raw_spans
     ORDER BY ts, id;`,
  );
  const raw: Array<
    ProfilerSpanMember & {
      name: string;
      machineId?: number | null;
      spanIndex?: number | null;
    }
  > = [];
  const it = result.iter({
    id: NUM,
    ts: LONG,
    dur: LONG,
    name: STR,
    upid: NUM,
    machine_id: NUM_NULL,
    span_index: NUM_NULL,
  });
  for (; it.valid(); it.next()) {
    raw.push({
      id: it.id,
      ts: Time.fromRaw(it.ts),
      duration: it.dur,
      name: it.name,
      upid: it.upid,
      machineId: it.machine_id,
      spanIndex: it.span_index,
    });
  }
  const spans = groupProfilerSpans(raw);
  if (spans.length === 0) return spans;

  // Load picker labels for every span without running detail queries such as
  // per-device busy time, kernel statistics, or operator aggregates.
  const metadata = await engine.query(`
    INCLUDE PERFETTO MODULE org.pytorch.workload;
    WITH active_devices AS (
      SELECT DISTINCT span_id, ugpu
      FROM _org_pytorch_gpu_events
      WHERE is_device_work
    ), device_labels AS (
      SELECT d.span_id, CASE
        WHEN g.name IS NOT NULL AND instr(lower(g.name), lower(coalesce(g.vendor, ''))) > 0
          THEN trim(g.name)
        ELSE trim(coalesce(g.vendor, '') || ' ' || coalesce(g.name, ''))
      END AS label
      FROM active_devices d LEFT JOIN gpu g USING (ugpu)
    ), unidentified_spans AS (
      SELECT span_id FROM org_pytorch_spans
      WHERE span_id NOT IN (SELECT span_id FROM device_labels WHERE label != '')
    ), runtime_labels AS (
      SELECT s.span_id, a.string_value AS label
      FROM unidentified_spans u
      JOIN _org_pytorch_cpu_slices s USING (span_id)
      JOIN args a ON a.arg_set_id = s.arg_set_id AND a.key = 'gpu_api'
      WHERE a.string_value != 'GPU_API_UNDEFINED'
    ), hardware_labels AS (
      SELECT span_id, label FROM device_labels WHERE label != ''
      UNION
      SELECT span_id, label FROM runtime_labels
      UNION
      SELECT span_id, 'Accelerator' AS label
      FROM active_devices JOIN unidentified_spans USING (span_id)
      WHERE span_id NOT IN (SELECT span_id FROM runtime_labels)
    ), workload_types AS MATERIALIZED (
      -- Like the overview summary, prefer benchmark metrics when present;
      -- otherwise look for backward or optimizer work in this span.
      SELECT s.span_id, CASE WHEN w.span_id IS NOT NULL THEN
        w.samples_per_second IS NOT NULL
        AND coalesce(w.output_token_throughput, w.input_token_throughput,
          w.total_token_throughput, w.request_throughput,
          w.mean_ttft_ms, w.mean_ttit_ms) IS NULL
      ELSE EXISTS(
        SELECT 1 FROM _org_pytorch_cpu_slices c
        WHERE c.span_id = s.span_id AND c.category IN ('cpu_op', 'user_annotation')
          AND (lower(c.name) GLOB '*backward*'
            OR lower(c.name) GLOB '*autograd*'
            OR (' ' || lower(c.name) || ' ') GLOB '*[^a-z0-9_]bwd[^a-z0-9_]*'
            OR (c.category = 'user_annotation' AND (lower(c.name) LIKE '%optimizer.step%'
              OR lower(c.name) GLOB '*optimizer.zero_grad*'
              OR lower(c.name) GLOB '*##*optimizer*##*')))
      ) OR EXISTS(
        SELECT 1 FROM _org_pytorch_gpu_events g
        WHERE g.span_id = s.span_id AND g.is_kernel
          AND (lower(g.kernel_name) GLOB '*bw_*' OR lower(g.kernel_name) GLOB '*wgrad*'
            OR lower(g.kernel_name) GLOB '*dgrad*' OR lower(g.kernel_name) GLOB '*backward*')
      ) END AS is_training
      FROM org_pytorch_spans s LEFT JOIN org_pytorch_workload_metrics w USING (span_id)
    )
    SELECT w.span_id, w.is_training, h.label
    FROM workload_types w LEFT JOIN hardware_labels h USING (span_id)
    ORDER BY w.span_id, h.label;`);
  // These tables use the grouped span ID, including activity from its ranks.
  const bySpan = new Map<
    number,
    {workloadType: NonNullable<ProfilerSpan['workloadType']>; labels: string[]}
  >();
  const row = metadata.iter({span_id: NUM, is_training: NUM, label: STR_NULL});
  for (; row.valid(); row.next()) {
    const entry = bySpan.get(row.span_id) ?? {
      workloadType: row.is_training ? 'Training' : 'Inference',
      labels: [],
    };
    if (row.label !== null) entry.labels.push(row.label);
    bySpan.set(row.span_id, entry);
  }
  return spans.map((span) => ({
    ...span,
    acceleratorLabels: bySpan.get(span.id)?.labels,
    workloadType: bySpan.get(span.id)?.workloadType,
  }));
}

/** The steps of loadProfilerSpanData(), before any of them has run. */
export function pendingSpanLoadSteps(): SpanLoadStepTiming[] {
  return SPAN_LOAD_STEP_DEFS.map((def) => ({...def, status: 'pending'}));
}

export async function loadProfilerSpanData(
  engine: Engine,
  span: ProfilerSpan,
  onProgress?: (progress: SpanLoadProgress) => void,
): Promise<ProfilerSpanData> {
  const startedAtMs = performance.now();
  const steps = pendingSpanLoadSteps();

  const emitProgress = (idx: number) => {
    if (!onProgress) return;
    const completedSteps = steps.filter(
      (s) => s.status === 'done' || s.status === 'skipped',
    ).length;
    const cur = steps[idx] ?? steps[steps.length - 1];
    if (cur === undefined) return;
    onProgress({
      currentStepIndex: idx,
      completedSteps,
      totalSteps: steps.length,
      currentStepLabel: cur.label,
      currentStepDetail: cur.detail,
      startedAtMs,
      elapsedMs: Math.max(0, performance.now() - startedAtMs),
      steps: [...steps],
    });
  };

  const runStep = async <T>(
    id: string,
    fn: () => Promise<{value: T; rows?: number}>,
  ): Promise<T> => {
    const idx = steps.findIndex((s) => s.id === id);
    const stepStart = performance.now();
    const existing = idx >= 0 ? steps[idx] : undefined;
    if (existing !== undefined) {
      steps[idx] = {
        ...existing,
        status: 'running',
        startedAtMs: stepStart,
      };
      emitProgress(idx);
    }
    const {value, rows} = await fn();
    const durationMs = Math.max(0, performance.now() - stepStart);
    const after = idx >= 0 ? steps[idx] : undefined;
    if (after !== undefined) {
      steps[idx] = {
        ...after,
        status: 'done',
        durationMs,
        rows,
      };
      emitProgress(idx);
    }
    return value;
  };

  const skipStep = (id: string) => {
    const idx = steps.findIndex((s) => s.id === id);
    const existing = idx >= 0 ? steps[idx] : undefined;
    if (existing !== undefined) {
      steps[idx] = {
        ...existing,
        status: 'skipped',
        durationMs: 0,
      };
      emitProgress(idx);
    }
  };

  const markerResult = await runStep('step_markers', async () => {
    const value = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.steps;
       SELECT id, ts, name, step_number, lane_count
       FROM org_pytorch_step_markers
       WHERE span_id = ${span.id}
       ORDER BY ts, id;`,
    );
    return {value, rows: value.numRows()};
  });
  const statsResult = await runStep('span_stats', async () => {
    const value = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.spans;
       SELECT operator_calls, thread_count, input_calls, python_calls,
         device_work, kernel_count, kernel_time, device_end
       FROM org_pytorch_span_stats
       WHERE span_id = ${span.id};`,
    );
    return {value, rows: value.numRows()};
  });
  const [processResult, rankResult] = await runStep(
    'execution_context',
    async () => {
      const value = await Promise.all([
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.spans;
           SELECT upid, pid, name, machine_id, process_label, processes
           FROM org_pytorch_span_processes
           WHERE span_id = ${span.id}
           ORDER BY upid;`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.ranks;
           SELECT rank FROM org_pytorch_debug_ranks
           WHERE span_id = ${span.id}
           ORDER BY rank;`,
        ),
      ]);
      return {value, rows: value[0].numRows()};
    },
  );
  const workloadMetrics = await runStep('workload_metrics', async () => {
    const value = await loadWorkloadMetrics(engine, span);
    return {value, rows: value !== undefined ? 1 : 0};
  });
  const [deviceResult, apiResult] = await runStep(
    'accelerator_devices',
    async () => {
      const value = await Promise.all([
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.accelerators;
           SELECT id, device_index, name, vendor, device_work, stream_count,
             kernel_count, kernel_time, busy_time, transfer_count,
             transfer_time, transfer_bytes
           FROM org_pytorch_accelerator_devices
           WHERE span_id = ${span.id}
           ORDER BY device_index, id;`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.accelerators;
           SELECT api FROM org_pytorch_accelerator_apis
           WHERE span_id = ${span.id};`,
        ),
      ]);
      return {value, rows: value[0].numRows()};
    },
  );
  const acceleratorApis: string[] = [];
  const apiIt = apiResult.iter({api: STR});
  for (; apiIt.valid(); apiIt.next()) {
    acceleratorApis.push(
      apiIt.api.replace(/^GPU_API_/, '').replaceAll('_', ' '),
    );
  }
  const opResult = await runStep('cpu_operators', async () => {
    const value = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.operators;
       SELECT name, count, inclusive, self, min_duration, p50_duration,
         p90_duration, p95_duration, p99_duration, max_duration,
         invalid_self, sample_id, sample_ts, sample_duration
       FROM org_pytorch_operators
       WHERE span_id = ${span.id}
       ORDER BY self DESC, name;`,
    );
    return {value, rows: value.numRows()};
  });
  const [functionResult, functionOpResult] = await runStep(
    'annotated_functions',
    async () => {
      const value = await Promise.all([
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.operators;
           SELECT name, count, total, min_duration, p50_duration,
             p90_duration, p95_duration, p99_duration, max_duration,
             sample_id, sample_ts, sample_duration
           FROM org_pytorch_functions
           WHERE span_id = ${span.id}
           ORDER BY total DESC, name;`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.operators;
           SELECT function_name, name, count, inclusive, self, min_duration,
             p50_duration, p90_duration, p95_duration, p99_duration,
             max_duration, invalid_self, sample_id, sample_ts, sample_duration
           FROM org_pytorch_function_operators
           WHERE span_id = ${span.id}
           ORDER BY function_name, self DESC, name;`,
        ),
      ]);
      return {value, rows: value[0].numRows()};
    },
  );
  const [memoryResult, memoryTimelineResult] = await runStep(
    'tensor_memory',
    async () => {
      const value = await Promise.all([
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.memory;
           SELECT device_type, device_id, events, peak_allocated, peak_reserved
           FROM org_pytorch_memory_summary
           WHERE span_id = ${span.id};`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.memory;
           SELECT id, ts, device_type, device_id, delta_bytes,
             allocated_bytes, reserved_bytes, operator
           FROM org_pytorch_memory_timeline
           WHERE span_id = ${span.id}
           ORDER BY device_type, device_id, ts, id;`,
        ),
      ]);
      return {value, rows: value[1].numRows()};
    },
  );
  const tensorResult = await runStep('tensor_inputs', async () => {
    const value = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.tensors;
       SELECT id, name, key, value
       FROM org_pytorch_tensor_input_fields
       WHERE span_id = ${span.id}
       ORDER BY id, key;`,
    );
    return {value, rows: value.numRows()};
  });
  const markers: StepMarker[] = [];
  let laneCount = 0;
  const markerIt = markerResult.iter({
    id: NUM,
    ts: LONG,
    name: STR,
    step_number: NUM,
    lane_count: NUM,
  });
  for (; markerIt.valid(); markerIt.next()) {
    markers.push({
      id: markerIt.id,
      ts: Time.fromRaw(markerIt.ts),
      name: markerIt.name,
      stepNumber: markerIt.step_number,
    });
    laneCount = markerIt.lane_count;
  }
  const operators: OperatorSummary[] = [];
  const opIt = opResult.iter({
    name: STR,
    count: NUM,
    self: LONG,
    inclusive: LONG,
    min_duration: LONG_NULL,
    p50_duration: LONG_NULL,
    p90_duration: LONG_NULL,
    p95_duration: LONG_NULL,
    p99_duration: LONG_NULL,
    max_duration: LONG_NULL,
    invalid_self: NUM,
    sample_id: NUM,
    sample_ts: LONG,
    sample_duration: LONG,
  });
  for (; opIt.valid(); opIt.next()) {
    operators.push({
      spanId: span.id,
      name: opIt.name,
      count: opIt.count,
      self: opIt.self,
      inclusive: opIt.inclusive,
      minDuration: opIt.min_duration ?? undefined,
      p50Duration: opIt.p50_duration ?? undefined,
      p90Duration: opIt.p90_duration ?? undefined,
      p95Duration: opIt.p95_duration ?? undefined,
      p99Duration: opIt.p99_duration ?? undefined,
      maxDuration: opIt.max_duration ?? undefined,
      invalidSelf: opIt.invalid_self,
      sampleId: opIt.sample_id,
      sampleTs: Time.fromRaw(opIt.sample_ts),
      sampleDuration: opIt.sample_duration,
    });
  }
  const tensorFields: TensorInputField[] = [];
  const tensorIt = tensorResult.iter({
    id: NUM,
    name: STR,
    key: STR,
    value: STR,
  });
  for (; tensorIt.valid(); tensorIt.next()) {
    tensorFields.push({
      id: tensorIt.id,
      name: tensorIt.name,
      key: tensorIt.key,
      value: tensorIt.value,
    });
  }
  const tensorInputs = aggregateTensorInputs(tensorFields);
  const memory: TensorMemory[] = [];
  const memIt = memoryResult.iter({
    device_type: NUM,
    device_id: NUM,
    events: NUM,
    peak_allocated: LONG_NULL,
    peak_reserved: LONG_NULL,
  });
  for (; memIt.valid(); memIt.next()) {
    memory.push({
      deviceType: memIt.device_type,
      deviceId: memIt.device_id,
      events: memIt.events,
      peakAllocated: memIt.peak_allocated,
      peakReserved: memIt.peak_reserved,
    });
  }
  const memoryPoints: MemoryTimelinePoint[] = [];
  const memPtIt = memoryTimelineResult.iter({
    id: NUM,
    ts: LONG,
    device_type: NUM,
    device_id: NUM,
    delta_bytes: LONG,
    allocated_bytes: LONG,
    reserved_bytes: LONG,
    operator: STR_NULL,
  });
  for (; memPtIt.valid(); memPtIt.next()) {
    memoryPoints.push({
      id: memPtIt.id,
      ts: Time.fromRaw(memPtIt.ts),
      deviceType: memPtIt.device_type,
      deviceId: memPtIt.device_id,
      deltaBytes: memPtIt.delta_bytes,
      allocatedBytes: memPtIt.allocated_bytes,
      reservedBytes: memPtIt.reserved_bytes,
      operator: memPtIt.operator,
    });
  }
  const acceleratorDevices: AcceleratorDevice[] = [];
  const deviceIt = deviceResult.iter({
    id: NUM,
    device_index: NUM,
    name: STR_NULL,
    vendor: STR_NULL,
    device_work: NUM,
    stream_count: NUM,
    kernel_count: NUM,
    kernel_time: LONG,
    busy_time: LONG,
    transfer_count: NUM_NULL,
    transfer_time: LONG_NULL,
    transfer_bytes: NUM_NULL,
  });
  for (; deviceIt.valid(); deviceIt.next()) {
    const busy =
      deviceIt.busy_time > span.duration ? span.duration : deviceIt.busy_time;
    const empty = span.duration > busy ? span.duration - busy : 0n;
    const pyMem = memory.find(
      (m) => m.deviceType !== 0 && m.deviceId === deviceIt.device_index,
    );
    const pyPeak =
      pyMem?.peakReserved !== null &&
      pyMem?.peakReserved !== undefined &&
      pyMem.peakReserved > 0n
        ? Number(pyMem.peakReserved)
        : pyMem?.peakAllocated !== null &&
            pyMem?.peakAllocated !== undefined &&
            pyMem.peakAllocated > 0n
          ? Number(pyMem.peakAllocated)
          : null;
    acceleratorDevices.push({
      id: deviceIt.id,
      index: deviceIt.device_index,
      name: deviceIt.name,
      vendor: deviceIt.vendor,
      deviceWork: deviceIt.device_work,
      streamCount: deviceIt.stream_count,
      kernelCount: deviceIt.kernel_count,
      kernelTime: deviceIt.kernel_time,
      busyTime: busy,
      emptyTime: empty,
      utilizationPct: null,
      memoryUtilizationPct: null,
      memoryTransferCount: deviceIt.transfer_count ?? 0,
      memoryTransferTime: deviceIt.transfer_time ?? 0n,
      memoryTransferBytes: deviceIt.transfer_bytes ?? 0,
      peakMemoryBytes: pyPeak,
    });
  }
  const debugRanks: number[] = [];
  const rankIt = rankResult.iter({rank: NUM});
  for (; rankIt.valid(); rankIt.next()) debugRanks.push(rankIt.rank);
  const processRows: Array<{
    upid: number;
    pid: number;
    name: string | null;
    machine_id: number | null;
    process_label: string | null;
    processes: number;
  }> = [];
  const procIt = processResult.iter({
    upid: NUM,
    pid: NUM,
    name: STR_NULL,
    machine_id: NUM_NULL,
    process_label: STR_NULL,
    processes: NUM,
  });
  for (; procIt.valid(); procIt.next()) {
    processRows.push({
      upid: procIt.upid,
      pid: procIt.pid,
      name: procIt.name,
      machine_id: procIt.machine_id,
      process_label: procIt.process_label,
      processes: procIt.processes,
    });
  }
  const process = processRows[0];
  const labelRanks = processRows
    .map((p) => {
      const m = p.process_label?.match(/^rank #(\d+)$/);
      return m ? Number(m[1]) : undefined;
    })
    .filter((r): r is number => r !== undefined);
  const ranks =
    labelRanks.length > 0
      ? [...new Set(labelRanks)].sort((a, b) => a - b)
      : debugRanks;
  let worldSize: number | undefined;
  let backend: string | undefined;
  if (process !== undefined) {
    const metadata = await engine.query(
      `INCLUDE PERFETTO MODULE org.pytorch.spans;
       SELECT DISTINCT str_value
       FROM org_pytorch_distributed_info;`,
    );
    const docs: Array<{rank: number; world_size: number; backend?: string}> =
      [];
    const it = metadata.iter({str_value: STR});
    for (; it.valid(); it.next()) {
      try {
        const parsed = distributedSchema.safeParse(JSON.parse(it.str_value));
        if (parsed.success) docs.push(parsed.data);
      } catch {
        continue;
      }
    }
    const rankSet = new Set(ranks);
    const matching =
      ranks.length > 0
        ? docs.filter((doc) => rankSet.has(doc.rank))
        : process.processes === processRows.length
          ? docs
          : [];
    const first = matching.at(0);
    if (
      first &&
      matching.every(
        (doc) =>
          (ranks.length > 1 || doc.rank === first.rank) &&
          doc.world_size === first.world_size &&
          doc.backend === first.backend,
      )
    ) {
      if (ranks.length === 0) {
        for (const doc of matching) {
          if (!ranks.includes(doc.rank)) ranks.push(doc.rank);
        }
        ranks.sort((a, b) => a - b);
      }
      worldSize = first.world_size;
      backend = first.backend;
    }
  }
  const pids = processRows.map((p) => p.pid);
  const context: ExecutionContext = {
    pid: process?.pid ?? null,
    pids: pids.length > 0 ? pids : undefined,
    processName: process?.name ?? null,
    ranks,
    worldSize,
    backend,
  };
  const opsByFunction = new Map<string, OperatorSummary[]>();
  const fnOpIt = functionOpResult.iter({
    function_name: STR,
    name: STR,
    count: NUM,
    self: LONG,
    inclusive: LONG,
    min_duration: LONG_NULL,
    p50_duration: LONG_NULL,
    p90_duration: LONG_NULL,
    p95_duration: LONG_NULL,
    p99_duration: LONG_NULL,
    max_duration: LONG_NULL,
    invalid_self: NUM,
    sample_id: NUM,
    sample_ts: LONG,
    sample_duration: LONG,
  });
  for (; fnOpIt.valid(); fnOpIt.next()) {
    const list = opsByFunction.get(fnOpIt.function_name) ?? [];
    list.push({
      spanId: span.id,
      name: fnOpIt.name,
      count: fnOpIt.count,
      self: fnOpIt.self,
      inclusive: fnOpIt.inclusive,
      minDuration: fnOpIt.min_duration ?? undefined,
      p50Duration: fnOpIt.p50_duration ?? undefined,
      p90Duration: fnOpIt.p90_duration ?? undefined,
      p95Duration: fnOpIt.p95_duration ?? undefined,
      p99Duration: fnOpIt.p99_duration ?? undefined,
      maxDuration: fnOpIt.max_duration ?? undefined,
      invalidSelf: fnOpIt.invalid_self,
      sampleId: fnOpIt.sample_id,
      sampleTs: Time.fromRaw(fnOpIt.sample_ts),
      sampleDuration: fnOpIt.sample_duration,
    });
    opsByFunction.set(fnOpIt.function_name, list);
  }
  const functions: FunctionSummary[] = [];
  const fnIt = functionResult.iter({
    name: STR,
    count: NUM,
    total: LONG,
    min_duration: LONG_NULL,
    p50_duration: LONG_NULL,
    p90_duration: LONG_NULL,
    p95_duration: LONG_NULL,
    p99_duration: LONG_NULL,
    max_duration: LONG_NULL,
    sample_id: NUM,
    sample_ts: LONG,
    sample_duration: LONG,
  });
  for (; fnIt.valid(); fnIt.next()) {
    const fnOps = opsByFunction.get(fnIt.name) ?? [];
    functions.push({
      spanId: span.id,
      name: fnIt.name,
      count: fnIt.count,
      total: fnIt.total,
      minDuration: fnIt.min_duration ?? undefined,
      p50Duration: fnIt.p50_duration ?? undefined,
      p90Duration: fnIt.p90_duration ?? undefined,
      p95Duration: fnIt.p95_duration ?? undefined,
      p99Duration: fnIt.p99_duration ?? undefined,
      maxDuration: fnIt.max_duration ?? undefined,
      operatorCalls: fnOps.reduce((sum, op) => sum + op.count, 0),
      sampleId: fnIt.sample_id,
      sampleTs: Time.fromRaw(fnIt.sample_ts),
      sampleDuration: fnIt.sample_duration,
      operators: fnOps,
    });
  }
  const stats = statsResult.firstRow({
    operator_calls: NUM,
    thread_count: NUM,
    input_calls: NUM,
    python_calls: NUM,
    device_work: NUM,
    kernel_count: NUM,
    kernel_time: LONG,
    device_end: LONG,
  });
  const kernels: KernelSummary[] = [];
  const kernelsByFunction = new Map<string, KernelSummary[]>();
  const kernelsByOperator = new Map<string, KernelSummary[]>();
  if (stats.kernel_count > 0) {
    const [
      kernelResult,
      kernelLaunchArgsResult,
      kernelCounterResult,
    ] = await runStep('gpu_kernels', async () => {
      const value = await Promise.all([
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.kernels;
           SELECT ugpu, name, count, total, min_duration, p50_duration,
             p90_duration, p95_duration, p99_duration, max_duration,
             sample_id, sample_ts, sample_duration
           FROM org_pytorch_kernels
           WHERE span_id = ${span.id}
           ORDER BY total DESC, name;`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.kernels;
           SELECT ugpu, name, key, value
           FROM org_pytorch_kernel_launch_args
           WHERE span_id = ${span.id};`,
        ),
        engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.kernels;
           SELECT ugpu, name, counter_name, value
           FROM org_pytorch_kernel_counters
           WHERE span_id = ${span.id};`,
        ),
      ]);
      return {value, rows: value[0].numRows()};
    });
    const [fnKernelResult, opKernelResult] = await runStep(
      'kernel_attribution',
      async () => {
        const value = await Promise.all([
          engine.query(
            `INCLUDE PERFETTO MODULE org.pytorch.operators;
             SELECT function_name, name, count, total, min_duration,
               p50_duration, p90_duration, p95_duration, p99_duration,
               max_duration, sample_id, sample_ts, sample_duration
             FROM org_pytorch_function_kernels
             WHERE span_id = ${span.id}
             ORDER BY function_name, total DESC, name;`,
          ),
          engine.query(
            `INCLUDE PERFETTO MODULE org.pytorch.operators;
             SELECT operator_name, name, count, total, min_duration,
               p50_duration, p90_duration, p95_duration, p99_duration,
               max_duration, sample_id, sample_ts, sample_duration
             FROM org_pytorch_operator_kernels
             WHERE span_id = ${span.id}
             ORDER BY operator_name, total DESC, name;`,
          ),
        ]);
        return {value, rows: value[0].numRows() + value[1].numRows()};
      },
    );
    const {cgResult, cgEdges} = await runStep('cuda_graphs', async () => {
      const cgRes = await engine.query(
        `INCLUDE PERFETTO MODULE org.pytorch.kernels;
         SELECT id, ugpu, ts, dur, name, stream_id, graph_id, node_id,
           deps, launch_id
         FROM org_pytorch_cuda_graph_kernels
         WHERE span_id = ${span.id};`,
      );
      const edges: Array<{predId: number; succId: number}> = [];
      if (cgRes.numRows() > 0) {
        const cgEdgesResult = await engine.query(
          `INCLUDE PERFETTO MODULE org.pytorch.kernels;
           SELECT pred_id, succ_id FROM org_pytorch_cuda_graph_edges;`,
        );
        const cgeIt = cgEdgesResult.iter({pred_id: NUM, succ_id: NUM});
        for (; cgeIt.valid(); cgeIt.next()) {
          edges.push({predId: cgeIt.pred_id, succId: cgeIt.succ_id});
        }
      }
      return {
        value: {cgResult: cgRes, cgEdges: edges},
        rows: cgRes.numRows(),
      };
    });
    const counterMetricsByKernel = new Map<
      string,
      Record<string, number | string>
    >();
    const allowedLaunchKeys = new Set<string>(KERNEL_LAUNCH_METRIC_KEYS);
    const kaIt = kernelLaunchArgsResult.iter({
      ugpu: NUM,
      name: STR,
      key: STR,
      value: STR,
    });
    for (; kaIt.valid(); kaIt.next()) {
      if (!allowedLaunchKeys.has(kaIt.key) || kaIt.value === '') continue;
      const k = `${kaIt.ugpu}:${kaIt.name}`;
      let map = counterMetricsByKernel.get(k);
      if (!map) {
        map = {};
        counterMetricsByKernel.set(k, map);
      }
      const num = Number(kaIt.value);
      map[kaIt.key] = Number.isFinite(num) ? num : kaIt.value;
    }
    const kcIt = kernelCounterResult.iter({
      ugpu: NUM,
      name: STR,
      counter_name: STR,
      value: NUM,
    });
    for (; kcIt.valid(); kcIt.next()) {
      const key = `${kcIt.ugpu}:${kcIt.name}`;
      let map = counterMetricsByKernel.get(key);
      if (!map) {
        map = {};
        counterMetricsByKernel.set(key, map);
      }
      map[kcIt.counter_name] = kcIt.value;
    }
    const cgRows: RawCudaGraphKernelRow[] = [];
    const cgIt = cgResult.iter({
      id: NUM,
      ugpu: NUM,
      ts: LONG,
      dur: LONG,
      name: STR,
      stream_id: NUM,
      graph_id: STR,
      node_id: NUM_NULL,
      deps: STR_NULL,
      launch_id: NUM_NULL,
    });
    for (; cgIt.valid(); cgIt.next()) {
      cgRows.push({
        id: cgIt.id,
        ugpu: cgIt.ugpu,
        ts: Time.fromRaw(cgIt.ts),
        duration: cgIt.dur,
        name: cgIt.name,
        streamId: cgIt.stream_id,
        graphId: cgIt.graph_id,
        nodeId: cgIt.node_id,
        deps: cgIt.deps,
        launchId: cgIt.launch_id,
      });
    }
    const cudaGraphs = buildCudaGraphs(cgRows, cgEdges);
    const cudaGraphsByDevice = new Map<number, CudaGraphSummary[]>();
    for (const cg of cudaGraphs) {
      const list = cudaGraphsByDevice.get(cg.ugpu) ?? [];
      list.push(cg);
      cudaGraphsByDevice.set(cg.ugpu, list);
    }
    const it = kernelResult.iter({
      ugpu: NUM,
      name: STR,
      count: NUM,
      total: LONG,
      min_duration: LONG_NULL,
      p50_duration: LONG_NULL,
      p90_duration: LONG_NULL,
      p95_duration: LONG_NULL,
      p99_duration: LONG_NULL,
      max_duration: LONG_NULL,
      sample_id: NUM,
      sample_ts: LONG,
      sample_duration: LONG,
    });
    const kernelsByDevice = new Map<number, KernelSummary[]>();
    for (; it.valid(); it.next()) {
      const metrics: Record<string, number | string> = {
        ...(counterMetricsByKernel.get(`${it.ugpu}:${it.name}`) ?? {}),
      };
      const summary: KernelSummary = {
        spanId: span.id,
        name: it.name,
        count: it.count,
        total: it.total,
        minDuration: it.min_duration ?? undefined,
        p50Duration: it.p50_duration ?? undefined,
        p90Duration: it.p90_duration ?? undefined,
        p95Duration: it.p95_duration ?? undefined,
        p99Duration: it.p99_duration ?? undefined,
        maxDuration: it.max_duration ?? undefined,
        ugpu: it.ugpu,
        sampleId: it.sample_id,
        sampleTs: Time.fromRaw(it.sample_ts),
        sampleDuration: it.sample_duration,
        metrics,
      };
      kernels.push(summary);
      const devList = kernelsByDevice.get(it.ugpu) ?? [];
      devList.push(summary);
      kernelsByDevice.set(it.ugpu, devList);
    }
    for (let i = 0; i < acceleratorDevices.length; i++) {
      const dev = acceleratorDevices[i]!;
      acceleratorDevices[i] = {
        ...dev,
        kernels: kernelsByDevice.get(dev.id) ?? [],
        cudaGraphs: cudaGraphsByDevice.get(dev.id) ?? [],
      };
    }
    const fnKernelIt = fnKernelResult.iter({
      function_name: STR,
      name: STR,
      count: NUM,
      total: LONG,
      min_duration: LONG_NULL,
      p50_duration: LONG_NULL,
      p90_duration: LONG_NULL,
      p95_duration: LONG_NULL,
      p99_duration: LONG_NULL,
      max_duration: LONG_NULL,
      sample_id: NUM,
      sample_ts: LONG,
      sample_duration: LONG,
    });
    for (; fnKernelIt.valid(); fnKernelIt.next()) {
      const list = kernelsByFunction.get(fnKernelIt.function_name) ?? [];
      list.push({
        spanId: span.id,
        name: fnKernelIt.name,
        count: fnKernelIt.count,
        total: fnKernelIt.total,
        minDuration: fnKernelIt.min_duration ?? undefined,
        p50Duration: fnKernelIt.p50_duration ?? undefined,
        p90Duration: fnKernelIt.p90_duration ?? undefined,
        p95Duration: fnKernelIt.p95_duration ?? undefined,
        p99Duration: fnKernelIt.p99_duration ?? undefined,
        maxDuration: fnKernelIt.max_duration ?? undefined,
        sampleId: fnKernelIt.sample_id,
        sampleTs: Time.fromRaw(fnKernelIt.sample_ts),
        sampleDuration: fnKernelIt.sample_duration,
      });
      kernelsByFunction.set(fnKernelIt.function_name, list);
    }
    const opKernelIt = opKernelResult.iter({
      operator_name: STR,
      name: STR,
      count: NUM,
      total: LONG,
      min_duration: LONG_NULL,
      p50_duration: LONG_NULL,
      p90_duration: LONG_NULL,
      p95_duration: LONG_NULL,
      p99_duration: LONG_NULL,
      max_duration: LONG_NULL,
      sample_id: NUM,
      sample_ts: LONG,
      sample_duration: LONG,
    });
    for (; opKernelIt.valid(); opKernelIt.next()) {
      const list = kernelsByOperator.get(opKernelIt.operator_name) ?? [];
      list.push({
        spanId: span.id,
        name: opKernelIt.name,
        count: opKernelIt.count,
        total: opKernelIt.total,
        minDuration: opKernelIt.min_duration ?? undefined,
        p50Duration: opKernelIt.p50_duration ?? undefined,
        p90Duration: opKernelIt.p90_duration ?? undefined,
        p95Duration: opKernelIt.p95_duration ?? undefined,
        p99Duration: opKernelIt.p99_duration ?? undefined,
        maxDuration: opKernelIt.max_duration ?? undefined,
        sampleId: opKernelIt.sample_id,
        sampleTs: Time.fromRaw(opKernelIt.sample_ts),
        sampleDuration: opKernelIt.sample_duration,
      });
      kernelsByOperator.set(opKernelIt.operator_name, list);
    }
    for (let i = 0; i < operators.length; i++) {
      const op = operators[i]!;
      operators[i] = {
        ...op,
        kernels: kernelsByOperator.get(op.name) ?? [],
      };
    }
    for (let i = 0; i < functions.length; i++) {
      const fn = functions[i]!;
      const fnKernels = kernelsByFunction.get(fn.name) ?? [];
      functions[i] = {
        ...fn,
        kernelCount: fnKernels.reduce((sum, k) => sum + k.count, 0),
        kernels: fnKernels,
        operators: fn.operators.map((op) => ({
          ...op,
          kernels: kernelsByOperator.get(op.name) ?? [],
        })),
      };
    }
  } else {
    skipStep('gpu_kernels');
    skipStep('kernel_attribution');
    skipStep('cuda_graphs');
  }
  const maxDeviceBusy = acceleratorDevices.reduce(
    (max, dev) => ((dev.busyTime ?? 0n) > max ? (dev.busyTime ?? 0n) : max),
    0n,
  );
  const deviceBusyTime =
    stats.device_work > 0
      ? maxDeviceBusy > span.duration
        ? span.duration
        : maxDeviceBusy
      : 0n;
  const commandBufferEmptyTime =
    stats.device_work > 0 && span.duration > deviceBusyTime
      ? span.duration - deviceBusyTime
      : 0n;
  const resolvedDeviceEnd = Time.max(
    Time.fromRaw(stats.device_end),
    Time.add(span.ts, span.duration),
  );
  let deviceUtilizationPct: number | null = null;
  let memoryUtilizationPct: number | null = null;
  let totalHbmBytes = 0;
  let totalLlcBytes = 0;
  if (stats.device_work > 0) {
    const utilResult = await runStep('device_utilization', async () => {
      const value = await engine.query(
        `INCLUDE PERFETTO MODULE org.pytorch.accelerators;
         SELECT ugpu, utilization_pct, memory_utilization_pct,
           hbm_bytes, llc_bytes, llc_read_hit_rate_pct, peak_memory_bytes
         FROM org_pytorch_accelerator_utilization
         WHERE span_id = ${span.id}
         ORDER BY ugpu;`,
      );
      return {value, rows: value.numRows()};
    });
    const utilByUgpu = new Map<
      number,
      {
        computeUtil: number | null;
        memUtil: number | null;
        hbmBytes: number | null;
        llcBytes: number | null;
        llcHitRate: number | null;
        peakMemoryBytes: number | null;
      }
    >();
    const uIt = utilResult.iter({
      ugpu: NUM,
      utilization_pct: NUM_NULL,
      memory_utilization_pct: NUM_NULL,
      hbm_bytes: NUM_NULL,
      llc_bytes: NUM_NULL,
      llc_read_hit_rate_pct: NUM_NULL,
      peak_memory_bytes: NUM_NULL,
    });
    for (; uIt.valid(); uIt.next()) {
      utilByUgpu.set(uIt.ugpu, {
        computeUtil:
          uIt.utilization_pct !== null && Number.isFinite(uIt.utilization_pct)
            ? uIt.utilization_pct
            : null,
        memUtil:
          uIt.memory_utilization_pct !== null &&
          Number.isFinite(uIt.memory_utilization_pct)
            ? uIt.memory_utilization_pct
            : null,
        hbmBytes:
          uIt.hbm_bytes !== null && Number.isFinite(uIt.hbm_bytes)
            ? uIt.hbm_bytes
            : null,
        llcBytes:
          uIt.llc_bytes !== null && Number.isFinite(uIt.llc_bytes)
            ? uIt.llc_bytes
            : null,
        llcHitRate:
          uIt.llc_read_hit_rate_pct !== null &&
          Number.isFinite(uIt.llc_read_hit_rate_pct)
            ? uIt.llc_read_hit_rate_pct
            : null,
        peakMemoryBytes:
          uIt.peak_memory_bytes !== null &&
          Number.isFinite(uIt.peak_memory_bytes)
            ? uIt.peak_memory_bytes
            : null,
      });
    }
    if (utilByUgpu.size > 0) {
      let sumUtil = 0;
      let countUtil = 0;
      let sumMemUtil = 0;
      let countMemUtil = 0;
      for (let i = 0; i < acceleratorDevices.length; i++) {
        const dev = acceleratorDevices[i]!;
        const u = utilByUgpu.get(dev.id);
        if (u !== undefined) {
          acceleratorDevices[i] = {
            ...dev,
            utilizationPct: u.computeUtil ?? dev.utilizationPct ?? null,
            memoryUtilizationPct: u.memUtil ?? dev.memoryUtilizationPct ?? null,
            hbmBytes: u.hbmBytes,
            llcBytes: u.llcBytes,
            llcReadHitRatePct: u.llcHitRate,
            peakMemoryBytes: u.peakMemoryBytes ?? dev.peakMemoryBytes ?? null,
          };
          if (u.computeUtil !== null) {
            sumUtil += u.computeUtil;
            countUtil++;
          }
          if (u.memUtil !== null) {
            sumMemUtil += u.memUtil;
            countMemUtil++;
          }
          if (u.hbmBytes !== null) {
            totalHbmBytes += u.hbmBytes;
          }
          if (u.llcBytes !== null) {
            totalLlcBytes += u.llcBytes;
          }
        }
      }
      if (countUtil > 0) {
        deviceUtilizationPct = sumUtil / countUtil;
      }
      if (countMemUtil > 0) {
        memoryUtilizationPct = sumMemUtil / countMemUtil;
      }
    }
  } else {
    skipStep('device_utilization');
  }
  const memoryTransferCount = acceleratorDevices.reduce(
    (sum, d) => sum + (d.memoryTransferCount ?? 0),
    0,
  );
  const memoryTransferBytes = acceleratorDevices.reduce(
    (sum, d) => sum + (d.memoryTransferBytes ?? 0),
    0,
  );
  const memoryTransferTime = acceleratorDevices.reduce(
    (sum, d) => sum + (d.memoryTransferTime ?? 0n),
    0n,
  );
  const peakMemoryBytes = acceleratorDevices.reduce<number | null>(
    (max, d) =>
      d.peakMemoryBytes !== null && d.peakMemoryBytes !== undefined
        ? max === null
          ? d.peakMemoryBytes
          : Math.max(max, d.peakMemoryBytes)
        : max,
    null,
  );
  const members = spanMembers(span);
  let ranksSummary: RankSummary[] | undefined;
  if (members.length > 1) {
    const [rankCpuResult, rankStepsResult, rankActivityResult] = await runStep(
      'multi_rank',
      async () => {
        const value = await Promise.all([
          engine.query(
            `INCLUDE PERFETTO MODULE org.pytorch.ranks;
             SELECT upid, operator_calls, step_count, step_time,
               cpu_start, cpu_end
             FROM org_pytorch_rank_cpu_stats
             WHERE span_id = ${span.id}
             ORDER BY upid;`,
          ),
          engine.query(
            `INCLUDE PERFETTO MODULE org.pytorch.ranks;
             SELECT id, upid, name, ts, dur
             FROM org_pytorch_rank_step_spans
             WHERE span_id = ${span.id}
             ORDER BY upid, ts, id;`,
          ),
          stats.kernel_count > 0
            ? engine.query(
                `INCLUDE PERFETTO MODULE org.pytorch.ranks;
                 SELECT ugpu, bin, busy_permille
                 FROM org_pytorch_rank_activity_bins
                 WHERE span_id = ${span.id}
                 ORDER BY ugpu, bin;`,
              )
            : Promise.resolve(undefined),
        ]);
        return {value, rows: value[0].numRows()};
      },
    );
    const cpuByUpid = new Map<
      number,
      {
        operatorCalls: number;
        stepCount: number;
        stepTime: duration;
        cpuStart: time | null;
        cpuEnd: time | null;
      }
    >();
    const rcIt = rankCpuResult.iter({
      upid: NUM,
      operator_calls: NUM,
      step_count: NUM,
      step_time: LONG,
      cpu_start: LONG_NULL,
      cpu_end: LONG_NULL,
    });
    for (; rcIt.valid(); rcIt.next()) {
      cpuByUpid.set(rcIt.upid, {
        operatorCalls: rcIt.operator_calls,
        stepCount: rcIt.step_count,
        stepTime: rcIt.step_time,
        cpuStart: rcIt.cpu_start !== null ? Time.fromRaw(rcIt.cpu_start) : null,
        cpuEnd: rcIt.cpu_end !== null ? Time.fromRaw(rcIt.cpu_end) : null,
      });
    }
    const stepsByUpid = new Map<number, RankStepSpan[]>();
    const rsIt = rankStepsResult.iter({
      id: NUM,
      upid: NUM,
      name: STR,
      ts: LONG,
      dur: LONG,
    });
    for (; rsIt.valid(); rsIt.next()) {
      const list = stepsByUpid.get(rsIt.upid) ?? [];
      list.push({
        id: rsIt.id,
        name: rsIt.name,
        ts: Time.fromRaw(rsIt.ts),
        duration: rsIt.dur,
      });
      stepsByUpid.set(rsIt.upid, list);
    }
    const binsByUgpu = new Map<number, number[]>();
    if (rankActivityResult !== undefined) {
      const raIt = rankActivityResult.iter({
        ugpu: NUM,
        bin: NUM,
        busy_permille: NUM,
      });
      for (; raIt.valid(); raIt.next()) {
        let arr = binsByUgpu.get(raIt.ugpu);
        if (!arr) {
          arr = new Array<number>(48).fill(0);
          binsByUgpu.set(raIt.ugpu, arr);
        }
        if (raIt.bin >= 0 && raIt.bin < 48) {
          arr[raIt.bin] = raIt.busy_permille / 1000;
        }
      }
    }
    const procByUpid = new Map(processRows.map((p) => [p.upid, p]));
    const devByIndex = new Map(acceleratorDevices.map((d) => [d.index, d]));
    const devById = new Map(acceleratorDevices.map((d) => [d.id, d]));
    const collectiveRegex =
      /nccl|rccl|hccl|aiter::ar_|cross_device_reduce|allreduce|all_reduce|allgather|all_gather|reducescatter|reduce_scatter|broadcast|alltoall|all_to_all|moeA2A|ep_dispatch|ep_combine|sem_wait|sem_notify/i;

    ranksSummary = members
      .map((member, idx) => {
        const proc = procByUpid.get(member.upid);
        const labelMatch = proc?.process_label?.match(/^rank #(\d+)$/);
        const rank = labelMatch ? Number(labelMatch[1]) : idx;
        const dev =
          devByIndex.get(rank) ??
          devById.get(rank) ??
          acceleratorDevices[idx] ??
          undefined;
        const devKernels = dev?.kernels ?? [];
        let collectiveKernelTime = 0n;
        for (const k of devKernels) {
          if (collectiveRegex.test(k.name)) {
            collectiveKernelTime += k.total;
          }
        }
        const kernelTime = dev?.kernelTime ?? 0n;
        const computeKernelTime =
          kernelTime > collectiveKernelTime
            ? kernelTime - collectiveKernelTime
            : 0n;
        const cpu = cpuByUpid.get(member.upid);
        const activeStart = cpu?.cpuStart ?? member.ts;
        const activeEnd =
          cpu?.cpuEnd !== null && cpu?.cpuEnd !== undefined
            ? cpu.cpuEnd
            : Time.add(member.ts, member.duration);
        const activeDuration =
          activeEnd > activeStart ? activeEnd - activeStart : member.duration;
        const activityBins =
          (dev !== undefined ? binsByUgpu.get(dev.id) : undefined) ?? [];
        return {
          rank,
          rankRecorded: labelMatch !== null && labelMatch !== undefined,
          upid: member.upid,
          pid: proc?.pid ?? null,
          spanId: member.id,
          spanTs: member.ts,
          spanDuration: member.duration,
          ugpu: dev?.id ?? null,
          deviceIndex: dev?.index ?? null,
          deviceName: dev?.name ?? null,
          deviceVendor: dev?.vendor ?? null,
          operatorCalls: cpu?.operatorCalls ?? 0,
          stepCount: cpu?.stepCount ?? 0,
          stepTime: cpu?.stepTime ?? 0n,
          activeStart,
          activeEnd,
          activeDuration,
          kernelCount: dev?.kernelCount ?? 0,
          kernelTime,
          computeKernelTime,
          collectiveKernelTime,
          deviceBusyTime: dev?.busyTime ?? 0n,
          activityBins,
          steps: stepsByUpid.get(member.upid) ?? [],
        };
      })
      .sort((a, b) => a.rank - b.rank);
  } else {
    skipStep('multi_rank');
  }
  const totalLoadMs = Math.max(0, performance.now() - startedAtMs);
  return {
    span,
    timing: summarizeSteps(markers),
    laneCount,
    operatorCalls: stats.operator_calls,
    threadCount: stats.thread_count,
    inputCalls: stats.input_calls,
    pythonCalls: stats.python_calls,
    operators,
    memory,
    memoryPoints,
    tensorInputs,
    functions,
    context,
    ranksSummary,
    workloadMetrics,
    deviceWork: stats.device_work,
    acceleratorDevices,
    acceleratorApis,
    kernelCount: stats.kernel_count,
    kernelTime: stats.kernel_time,
    deviceBusyTime,
    commandBufferEmptyTime,
    deviceUtilizationPct,
    memoryUtilizationPct,
    memoryTransferCount,
    memoryTransferBytes,
    memoryTransferTime,
    hbmBytes: totalHbmBytes > 0 ? totalHbmBytes : null,
    llcBytes: totalLlcBytes > 0 ? totalLlcBytes : null,
    peakMemoryBytes,
    deviceEnd: resolvedDeviceEnd,
    kernels,
    loadTimings: steps,
    totalLoadMs,
  };
}

function finiteNumberOrNull(v: number | null | undefined): number | null {
  return v !== null && v !== undefined && Number.isFinite(v) ? v : null;
}

export async function loadWorkloadMetrics(
  engine: Engine,
  span: ProfilerSpan,
): Promise<WorkloadMetrics | undefined> {
  const res = await engine.query(
    `INCLUDE PERFETTO MODULE org.pytorch.workload;
     SELECT id, ts, dur, name, track_name, span_index, engine, label,
       latency_basis, timestamp_basis, metric_basis,
       output_token_throughput, input_token_throughput,
       total_token_throughput, last_generation_token_throughput,
       tp_size, batch_size, max_concurrency,
       request_throughput, samples_per_second, duration_s,
       successful_requests, input_tokens, output_tokens,
       mean_ttft_ms, median_ttft_ms, std_ttft_ms,
       p90_ttft_ms, p95_ttft_ms, p99_ttft_ms,
       mean_ttit_ms, median_ttit_ms, std_ttit_ms,
       p90_ttit_ms, p95_ttit_ms, p99_ttit_ms, max_ttit_ms,
       mean_e2e_latency_ms, median_e2e_latency_ms, std_e2e_latency_ms,
       p90_e2e_latency_ms, p95_e2e_latency_ms, p99_e2e_latency_ms
     FROM org_pytorch_workload_metrics
     WHERE span_id = ${span.id}
     LIMIT 1;`,
  );
  const it = res.iter({
    id: NUM,
    ts: LONG,
    dur: LONG,
    name: STR,
    track_name: STR_NULL,
    span_index: NUM,
    engine: STR_NULL,
    label: STR_NULL,
    latency_basis: STR_NULL,
    timestamp_basis: STR_NULL,
    metric_basis: STR_NULL,
    output_token_throughput: NUM_NULL,
    input_token_throughput: NUM_NULL,
    total_token_throughput: NUM_NULL,
    last_generation_token_throughput: NUM_NULL,
    tp_size: NUM_NULL,
    batch_size: NUM_NULL,
    max_concurrency: NUM_NULL,
    request_throughput: NUM_NULL,
    samples_per_second: NUM_NULL,
    duration_s: NUM_NULL,
    successful_requests: NUM_NULL,
    input_tokens: NUM_NULL,
    output_tokens: NUM_NULL,
    mean_ttft_ms: NUM_NULL,
    median_ttft_ms: NUM_NULL,
    std_ttft_ms: NUM_NULL,
    p90_ttft_ms: NUM_NULL,
    p95_ttft_ms: NUM_NULL,
    p99_ttft_ms: NUM_NULL,
    mean_ttit_ms: NUM_NULL,
    median_ttit_ms: NUM_NULL,
    std_ttit_ms: NUM_NULL,
    p90_ttit_ms: NUM_NULL,
    p95_ttit_ms: NUM_NULL,
    p99_ttit_ms: NUM_NULL,
    max_ttit_ms: NUM_NULL,
    mean_e2e_latency_ms: NUM_NULL,
    median_e2e_latency_ms: NUM_NULL,
    std_e2e_latency_ms: NUM_NULL,
    p90_e2e_latency_ms: NUM_NULL,
    p95_e2e_latency_ms: NUM_NULL,
    p99_e2e_latency_ms: NUM_NULL,
  });
  if (!it.valid()) {
    return undefined;
  }
  const inferredLabel =
    it.label ??
    (it.track_name && /^Test\s+\d+:\s+(.+)$/.test(it.track_name)
      ? it.track_name.replace(/^Test\s+\d+:\s+/, '')
      : it.track_name && it.track_name !== 'Spans'
        ? it.track_name
        : null);
  return {
    sliceId: it.id,
    ts: Time.fromRaw(it.ts),
    duration: it.dur,
    name: it.name,
    trackName: it.track_name,
    spanIndex: it.span_index,
    engine: it.engine,
    label: inferredLabel,
    latencyBasis: it.latency_basis,
    timestampBasis: it.timestamp_basis,
    metricBasis: it.metric_basis,
    outputTokenThroughput: finiteNumberOrNull(it.output_token_throughput),
    inputTokenThroughput: finiteNumberOrNull(it.input_token_throughput),
    totalTokenThroughput: finiteNumberOrNull(it.total_token_throughput),
    lastGenerationTokenThroughput: finiteNumberOrNull(
      it.last_generation_token_throughput,
    ),
    tpSize: finiteNumberOrNull(it.tp_size),
    batchSize: finiteNumberOrNull(it.batch_size),
    maxConcurrency: finiteNumberOrNull(it.max_concurrency),
    requestThroughput: finiteNumberOrNull(it.request_throughput),
    samplesPerSecond: finiteNumberOrNull(it.samples_per_second),
    durationS: finiteNumberOrNull(it.duration_s),
    successfulRequests: finiteNumberOrNull(it.successful_requests),
    inputTokens: finiteNumberOrNull(it.input_tokens),
    outputTokens: finiteNumberOrNull(it.output_tokens),
    meanTtftMs: finiteNumberOrNull(it.mean_ttft_ms),
    medianTtftMs: finiteNumberOrNull(it.median_ttft_ms),
    stdTtftMs: finiteNumberOrNull(it.std_ttft_ms),
    p90TtftMs: finiteNumberOrNull(it.p90_ttft_ms),
    p95TtftMs: finiteNumberOrNull(it.p95_ttft_ms),
    p99TtftMs: finiteNumberOrNull(it.p99_ttft_ms),
    meanTtitMs: finiteNumberOrNull(it.mean_ttit_ms),
    medianTtitMs: finiteNumberOrNull(it.median_ttit_ms),
    stdTtitMs: finiteNumberOrNull(it.std_ttit_ms),
    p90TtitMs: finiteNumberOrNull(it.p90_ttit_ms),
    p95TtitMs: finiteNumberOrNull(it.p95_ttit_ms),
    p99TtitMs: finiteNumberOrNull(it.p99_ttit_ms),
    maxTtitMs: finiteNumberOrNull(it.max_ttit_ms),
    meanE2eLatencyMs: finiteNumberOrNull(it.mean_e2e_latency_ms),
    medianE2eLatencyMs: finiteNumberOrNull(it.median_e2e_latency_ms),
    stdE2eLatencyMs: finiteNumberOrNull(it.std_e2e_latency_ms),
    p90E2eLatencyMs: finiteNumberOrNull(it.p90_e2e_latency_ms),
    p95E2eLatencyMs: finiteNumberOrNull(it.p95_e2e_latency_ms),
    p99E2eLatencyMs: finiteNumberOrNull(it.p99_e2e_latency_ms),
  };
}

// SPDX-License-Identifier: Apache-2.0
// A made-up profile for tests of the PyTorch views: two ranks that train with
// all kinds of recorded data, and the metrics of a benchmark.
import {Time} from '../../base/time';
import {
  buildCudaGraphs,
  summarizeSteps,
  type FunctionSummary,
  type KernelSummary,
  type OperatorSummary,
  type ProfilerSpan,
  type ProfilerSpanData,
  type RankSummary,
  type RawCudaGraphKernelRow,
  type WorkloadMetrics,
} from './overview_data';

const T0 = 10_000_000_000_000_000n;
const at = (offset: bigint) => Time.fromRaw(T0 + offset);

export const testSpan: ProfilerSpan = {
  id: 1, ts: at(0n), duration: 50_000_000n, name: 'PyTorch Profiler (0)', upid: 1, acceleratorLabels: ['NVIDIA H100'], workloadType: 'Training',
};
const kernel: KernelSummary = {
  spanId: 1, name: 'gemm', count: 2, total: 20_000_000n, p50Duration: 10_000_000n, p90Duration: 11_000_000n, p99Duration: 12_000_000n,
  ugpu: 0, sampleId: 20, sampleTs: at(1_000_000n), sampleDuration: 9_000_000n,
};
const operator: OperatorSummary = {
  spanId: 1, name: 'aten::mm', count: 2, self: 10_000_000n, inclusive: 12_000_000n, invalidSelf: 0, sampleId: 30, sampleTs: at(500_000n),
  sampleDuration: 6_000_000n, kernels: [kernel],
};
const forward: FunctionSummary = {
  spanId: 1, name: '## forward ##', count: 1, total: 30_000_000n, operatorCalls: 2, kernelCount: 2, sampleId: 40, sampleTs: at(0n),
  sampleDuration: 30_000_000n, operators: [operator], kernels: [kernel],
};
const rank = (index: number, stepTime: bigint): RankSummary => ({
  rank: index, rankRecorded: true, upid: index + 1, pid: 100 + index, spanId: 1, spanTs: testSpan.ts, spanDuration: testSpan.duration,
  ugpu: index, deviceIndex: index, deviceName: 'NVIDIA H100', deviceVendor: 'NVIDIA', operatorCalls: 1000, stepCount: 1, stepTime,
  activeStart: at(0n), activeEnd: at(40_000_000n), activeDuration: 40_000_000n, kernelCount: 500, kernelTime: 30_000_000n,
  computeKernelTime: 20_000_000n, collectiveKernelTime: 10_000_000n, deviceBusyTime: 30_000_000n, activityBins: [0.5, 1, 0.8],
  steps: [{id: 50 + index, name: 'ProfilerStep#2', ts: at(0n), duration: stepTime}],
});
export const workloadMetrics: WorkloadMetrics = {
  sliceId: 901, ts: testSpan.ts, duration: 3_200_000_000n, name: 'Profile', trackName: 'Spans', spanIndex: 0, engine: 'sglang',
  label: 'prefill_decode', latencyBasis: 'per-token decode intervals', outputTokenThroughput: 85.4, totalTokenThroughput: 340.2,
  inputTokenThroughput: 254.8, requestThroughput: 2.5, durationS: 3.2, successfulRequests: 8, batchSize: 16, maxConcurrency: 8,
  inputTokens: 1024, outputTokens: 256, meanTtftMs: 42.1, medianTtftMs: 40, p99TtftMs: 60, meanTtitMs: 11.75, medianTtitMs: 11.5,
  p99TtitMs: 15.25, meanE2eLatencyMs: 410, medianE2eLatencyMs: 405, p99E2eLatencyMs: 450,
};

const graphRows: RawCudaGraphKernelRow[] = [
  {id: 61, ugpu: 0, ts: at(1_000n), duration: 10_000n, name: 'k_entry', streamId: 7, graphId: '42', nodeId: 1, deps: null, launchId: 60},
  {id: 62, ugpu: 0, ts: at(13_000n), duration: 20_000n, name: 'k_branch', streamId: 8, graphId: '42', nodeId: 2, deps: '1', launchId: 60},
];

export const testData: ProfilerSpanData = {
  span: testSpan,
  timing: summarizeSteps([5, 6, 7].map((stepNumber, i) => (
    {id: 70 + i, stepNumber, name: `ProfilerStep#${stepNumber}`, ts: at(BigInt(i) * 10_000_000n)}))),
  laneCount: 1, operatorCalls: 2, threadCount: 2, inputCalls: 2, pythonCalls: 1,
  operators: [operator],
  memory: [{deviceType: 1, deviceId: 0, events: 1, peakAllocated: 8_388_608n, peakReserved: 16_777_216n}],
  memoryPoints: [{id: 80, ts: at(4_000_000n), deviceType: 1, deviceId: 0, deltaBytes: 4_194_304n, allocatedBytes: 8_388_608n,
    reservedBytes: 16_777_216n, operator: 'aten::mm'}],
  tensorInputs: [{operator: 'aten::mm', input: '0', dtype: 'float', dims: ['32', '64'], strides: ['64', '1'], count: 2}],
  functions: [forward],
  context: {pid: 100, pids: [100, 101], processName: 'train.py', ranks: [0, 1], worldSize: 2, backend: 'nccl'},
  ranksSummary: [rank(0, 40_000_000n), rank(1, 30_000_000n)],
  deviceWork: 2,
  acceleratorDevices: [{id: 0, index: 0, name: 'NVIDIA H100', vendor: 'NVIDIA', kernelCount: 2, kernelTime: 20_000_000n, busyTime: 20_000_000n,
    streamCount: 2, utilizationPct: 80, kernels: [kernel], cudaGraphs: buildCudaGraphs(graphRows, [])}],
  acceleratorApis: ['CUDA'], kernelCount: 2, kernelTime: 20_000_000n, deviceBusyTime: 20_000_000n, deviceEnd: at(50_000_000n),
  kernels: [kernel],
};

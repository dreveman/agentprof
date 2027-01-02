// SPDX-License-Identifier: Apache-2.0
// Deterministic synthetic PyTorch Kineto .pftrace fixture for SQL and UI tests.
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {
  buildTracePacket,
  buildTrackDescriptor,
  buildTrackEvent,
  CLOCK_BOOTTIME,
  concat,
  encodeBytesField,
  encodeStringField,
  encodeUint32Field,
  encodeUint64Field,
  framePacket,
  toU8,
  TRACK_EVENT_BEGIN,
  TRACK_EVENT_END,
  TRACK_EVENT_INSTANT,
} from '../packages/pi-tracing/extensions/pi-tracing/encoder.ts';

function buildGpuInfoPacket(tsNs: bigint): Uint8Array {
  // TracePacket.gpu_info (field 128) -> GpuInfo.gpus (field 1) -> Gpu
  // Gpu: name=1, vendor=2, model=3, architecture=4
  const gpu = concat(
    encodeStringField(1, 'NVIDIA H100'),
    encodeStringField(2, 'NVIDIA'),
    encodeStringField(3, 'H100'),
    encodeStringField(4, 'Hopper'),
  );
  const gpuInfo = encodeBytesField(1, gpu);
  return toU8(
    concat(encodeUint64Field(8, tsNs), encodeBytesField(128, gpuInfo)),
  );
}

function buildGpuInternedSpecsPacket(
  tsNs: bigint,
  seqId: number,
  pid: number,
  kernelName: string,
): Uint8Array {
  // TracePacket: timestamp=8, trusted_packet_sequence_id=10, interned_data=12,
  //   sequence_flags=13 (SEQ_INCREMENTAL_STATE_CLEARED = 1),
  //   gpu_render_stage_event=53 (context_spec for pid binding)
  // InternedData.graphics_contexts (field 23): iid=1, pid=2, api=3 (CUDA=4)
  // InternedData.gpu_specifications (field 24):
  //   iid=1, name=2, category=4 (COMPUTE=2)
  const graphicsCtx = concat(
    encodeUint64Field(1, 1),
    encodeUint32Field(2, pid),
    encodeUint32Field(3, 4),
  );
  const hwQueueSpec = concat(
    encodeUint64Field(1, 1),
    encodeStringField(2, 'Stream #7'),
  );
  const computeStageSpec = concat(
    encodeUint64Field(1, 2),
    encodeStringField(2, kernelName),
    encodeUint32Field(4, 2),
  );
  const internedData = concat(
    encodeBytesField(23, graphicsCtx),
    encodeBytesField(24, hwQueueSpec),
    encodeBytesField(24, computeStageSpec),
  );
  return toU8(
    concat(
      encodeUint64Field(8, tsNs),
      encodeUint32Field(10, seqId),
      encodeBytesField(12, internedData),
      encodeUint32Field(13, 1),
    ),
  );
}

function buildGpuKernelPacket(
  tsNs: bigint,
  durNs: bigint,
  seqId: number,
  name: string,
  submissionId: number,
): Uint8Array {
  // GpuRenderStageEvent: event_id=1, duration=2, context=5, extra_data=6,
  //   submission_id=10, gpu_id=11, hw_queue_iid=13, stage_iid=14
  const event = concat(
    encodeUint64Field(1, submissionId),
    encodeUint64Field(2, durNs),
    encodeUint64Field(5, 1),
    encodeBytesField(
      6,
      concat(encodeStringField(1, 'stream'), encodeStringField(2, '7')),
    ),
    encodeBytesField(
      6,
      concat(encodeStringField(1, 'kernel_name'), encodeStringField(2, name)),
    ),
    encodeUint32Field(10, submissionId),
    encodeUint32Field(11, 0),
    encodeUint64Field(13, 1),
    encodeUint64Field(14, 2),
  );
  return toU8(
    concat(
      encodeUint64Field(8, tsNs),
      encodeUint32Field(10, seqId),
      encodeUint32Field(13, 2), // SEQ_NEEDS_INCREMENTAL_STATE
      encodeBytesField(53, event),
    ),
  );
}

export function buildSyntheticPyTorchTrace(sglang = false, kernelOperations = false): Uint8Array {
  const seqId = 42;
  const pid = 2001;
  const tid = 2001;
  const procUuid = 1000n;
  const threadUuid = 1001n;
  const profilerParentUuid = 1002n;
  const spansTrackUuid = 1003n;

  const packets: Uint8Array[] = [];
  const push = (packet: Uint8Array) => packets.push(framePacket(packet));

  push(
    buildTracePacket({
      timestampNs: 1_000_000n,
      clockId: CLOCK_BOOTTIME,
      seqId,
      trackDescriptor: buildTrackDescriptor({
        uuid: procUuid,
        process: {pid, processName: 'python3', labels: []},
      }),
    }),
  );
  push(
    buildTracePacket({
      timestampNs: 1_000_000n,
      clockId: CLOCK_BOOTTIME,
      seqId,
      trackDescriptor: buildTrackDescriptor({
        uuid: threadUuid,
        parentUuid: procUuid,
        thread: {pid, tid, threadName: 'main'},
      }),
    }),
  );
  push(
    buildTracePacket({
      timestampNs: 1_000_000n,
      clockId: CLOCK_BOOTTIME,
      seqId,
      trackDescriptor: buildTrackDescriptor({
        uuid: profilerParentUuid,
        parentUuid: procUuid,
        name: 'PyTorch Profiler',
      }),
    }),
  );
  push(
    buildTracePacket({
      timestampNs: 1_000_000n,
      clockId: CLOCK_BOOTTIME,
      seqId,
      trackDescriptor: buildTrackDescriptor({
        uuid: spansTrackUuid,
        parentUuid: profilerParentUuid,
        name: 'Spans',
      }),
    }),
  );

  push(buildGpuInfoPacket(1_000_000n));
  push(buildGpuInternedSpecsPacket(1_000_000n, seqId, pid, 'gemm_bf16'));

  const emitSlice = (
    trackUuid: bigint,
    category: string,
    name: string,
    startNs: bigint,
    endNs: bigint,
    debugAnnotations?: Record<string, string | number | boolean>,
  ) => {
    push(
      buildTracePacket({
        timestampNs: startNs,
        clockId: CLOCK_BOOTTIME,
        seqId,
        trackEvent: buildTrackEvent({
          type: TRACK_EVENT_BEGIN,
          trackUuid,
          categories: [category],
          name,
          debugAnnotations,
        }),
      }),
    );
    push(
      buildTracePacket({
        timestampNs: endNs,
        clockId: CLOCK_BOOTTIME,
        seqId,
        trackEvent: buildTrackEvent({
          type: TRACK_EVENT_END,
          trackUuid,
          categories: [],
        }),
      }),
    );
  };

  // Profiler span: 10ms .. 50ms
  emitSlice(
    spansTrackUuid,
    'pytorch',
    'PyTorch Profiler',
    10_000_000n,
    50_000_000n,
  );

  if (sglang) {
    // A shared eager step with a nested op, an op carrying its own stage,
    // and an unannotated launch. The SQL test supplies metadata and flows.
    emitSlice(threadUuid, 'user_annotation', 'sglang.step', 11_000_000n, 28_000_000n,
      {forward_id: 1, mode: 'PREFILL'});
    emitSlice(threadUuid, 'user_annotation', 'sglang.stage', 12_000_000n, 17_000_000n,
      {stage: 'attention', layer_id: 7});
    emitSlice(threadUuid, 'user_annotation', 'sglang.op', 13_000_000n, 16_000_000n,
      {op: 'qkv'});
    emitSlice(threadUuid, 'user_annotation', 'sglang.op', 18_000_000n, 21_000_000n,
      {stage: 'lm_head', op: 'logits'});
    for (const [i, ts] of [14_000_000n, 19_000_000n, 24_000_000n].entries()) {
      emitSlice(threadUuid, 'cuda_runtime', 'cudaLaunchKernel', ts, ts + 100_000n);
      push(buildGpuKernelPacket(ts + 20_000_000n, 1_000_000n, seqId, 'gemm_bf16', i + 1));
    }
    if (kernelOperations) {
      const names = {1004: 'Kernel progress', 1005: 'Other progress', 1006: 'CU #0', 1007: 'CU #1'};
      for (const [uuid, name] of Object.entries(names)) {
        push(buildTracePacket({
          timestampNs: 1_000_000n, clockId: CLOCK_BOOTTIME, seqId,
          trackDescriptor: buildTrackDescriptor({uuid: BigInt(uuid), parentUuid: procUuid, name}),
        }));
      }
      const operation = (track: bigint, launch: number, position: number, start: bigint, end: bigint, stage: string,
        op: string, work: number, wait: number, most: number) => emitSlice(track, 'kernel', op, start, end, {launch,
        operation: position, stage, op, layer_id: 3, work_ns: work, wait_ns: wait, max_work_ns: most, workers: 4});
      // The first kernel. Its clock is 2 us behind, so the last operation ends after it.
      operation(1004n, 0, 0, 34_010_000n, 34_410_000n, 'attention', 'qkv', 300_000, 100_000, 400_000);
      operation(1004n, 0, 1, 34_420_000n, 35_002_000n, 'dense_ffn', 'up', 500_000, 0, 582_000);
      // No kernel covers this launch.
      operation(1004n, 1, 0, 36_000_000n, 36_500_000n, 'attention', 'qkv', 1, 1, 1);
      // Two launches claim the second kernel.
      operation(1004n, 2, 0, 39_100_000n, 39_500_000n, 'attention', 'qkv', 1, 1, 1);
      operation(1005n, 0, 0, 39_200_000n, 39_600_000n, 'attention', 'qkv', 1, 1, 1);
      // Two of the four workers. The slowest one of the first operation isn't recorded.
      const work = (track: bigint, launch: number, position: number, start: bigint, end: bigint) =>
        emitSlice(track, 'kernel', position === 0 ? 'qkv' : 'up', start, end, {launch, operation: position});
      work(1006n, 0, 0, 34_010_000n, 34_210_000n);
      work(1006n, 0, 1, 34_420_000n, 35_002_000n);
      work(1007n, 0, 0, 34_010_000n, 34_310_000n);
      work(1007n, 0, 1, 34_425_000n, 34_902_000n);
      work(1006n, 1, 0, 36_000_000n, 36_500_000n);
    }
    return toU8(concat(...packets));
  }

  // Step 1
  emitSlice(
    threadUuid,
    'user_annotation',
    'ProfilerStep#1',
    11_000_000n,
    29_000_000n,
  );
  emitSlice(
    threadUuid,
    'user_annotation',
    '## forward ##',
    12_000_000n,
    24_000_000n,
  );
  emitSlice(threadUuid, 'cpu_op', 'aten::mm', 13_000_000n, 20_000_000n);
  push(
    buildTracePacket({
      timestampNs: 14_000_000n,
      clockId: CLOCK_BOOTTIME,
      seqId,
      trackEvent: buildTrackEvent({
        type: TRACK_EVENT_INSTANT,
        trackUuid: threadUuid,
        categories: ['cpu_instant_event'],
        name: '[memory]',
        debugAnnotations: {
          'Device Type': 1,
          'Device Id': 0,
          'Bytes': 4_194_304,
          'Total Allocated': 8_388_608,
          'Total Reserved': 16_777_216,
        },
      }),
    }),
  );
  emitSlice(
    threadUuid,
    'cuda_runtime',
    'cudaLaunchKernel',
    14_500_000n,
    15_500_000n,
  );
  push(buildGpuKernelPacket(16_000_000n, 7_000_000n, seqId, 'gemm_bf16', 1));

  // Step 2
  emitSlice(
    threadUuid,
    'user_annotation',
    'ProfilerStep#2',
    30_000_000n,
    48_000_000n,
  );
  emitSlice(
    threadUuid,
    'user_annotation',
    '## forward ##',
    31_000_000n,
    43_000_000n,
  );
  emitSlice(threadUuid, 'cpu_op', 'aten::mm', 32_000_000n, 39_000_000n);
  push(buildGpuKernelPacket(34_000_000n, 6_000_000n, seqId, 'gemm_bf16', 2));

  return toU8(concat(...packets));
}

if (import.meta.main) {
  const outDir = resolve('artifacts/examples');
  await mkdir(outDir, {recursive: true});
  const outPath = resolve(outDir, 'pytorch-synthetic.pftrace');
  await writeFile(outPath, buildSyntheticPyTorchTrace());
  await writeFile(resolve(outDir, 'sglang-eager-synthetic.pftrace'), buildSyntheticPyTorchTrace(true));
  await writeFile(resolve(outDir, 'sglang-kernel-operations-synthetic.pftrace'), buildSyntheticPyTorchTrace(true, true));
  console.log(outPath);
}

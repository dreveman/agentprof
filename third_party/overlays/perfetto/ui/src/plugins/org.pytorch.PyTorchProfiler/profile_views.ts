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

// The cards of a PyTorch profile. They draw loaded data, so the UI's tabs and
// evidence reports can both use them.

import m from 'mithril';
import {disclosureHeader} from '../../core/embedder/agentprof_disclosure';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import {
  isId,
  isString,
  viewState,
  type SavedSet,
  type ViewState,
} from '../../core/embedder/agentprof_view_state';
import {Duration} from '../../base/time';
import {Button} from '../../widgets/button';
import {Card} from '../../widgets/card';
import {Icon} from '../../widgets/icon';
import {
  acceleratorPresentation,
  detectAcceleratorVendor,
  renderAcceleratorVendorIcon,
  type AcceleratorVendorInfo,
} from './accelerator_presentation';
import {CudaGraphSection} from './cuda_graphs';
import {FunctionList} from './functions';
import {KernelTable} from './kernels';
import {OperatorTable} from './operators';
import {MemoryTable} from './memory';
import {RankSummaryTable} from './ranks';
import {TensorInputTable} from './tensors';
import {StepsCard} from './steps';
import {RecordingWaterfall} from './waterfall';
import {
  buildWorkloadHighlightItems,
  classifyMetricDelta,
  formatWorkloadEngine,
  renderMetricDelta,
  type MetricDelta,
  type MetricDeltaTone,
  type MetricPolarity,
  WorkloadCard,
} from './workload';
import type {
  AcceleratorDevice,
  KernelSummary,
  ProfilerSpanData,
  RankSummary,
} from './overview_data';

export function uniqueAccelerators(data: ProfilerSpanData): ReadonlyArray<{
  readonly label: string;
  readonly apiLabel?: string;
  readonly count: number;
  readonly vendor: AcceleratorVendorInfo;
}> {
  const apiText =
    data.acceleratorApis.length > 0
      ? data.acceleratorApis.join(', ')
      : undefined;
  const groups = new Map<
    string,
    {
      label: string;
      apiLabel?: string;
      count: number;
      vendor: AcceleratorVendorInfo;
    }
  >();
  for (const dev of data.acceleratorDevices) {
    const rawLabel = (dev.name ?? dev.vendor ?? 'Unnamed accelerator')
      .trim()
      .replace(/\s+#\d+$/, '');
    const vendor = detectAcceleratorVendor(
      `${dev.vendor ?? ''} ${dev.name ?? ''}`,
      data.acceleratorApis,
    );
    const existing = groups.get(rawLabel);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(rawLabel, {
        label: rawLabel,
        apiLabel: apiText,
        count: 1,
        vendor,
      });
    }
  }
  if (groups.size === 0 && data.deviceWork > 0) {
    const vendor = detectAcceleratorVendor(undefined, data.acceleratorApis);
    groups.set('Accelerator', {
      label: apiText ? `${apiText} accelerator` : 'Accelerator',
      apiLabel: undefined,
      count: 1,
      vendor,
    });
  }
  return [...groups.values()];
}

export interface SpanScope {
  readonly data: ProfilerSpanData;
  readonly baseline?: ProfilerSpanData;
  /** Opens another tab of the page. Without it, links to tabs are hidden. */
  readonly openTab?: (tab: string) => void;
  /** True inside the Agent Profiler's Inference tab. */
  readonly embedded?: boolean;
}

export class SpanViews {
  private scope!: SpanScope;
  private readonly state: ViewState;
  private readonly expandedDevices: SavedSet<number>;
  private readonly expandedDeviceGraphs: SavedSet<number>;
  private readonly focused;
  private readonly baseline;

  /** `name` keeps apart the state of several places that show profiles. */
  constructor(
    private readonly host: ViewHost,
    name = 'pytorch.profile',
  ) {
    this.state = viewState(host, name);
    this.expandedDevices = this.state.ids('devices');
    this.expandedDeviceGraphs = this.state.ids('deviceGraphs');
    this.focused = {
      function: this.state.optional('focusedFunction', isString),
      operator: this.state.optional('focusedOperator', isString),
      kernel: this.state.optional('focusedKernel', isString),
      device: this.state.optional('focusedDevice', isId),
    };
    this.baseline = {
      kernel: this.state.optional('baselineKernel', isString),
      device: this.state.optional('baselineDevice', isId),
      rank: this.state.optional('baselineRank', isId),
    };
  }

  /** Selects what the cards draw from now on. Open rows are kept. */
  show(scope: SpanScope): this {
    this.scope = scope;
    return this;
  }

  /** Selects a profile. Closes all rows and forgets baselines if it's another
   * one than before, which can be before the UI state was saved. */
  select(spanId: number): void {
    const selected = this.state.optional('id', isId);
    if (selected.get() === spanId) return;
    this.state.clear();
    selected.set(spanId);
  }

  private get baselineKernel(): KernelSummary | undefined {
    const name = this.baseline.kernel.get();
    if (name === undefined) return undefined;
    const {acceleratorDevices, kernels} = this.scope.data;
    const own = acceleratorDevices.find(
      (device) => device.id === this.baseline.device.get(),
    );
    return [...(own?.kernels ?? []), ...kernels].find(
      (kernel) => kernel.name === name,
    );
  }

  private get baselineRank(): RankSummary | undefined {
    const rank = this.baseline.rank.get();
    return this.scope.data.ranksSummary?.find((other) => other.rank === rank);
  }

  private openTab(tab: string): void {
    if (this.scope.openTab) this.scope.openTab(tab);
    else this.host.openPage('/pytorch/' + tab);
  }

  private exploreButton(tab: string): m.Children {
    return (
      this.scope.openTab !== undefined &&
      m(Button, {
        label: `Explore ${tab}`,
        icon: 'arrow_forward',
        onclick: () => this.openTab(tab),
      })
    );
  }

  /** The kernels of one device, or of all in one table. */
  private kernelState(deviceId?: number): ViewState {
    return this.state.part('kernels').part(deviceId ?? 'all');
  }

  private readonly inspectFunction = (name: string) => {
    this.state.part('functions').names('open').add(name);
    this.focused.function.set(name);
    this.openTab('functions');
  };

  private readonly inspectOperator = (name: string) => {
    this.state.part('operators').names('open').add(name);
    this.focused.operator.set(name);
    this.openTab('operators');
  };

  private readonly inspectKernel = (name: string, deviceId?: number) => {
    const {data} = this.scope;
    const targetDevice =
      deviceId !== undefined
        ? data.acceleratorDevices.find((dev) => dev.id === deviceId)
        : data.acceleratorDevices.find((dev) =>
            dev.kernels?.some((k) => k.name === name),
          );
    const targetId = targetDevice?.id ?? 0;
    this.expandedDevices.add(targetId);
    this.kernelState(targetId).names('open').add(name);
    this.focused.kernel.set(name);
    this.focused.device.set(targetId);
    this.openTab('accelerator');
  };

  /** Workload type, key metrics and the recording waterfall. */
  summaryCard(): m.Children {
    const {data, baseline, embedded} = this.scope;
    const workloadOnly = isWorkloadOnlySpan(data);
    const heading = m(
      'h2',
      embedded
        ? 'What inference work was captured in this profile?'
        : 'What work was captured in this profile?',
    );
    return (
      m(
        Card,
        {className: 'pf-pytorch-workload pf-pytorch-overview__summary'},
        data.workloadMetrics
          ? m(
              'header.pf-pytorch-overview__card-heading',
              heading,
              this.exploreButton('workload'),
            )
          : heading,
        m(
          'p.pf-pytorch-workload__message',
          workloadOnly
            ? 'Detected workload type and benchmark throughput and latency metrics for the selected profile.'
            : 'Detected workload type, key performance and topology metrics, and step cadence for the selected profile.',
        ),
        renderWorkloadHighlights(data, baseline),
        data.functions.length > 0 &&
          m(RecordingWaterfall, {
            host: this.host,
            state: this.state.part('timeline'),
            span: data.span,
            functions: data.functions,
            deviceBusyTime: data.deviceBusyTime ?? data.kernelTime,
            onFocusFunction: this.inspectFunction,
            onOpenFunctions: () => this.openTab('functions'),
          }),
        m(
          'p.pf-pytorch-workload__scope',
          workloadOnly
            ? 'Recorded benchmark summary metrics for this workload window. No PyTorch Profiler trace was captured for this profile.'
            : 'Recorded operator calls in this process and profiling window. A profile is a collection window, not an entire workload run.',
        ),
        workloadOnly
          ? m(
              'dl.pf-pytorch-context',
              metric('Profile type', 'Workload (no PyTorch Profiler trace)'),
              metric(
                'Engine',
                formatWorkloadEngine(data.workloadMetrics?.engine) ??
                  'Not recorded',
              ),
              ...(data.workloadMetrics?.batchSize !== null &&
              data.workloadMetrics?.batchSize !== undefined &&
              Number.isFinite(data.workloadMetrics.batchSize) &&
              data.workloadMetrics.batchSize >= 1
                ? [
                    metric(
                      'Batch size',
                      Math.round(
                        data.workloadMetrics.batchSize,
                      ).toLocaleString(),
                    ),
                  ]
                : []),
              ...(data.workloadMetrics?.maxConcurrency !== null &&
              data.workloadMetrics?.maxConcurrency !== undefined &&
              Number.isFinite(data.workloadMetrics.maxConcurrency) &&
              data.workloadMetrics.maxConcurrency >= 1
                ? [
                    metric(
                      'Concurrency',
                      Math.round(
                        data.workloadMetrics.maxConcurrency,
                      ).toLocaleString(),
                    ),
                  ]
                : []),
              ...(data.workloadMetrics?.label
                ? [metric('Configuration', data.workloadMetrics.label)]
                : []),
            )
          : m(
              'dl.pf-pytorch-context',
              metric(
                'Process',
                data.context.pids && data.context.pids.length > 1
                  ? `${data.context.pids.length} processes (PID ${data.context.pids.join(', ')})`
                  : data.context.pid === null
                    ? (data.context.processName ?? 'Not recorded')
                    : data.context.processName
                      ? `${data.context.processName} (PID ${data.context.pid})`
                      : 'PID ' + data.context.pid,
              ),
              ...(data.deviceWork === 0
                ? [metric('Acceleration', accelerationLabel(data))]
                : []),
              metric(
                'Collection coverage',
                [
                  data.inputCalls ? 'Input metadata' : 'No input metadata',
                  data.pythonCalls
                    ? 'Python call context'
                    : 'No Python context',
                  data.memory.length
                    ? 'Tensor memory events'
                    : 'No memory events',
                ].join(' · '),
              ),
            ),
      )
    );
  }

  /** Shown in a summary when the profile has several ranks. */
  ranksSummaryCard(): m.Children {
    const {data} = this.scope;
    return (
      (data.ranksSummary?.length ?? 0) > 1 &&
        m(
          Card,
          {className: 'pf-pytorch-workload pf-pytorch-ranks-card'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'Is any of the ranks a straggler?'),
            this.exploreButton('ranks'),
          ),
          m(
            'p.pf-pytorch-workload__message',
            'Compare step execution, compute vs. collective kernel time, and activity across loaded ranks to identify stragglers. Expand a rank to inspect its step timeline.',
          ),
          m(RankSummaryTable, {
            host: this.host,
            state: this.state.part('summaryRanks'),
            ranks: data.ranksSummary!,
            spanDuration: data.span.duration,
            apis: data.acceleratorApis,
            baselineRank: this.baselineRank,
            onSetBaseline: (r) => {
              this.baseline.rank.set(r?.rank);
            },
          }),
        )
    );
  }

  /** One line per accelerator. */
  acceleratorsSummaryCard(): m.Children {
    const {data, baseline} = this.scope;
    return (
      data.deviceWork > 0 &&
        renderSummaryAcceleratorsCard(
          data,
          this.scope.openTab && (() => this.openTab('accelerator')),
          baseline,
        )
    );
  }

  /** The functions with the most time. */
  topFunctionsCard(): m.Children {
    const {data} = this.scope;
    return (
      data.functions.length > 0 &&
        m(
          Card,
          {className: 'pf-pytorch-workload'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'In what functions did we spend most time?'),
            this.exploreButton('functions'),
          ),
          functionExplanation(),
          m(FunctionList, {
            host: this.host,
            state: this.state.part('topFunctions'),
            functions: data.functions,
            spanDuration: data.span.duration,
            limit: 5,
            onInspect: this.inspectFunction,
          }),
        )
    );
  }

  /** The operators with the most time. */
  topOperatorsCard(): m.Children {
    const {data} = this.scope;
    const workloadOnly = isWorkloadOnlySpan(data);
    return (
      !workloadOnly &&
        m(
          Card,
          {className: 'pf-pytorch-workload'},
          m(
            'header.pf-pytorch-overview__card-heading',
            m('h2', 'What operators were used the most?'),
            this.exploreButton('operators'),
          ),
          operatorExplanation(),
          m(OperatorTable, {
            host: this.host,
            state: this.state.part('topOperators'),
            operators: data.operators,
            totalSelf: totalSelf(data),
            limit: 5,
            onInspect: this.inspectOperator,
          }),
        )
    );
  }

  /** Step markers and their durations. */
  steps(): m.Children {
    return m(StepsCard, {host: this.host, data: this.scope.data});
  }

  /** Benchmark throughput and latency. */
  workload(): m.Children {
    const {data, baseline} = this.scope;
    return m(WorkloadCard, {host: this.host, data, baseline});
  }

  /** All ranks, with their step timelines. */
  ranks(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload pf-pytorch-ranks-card'},
      m('h2', 'Recorded ranks'),
      m(
        'p.pf-pytorch-workload__message',
        'Compare step execution, compute vs. collective kernel time, and activity across loaded ranks to identify stragglers. Expand a rank to inspect its step timeline.',
      ),
      m(RankSummaryTable, {
        host: this.host,
        state: this.state.part('ranks'),
        ranks: data.ranksSummary ?? [],
        spanDuration: data.span.duration,
        apis: data.acceleratorApis,
        baselineRank: this.baselineRank,
        onSetBaseline: (r) => {
          this.baseline.rank.set(r?.rank);
        },
      }),
    );
  }

  /** All annotated regions. */
  functions(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m('h2', 'Recorded functions'),
      functionExplanation(),
      m(FunctionList, {
        host: this.host,
        functions: data.functions,
        spanDuration: data.span.duration,
        defaultLimit: 10,
        maxOperators: 10,
        state: this.state.part('functions'),
        focusedFunction: this.focused.function.get(),
        onFocusFunction: this.inspectFunction,
        onInspectOperator: this.inspectOperator,
        onInspectKernel: this.inspectKernel,
      }),
    );
  }

  /** All operators. */
  operators(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m('h2', 'Recorded operators'),
      operatorExplanation(),
      m(OperatorTable, {
        host: this.host,
        operators: data.operators,
        totalSelf: totalSelf(data),
        defaultLimit: 10,
        state: this.state.part('operators'),
        focusedOperator: this.focused.operator.get(),
        onFocusOperator: this.inspectOperator,
        onFocusKernel: this.inspectKernel,
      }),
    );
  }

  /** Operator inputs by shape. */
  tensors(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m('h2', 'Recorded tensor inputs'),
      m(
        'p.pf-pytorch-workload__message',
        'Observed operator inputs grouped by shape, dtype, and strides. These are not a global model configuration or a complete tensor lifetime graph. Input device placement was not recorded by this schema.',
      ),
      m(TensorInputTable, {
        state: this.state.part('tensors'),
        inputs: data.tensorInputs,
        defaultLimit: 10,
        onFocusOperator: this.inspectOperator,
      }),
    );
  }

  /** Allocator peaks and changes. */
  memory(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m('h2', 'Tensor memory'),
      m(
        'p.pf-pytorch-workload__message',
        'Observed allocation peaks and timeline within the selected profile. Tensor allocator events are not process RSS or total device usage. Reserved memory is allocator-specific.',
      ),
      m(MemoryTable, {
        host: this.host,
        state: this.state.part('memory'),
        data,
        onFocusOperator: this.inspectOperator,
      }),
    );
  }

  /** The kernels of all devices in one table. */
  kernels(): m.Children {
    const {data} = this.scope;
    return m(
      Card,
      {className: 'pf-pytorch-workload'},
      m('h2', 'Recorded kernels'),
      m(
        'p.pf-pytorch-workload__message',
        'Kernels by total time on the device. Concurrent kernels each count in full.',
      ),
      m(KernelTable, {
        host: this.host,
        kernels: data.kernels,
        totalKernelTime: data.kernelTime,
        defaultLimit: 10,
        state: this.kernelState(),
        onFocusKernel: (name) => {
          this.kernelState().names('open').add(name);
        },
      }),
    );
  }

  /** One card per device, with its graphs and kernels. */
  accelerators(): m.Children {
    const {data, baseline} = this.scope;
    const devices: ReadonlyArray<AcceleratorDevice> =
      data.acceleratorDevices.length > 0
        ? data.acceleratorDevices
        : [
            {
              id: 0,
              index: 0,
              name: null,
              vendor: null,
              deviceWork: data.deviceWork,
              kernelCount: data.kernelCount,
              kernelTime: data.kernelTime,
              busyTime: data.deviceBusyTime ?? data.kernelTime,
              emptyTime:
                data.commandBufferEmptyTime ??
                (data.span.duration > data.kernelTime
                  ? data.span.duration - data.kernelTime
                  : 0n),
              streamCount: 1,
              utilizationPct: data.deviceUtilizationPct ?? null,
              memoryUtilizationPct: data.memoryUtilizationPct ?? null,
              memoryTransferCount: data.memoryTransferCount ?? 0,
              memoryTransferBytes: data.memoryTransferBytes ?? 0,
              memoryTransferTime: data.memoryTransferTime ?? 0n,
              hbmBytes: data.hbmBytes ?? null,
              llcBytes: data.llcBytes ?? null,
              peakMemoryBytes: data.peakMemoryBytes ?? null,
              kernels: data.kernels,
            },
          ];
    return devices.map((device) => {
      const devKernels =
        device.kernels ??
        (devices.length === 1
          ? data.kernels
          : data.kernels.filter((k) => (k.ugpu ?? 0) === device.id));
      const devKernelCount = device.kernelCount ?? data.kernelCount;
      const devKernelTime = device.kernelTime ?? data.kernelTime;
      const devBusy =
        device.busyTime ??
        data.deviceBusyTime ??
        (devKernelTime > data.span.duration
          ? data.span.duration
          : devKernelTime);
      const devEmpty =
        device.emptyTime ??
        data.commandBufferEmptyTime ??
        (data.span.duration > devBusy ? data.span.duration - devBusy : 0n);
      const spanDur = Number(data.span.duration);
      const busyPct = spanDur > 0 ? (Number(devBusy) / spanDur) * 100 : 0;
      const emptyPct = spanDur > 0 ? (Number(devEmpty) / spanDur) * 100 : 0;
      const {label: deviceLabel, vendor} = acceleratorPresentation(
        device,
        data.acceleratorApis,
        devices.length > 1,
      );
      const hasDevUtil =
        device.utilizationPct !== null && device.utilizationPct !== undefined;
      const hasMemUtil =
        device.memoryUtilizationPct !== null &&
        device.memoryUtilizationPct !== undefined;
      const devHbmBytes = device.hbmBytes ?? 0;
      const devLlcBytes = device.llcBytes ?? 0;
      const devTransferCount = device.memoryTransferCount ?? 0;
      const devTransferBytes = device.memoryTransferBytes ?? 0;
      const devTransferTime = device.memoryTransferTime ?? 0n;
      const devTrafficBytes =
        devHbmBytes > 0 ? devHbmBytes : devTransferBytes;
      const devBwDurationNs =
        devHbmBytes > 0
          ? Number(devKernelTime > 0n ? devKernelTime : devBusy)
          : Number(devTransferTime);
      const devBandwidthGBps =
        devTrafficBytes > 0 && devBwDurationNs > 0
          ? devTrafficBytes / 1e9 / (devBwDurationNs / 1e9)
          : undefined;
      const trafficSubtitle =
        devHbmBytes > 0
          ? devLlcBytes > 0
            ? `${formatMemoryBytes(devLlcBytes)} LLC${devTransferBytes > 0 ? ` · ${formatMemoryBytes(devTransferBytes)} DMA` : ''}`
            : 'HBM counter traffic'
          : devTransferBytes > 0
            ? 'DMA, memcpy & memset traffic'
            : 'No memory traffic recorded';
      const bandwidthSubtitle =
        devHbmBytes > 0
          ? 'Sustained HBM throughput'
          : devBandwidthGBps !== undefined
            ? 'Effective transfer rate'
            : 'No bandwidth data';
      const transferSubtitle =
        devTransferTime > 0n
          ? `${Duration.humanise(devTransferTime)} transfer time`
          : 'No transfer slices';
      const memUtilSubtitle = hasMemUtil
        ? device.llcReadHitRatePct !== null &&
          device.llcReadHitRatePct !== undefined
          ? `LLC read hit ${device.llcReadHitRatePct.toFixed(1)}%`
          : 'Measured from device counters'
        : 'No counter tracks';
      const isExpanded = this.expandedDevices.has(device.id);
      const toggleDevice = () => {
        this.expandedDevices.toggle(device.id);
      };
      const devGraphs = device.cudaGraphs ?? [];
      const devGraphReplays = devGraphs.reduce(
        (sum, g) => sum + g.replayCount,
        0,
      );
      const devVendor = detectAcceleratorVendor(
        `${device.vendor ?? ''} ${device.name ?? ''}`.trim() || undefined,
        data.acceleratorApis,
      );
      const graphApiLabel = devVendor.key === 'amd' ? 'HIP' : 'CUDA';
      const graphWord = devGraphs.length === 1 ? 'graph' : 'graphs';
      const replayWord = devGraphReplays === 1 ? 'replay' : 'replays';
      const isGraphsExpanded = this.expandedDeviceGraphs.has(device.id);
      const toggleDeviceGraphs = () => {
        this.expandedDeviceGraphs.toggle(device.id);
      };
      const baseDevice = baseline
        ? (baseline.acceleratorDevices.find(
            (d) => d.index === device.index,
          ) ??
          baseline.acceleratorDevices.find((d) => d.id === device.id) ??
          baseline.acceleratorDevices[0])
        : undefined;
      const baseSpanDur = baseline ? Number(baseline.span.duration) : 0;
      const baseDevKernelTime =
        baseDevice?.kernelTime ?? baseline?.kernelTime;
      const baseDevBusy =
        baseDevice !== undefined || baseline !== undefined
          ? (baseDevice?.busyTime ??
            baseline?.deviceBusyTime ??
            baseDevKernelTime)
          : undefined;
      const baseBusyPct =
        baseDevBusy !== undefined && baseSpanDur > 0
          ? (Number(baseDevBusy) / baseSpanDur) * 100
          : undefined;
      const baseDevKernelCount =
        baseDevice?.kernelCount ?? baseline?.kernelCount;
      const baseDevUtil =
        baseDevice?.utilizationPct ?? baseline?.deviceUtilizationPct ?? null;
      const baseDevMemUtil =
        baseDevice?.memoryUtilizationPct ??
        baseline?.memoryUtilizationPct ??
        null;
      const baseDevHbmBytes = baseDevice?.hbmBytes ?? baseline?.hbmBytes ?? 0;
      const baseDevTransferCount =
        baseDevice?.memoryTransferCount ?? baseline?.memoryTransferCount;
      const baseDevTransferBytes =
        baseDevice?.memoryTransferBytes ?? baseline?.memoryTransferBytes ?? 0;
      const baseDevTransferTime =
        baseDevice?.memoryTransferTime ?? baseline?.memoryTransferTime ?? 0n;
      const baseDevTrafficBytes =
        baseDevHbmBytes > 0 ? baseDevHbmBytes : baseDevTransferBytes;
      const baseDevBwDurationNs =
        baseDevHbmBytes > 0
          ? Number(
              (baseDevKernelTime ?? 0n) > 0n
                ? baseDevKernelTime!
                : (baseDevBusy ?? 0n),
            )
          : Number(baseDevTransferTime);
      const baseDevBandwidthGBps =
        baseDevTrafficBytes > 0 && baseDevBwDurationNs > 0
          ? baseDevTrafficBytes / 1e9 / (baseDevBwDurationNs / 1e9)
          : undefined;
      const kernelTypeWord =
        devKernels.length === 1 ? 'kernel type' : 'kernel types';
      return m(
        Card,
        {
          key: device.id,
          className: 'pf-pytorch-workload pf-pytorch-accelerator-device',
        },
        m(
          'h2.pf-pytorch-accelerator-heading',
          renderAcceleratorVendorIcon(vendor),
          m('span', deviceLabel),
        ),
        m(
          'dl.pf-pytorch-workload__metrics',
          metricBox(
            'Device busy',
            Duration.humanise(devBusy),
            `${busyPct.toFixed(1)}% of profile`,
            busyPct,
            formatDurationDelta(devBusy, baseDevBusy),
            baseBusyPct,
          ),
          metricBox(
            'Queue occupancy',
            `${busyPct.toFixed(1)}%`,
            `${Duration.humanise(devEmpty)} (${emptyPct.toFixed(1)}%) empty`,
            busyPct,
            formatPctDelta(busyPct, baseBusyPct, 'higher_is_better'),
            baseBusyPct,
          ),
          metricBox(
            'Kernel launches',
            devKernelCount.toLocaleString(),
            `${devKernels.length.toLocaleString()} ${kernelTypeWord}`,
            undefined,
            formatCountDelta(devKernelCount, baseDevKernelCount),
          ),
          metricBox(
            'Compute utilization',
            hasDevUtil ? `${device.utilizationPct!.toFixed(1)}%` : 'N/A',
            hasDevUtil
              ? 'Measured from device counters'
              : 'No counter tracks',
            device.utilizationPct ?? undefined,
            formatPctDelta(
              device.utilizationPct,
              baseDevUtil,
              'higher_is_better',
            ),
            baseDevUtil ?? undefined,
          ),
          metricBox(
            'Memory traffic',
            devTrafficBytes > 0 ? formatMemoryBytes(devTrafficBytes) : 'N/A',
            trafficSubtitle,
            undefined,
            baseline
              ? formatBytesDelta(devTrafficBytes, baseDevTrafficBytes)
              : undefined,
          ),
          metricBox(
            'Memory bandwidth',
            devBandwidthGBps !== undefined
              ? formatBandwidthGBps(devBandwidthGBps)
              : 'N/A',
            bandwidthSubtitle,
            undefined,
            formatBandwidthDelta(
              devBandwidthGBps,
              baseDevBandwidthGBps,
              'higher_is_better',
            ),
          ),
          metricBox(
            'Memory transfers',
            devTransferCount.toLocaleString(),
            transferSubtitle,
            undefined,
            formatCountDelta(devTransferCount, baseDevTransferCount),
          ),
          metricBox(
            'Memory utilization',
            hasMemUtil
              ? `${device.memoryUtilizationPct!.toFixed(1)}%`
              : 'N/A',
            memUtilSubtitle,
            device.memoryUtilizationPct ?? undefined,
            formatPctDelta(
              device.memoryUtilizationPct,
              baseDevMemUtil,
              'higher_is_better',
            ),
            baseDevMemUtil ?? undefined,
          ),
        ),
        m(
          'dl.pf-pytorch-context',
          metric(
            'Cumulative kernel time',
            `${Duration.humanise(devKernelTime)} across ${devKernels.length.toLocaleString()} ${kernelTypeWord}`,
          ),
          metric(
            'Active streams / queues',
            (device.streamCount ?? 1).toLocaleString(),
          ),
          ...(device.peakMemoryBytes !== null &&
          device.peakMemoryBytes !== undefined &&
          device.peakMemoryBytes > 0
            ? [
                metric(
                  'Peak device memory',
                  formatMemoryBytes(device.peakMemoryBytes),
                ),
              ]
            : []),
        ),
        ...(devGraphs.length > 0
          ? [
              m(
                '.ap-disclosure-section',
                {
                  className: isGraphsExpanded
                    ? 'ap-disclosure-section--open'
                    : undefined,
                },
                disclosureHeader(
                  '.pf-pytorch-device-kernels-header.pf-pytorch-device-row',
                  `${graphApiLabel} graphs`,
                  `${devGraphs.length.toLocaleString()} ${graphWord} · ${devGraphReplays.toLocaleString()} ${replayWord}`,
                  isGraphsExpanded,
                  toggleDeviceGraphs,
                ),
                isGraphsExpanded &&
                  m(
                    '.ap-disclosure-body',
                    m(CudaGraphSection, {
                      host: this.host,
                      state: this.state.part('graphs').part(device.id),
                      graphs: devGraphs,
                      deviceKernelTime: devKernelTime,
                      defaultLimit: 10,
                      graphKindLabel: graphApiLabel,
                    }),
                  ),
              ),
            ]
          : []),
        devKernels.length > 0
          ? m(
              '.ap-disclosure-section',
              {
                className: isExpanded
                  ? 'ap-disclosure-section--open'
                  : undefined,
              },
              disclosureHeader(
                '.pf-pytorch-device-kernels-header.pf-pytorch-device-row',
                'Device kernels',
                `${devKernels.length.toLocaleString()} ${kernelTypeWord} · ${devKernelCount.toLocaleString()} launches`,
                isExpanded,
                toggleDevice,
              ),
              isExpanded &&
                m(
                  '.ap-disclosure-body',
                  m(KernelTable, {
                    host: this.host,
                    kernels: devKernels,
                    totalKernelTime: devKernelTime,
                    defaultLimit: 10,
                    state: this.kernelState(device.id),
                    focusedKernel:
                      this.focused.device.get() === device.id
                        ? this.focused.kernel.get()
                        : undefined,
                    baselineKernel: this.baselineKernel,
                    onSetBaseline: (k) => {
                      this.baseline.kernel.set(k?.name);
                      this.baseline.device.set(k && device.id);
                    },
                    onFocusKernel: (name) => this.inspectKernel(name, device.id),
                  }),
                ),
            )
          : m('p', 'No compute kernel identities recorded.'),
      );
    });
  }
}

function totalSelf(data: ProfilerSpanData): bigint {
  return data.operators.reduce((sum, op) => sum + op.self, 0n);
}

export function isWorkloadOnlySpan(data: ProfilerSpanData): boolean {
  return (
    data.workloadMetrics !== undefined &&
    data.operatorCalls === 0 &&
    data.deviceWork === 0 &&
    data.timing.markers.length === 0 &&
    data.functions.length === 0 &&
    data.operators.length === 0 &&
    data.memory.length === 0 &&
    data.tensorInputs.length === 0
  );
}

function functionExplanation(): m.Children {
  return m(
    'p.pf-pytorch-workload__message',
    'Annotated regions from torch.profiler.record_function, ranked by total elapsed time with the operators executed inside each function.',
  );
}

function operatorExplanation(): m.Children {
  return m(
    'p.pf-pytorch-workload__message',
    'Host-side operator calls, ranked by self elapsed time. Inclusive elapsed includes nested work; self elapsed excludes child calls. These are not on-core CPU time or accelerator execution time.',
  );
}

function accelerationLabel(data: ProfilerSpanData): string {
  if (data.deviceWork === 0) {
    return data.acceleratorApis.length
      ? 'Accelerator runtime recorded, but no device execution captured (' +
          data.acceleratorApis.join(', ') +
          ')'
      : 'No accelerator activity recorded';
  }
  const devices = data.acceleratorDevices.map(
    (device) => device.name ?? device.vendor ?? 'Unnamed accelerator',
  );
  return (
    [...data.acceleratorApis, ...devices].join(' · ') ||
    'Device activity recorded; identity not recorded'
  );
}

export interface WorkloadHighlights {
  readonly kind: 'Training' | 'Inference';
  readonly kindIcon: string;
  readonly kindSubtitle: string;
  readonly worldSizeValue: string;
  readonly worldSizeSubtitle: string;
  readonly ranksLoadedValue: string;
  readonly ranksLoadedSubtitle: string;
  readonly ranksLoadedPct?: number;
  readonly stepsLabel?: string;
  readonly stepsIcon?: string;
  readonly stepsValue: string;
  readonly stepsSubtitle: string;
}

export function summarizeWorkload(data: ProfilerSpanData): WorkloadHighlights {
  const wm = data.workloadMetrics;
  const fnNames = data.functions.map((f) => f.name);
  const opNames = data.operators.map((op) => op.name);
  const kernelNames = data.kernels.map((k) => k.name);
  const allNames = [...fnNames, ...opNames];

  const hasForward = allNames.some((n) => /\bforward\b/i.test(n));
  const hasPrefill = allNames.some((n) => /\bprefill\b/i.test(n));
  const hasDecode = allNames.some((n) => /\bdecode\b/i.test(n));
  const hasBackward =
    allNames.some((n) => /backward|autograd|\bbwd\b/i.test(n)) ||
    kernelNames.some((n) => /bw_|wgrad|dgrad|backward/i.test(n));
  const hasOptimizer = fnNames.some((n) =>
    /optimizer\.step|optimizer\.zero_grad|##\s*optimizer\s*##/i.test(n),
  );

  const hasInferenceWorkloadMetrics =
    wm !== undefined &&
    (wm.outputTokenThroughput !== null && wm.outputTokenThroughput !== undefined
      ? true
      : wm.inputTokenThroughput !== null &&
          wm.inputTokenThroughput !== undefined
        ? true
        : wm.totalTokenThroughput !== null &&
            wm.totalTokenThroughput !== undefined
          ? true
          : wm.requestThroughput !== null && wm.requestThroughput !== undefined
            ? true
            : wm.meanTtftMs !== null && wm.meanTtftMs !== undefined
              ? true
              : wm.meanTtitMs !== null && wm.meanTtitMs !== undefined);
  const hasTrainingWorkloadMetrics =
    wm !== undefined &&
    !hasInferenceWorkloadMetrics &&
    wm.samplesPerSecond !== null &&
    wm.samplesPerSecond !== undefined;

  const isTraining = wm
    ? hasTrainingWorkloadMetrics
    : hasBackward || hasOptimizer;
  const kind: 'Training' | 'Inference' = isTraining ? 'Training' : 'Inference';
  const kindIcon = isTraining ? 'model_training' : 'bolt';

  let parallelism: string | undefined;
  if (allNames.some((n) => /DistributedDataParallel|\bddp\b/i.test(n))) {
    parallelism = 'DDP';
  } else if (
    allNames.some((n) => /FullyShardedDataParallel|\bfsdp\b/i.test(n))
  ) {
    parallelism = 'FSDP';
  } else if (
    (data.context.worldSize ?? 0) > 1 ||
    data.context.ranks.length > 1
  ) {
    parallelism = 'Distributed';
  }

  let optimizer: string | undefined;
  for (const name of fnNames) {
    const match = name.match(/Optimizer\.(?:step|zero_grad)#([A-Za-z0-9_]+)\./);
    if (match) {
      optimizer = match[1];
      break;
    }
  }

  let stages: string;
  if (wm) {
    if (isTraining) {
      stages = 'Training benchmark';
    } else {
      const wmHasPrefill =
        (wm.inputTokens ?? 0) > 0 ||
        (wm.inputTokenThroughput ?? 0) > 0 ||
        (wm.meanTtftMs !== null && wm.meanTtftMs !== undefined);
      const wmHasDecode =
        (wm.outputTokens ?? 0) > 1 ||
        (wm.outputTokenThroughput ?? 0) > 0 ||
        (wm.meanTtitMs !== null && wm.meanTtitMs !== undefined);
      if (wmHasPrefill && wmHasDecode) {
        stages = 'Prefill & autoregressive decode';
      } else if (wmHasPrefill) {
        stages = 'Prompt prefill';
      } else if (wmHasDecode) {
        stages = 'Autoregressive decode';
      } else {
        stages = 'Inference benchmark';
      }
    }
  } else if (isTraining) {
    if (hasForward && hasBackward && hasOptimizer) {
      stages = 'Forward, backward & optimizer';
    } else if (hasBackward && hasOptimizer) {
      stages = 'Backward & optimizer';
    } else if (hasForward && hasBackward) {
      stages = 'Forward & backward';
    } else if (hasBackward) {
      stages = 'Backward pass';
    } else {
      stages = 'Optimizer step';
    }
  } else if (hasPrefill && hasDecode) {
    stages = 'Prefill & autoregressive decode';
  } else if (hasPrefill) {
    stages = 'Prompt prefill';
  } else if (hasDecode) {
    stages = 'Autoregressive decode';
  } else {
    stages = hasForward
      ? 'Forward pass only'
      : 'Operator execution (no backward pass)';
  }

  const engineLabel = formatWorkloadEngine(data.workloadMetrics?.engine);
  const batchLabel =
    wm?.batchSize !== null &&
    wm?.batchSize !== undefined &&
    Number.isFinite(wm.batchSize) &&
    wm.batchSize >= 1
      ? `bs=${Math.round(wm.batchSize)}`
      : undefined;
  const concurrencyLabel =
    wm?.maxConcurrency !== null &&
    wm?.maxConcurrency !== undefined &&
    Number.isFinite(wm.maxConcurrency) &&
    wm.maxConcurrency >= 1
      ? `C=${Math.round(wm.maxConcurrency)}`
      : undefined;
  const kindSubtitle = [
    engineLabel,
    parallelism,
    batchLabel,
    concurrencyLabel,
    optimizer,
    stages,
  ]
    .filter(Boolean)
    .join(' · ');

  const isHipSpan =
    data.acceleratorApis.some((a) => /hip|rocm/i.test(a)) ||
    (data.acceleratorDevices.length > 0 &&
      data.acceleratorDevices.every(
        (d) =>
          detectAcceleratorVendor(
            `${d.vendor ?? ''} ${d.name ?? ''}`.trim() || undefined,
          ).key === 'amd',
      ));
  let executionMode = 'Eager';
  if (
    allNames.some((n) =>
      /cudagraph|cuda_graph|cudaGraphLaunch|hipgraph|hip_graph|hipGraphLaunch/i.test(
        n,
      ),
    ) ||
    data.acceleratorDevices.some((d) => (d.cudaGraphs?.length ?? 0) > 0)
  ) {
    executionMode = isHipSpan ? 'HIP Graph' : 'CUDA Graph';
  } else if (
    allNames.some((n) =>
      /inductor|torch\.compile|Torch-Compiled|CompiledFunction|AOTAutograd/i.test(
        n,
      ),
    )
  ) {
    executionMode = 'torch.compile';
  } else if (allNames.some((n) => /TorchScript|jit::/i.test(n))) {
    executionMode = 'TorchScript';
  }

  const loadedRankCount =
    data.context.ranks.length > 0
      ? data.context.ranks.length
      : (data.span.members?.length ?? data.context.pids?.length ?? 1);
  const totalWorldSize =
    data.context.worldSize !== undefined
      ? Math.max(data.context.worldSize, loadedRankCount)
      : data.context.ranks.length > 0
        ? Math.max(
            data.context.ranks.length,
            Math.max(...data.context.ranks) + 1,
          )
        : undefined;

  const worldSizeValue =
    totalWorldSize !== undefined
      ? `${totalWorldSize.toLocaleString()} ${totalWorldSize === 1 ? 'rank' : 'ranks'}`
      : `${loadedRankCount.toLocaleString()} ${loadedRankCount === 1 ? 'process' : 'processes'}`;
  const worldSizeSubtitle = data.context.backend
    ? `${data.context.backend.toUpperCase()} backend · ${executionMode}`
    : totalWorldSize !== undefined
      ? `Distributed · ${executionMode}`
      : `Non-distributed · ${executionMode}`;

  let ranksLoadedValue: string;
  let ranksLoadedSubtitle: string;
  let ranksLoadedPct: number | undefined;
  if (totalWorldSize !== undefined) {
    ranksLoadedValue = `${loadedRankCount.toLocaleString()} of ${totalWorldSize.toLocaleString()}`;
    ranksLoadedPct = (loadedRankCount / totalWorldSize) * 100;
    const rankList =
      data.context.ranks.length === 1
        ? `Rank ${data.context.ranks[0]}`
        : data.context.ranks.length > 1
          ? `Ranks ${data.context.ranks.join(', ')}`
          : `${loadedRankCount.toLocaleString()} loaded`;
    ranksLoadedSubtitle = `${rankList} (${ranksLoadedPct.toFixed(0)}% of world)`;
  } else {
    ranksLoadedValue = loadedRankCount.toLocaleString();
    ranksLoadedSubtitle = 'No rank metadata recorded';
  }

  const stepCount = data.timing.markers.length;
  let stepsLabel = 'Profiled steps';
  let stepsIcon = 'format_list_numbered';
  let stepsValue: string;
  let stepsSubtitle: string;
  if (stepCount > 0) {
    stepsValue = `${stepCount.toLocaleString()} ${stepCount === 1 ? 'step' : 'steps'}`;
    const firstStep = data.timing.markers[0]!.stepNumber;
    const lastStep = data.timing.markers[stepCount - 1]!.stepNumber;
    const rangeLabel =
      stepCount === 1 ? `Step ${firstStep}` : `Steps ${firstStep}–${lastStep}`;
    stepsSubtitle =
      data.timing.mean !== undefined
        ? data.timing.intervals.length > 1 &&
          data.timing.p50 !== undefined &&
          data.timing.p99 !== undefined
          ? `${rangeLabel} · ${Duration.humanise(data.timing.mean)} mean · P50 ${Duration.humanise(data.timing.p50)} · P99 ${Duration.humanise(data.timing.p99)}`
          : `${rangeLabel} · ${Duration.humanise(data.timing.mean)} mean`
        : `${rangeLabel} · No full step interval`;
  } else if (data.functions.length > 0) {
    stepsLabel = 'Annotated regions';
    stepsIcon = 'segment';
    const totalFnCalls = data.functions.reduce((sum, f) => sum + f.count, 0);
    stepsValue = `${totalFnCalls.toLocaleString()} ${totalFnCalls === 1 ? 'call' : 'calls'}`;
    stepsSubtitle = `${data.functions.length.toLocaleString()} ${data.functions.length === 1 ? 'function' : 'functions'}`;
  } else if (data.operators.length > 0) {
    stepsLabel = 'Top operator';
    stepsIcon = 'functions';
    const topOp = data.operators[0]!;
    stepsValue = topOp.name;
    stepsSubtitle = `${topOp.count.toLocaleString()} ${topOp.count === 1 ? 'call' : 'calls'} · ${Duration.humanise(topOp.self)} self`;
  } else {
    stepsLabel = 'Top operator';
    stepsIcon = 'functions';
    stepsValue = 'None';
    stepsSubtitle = 'No operator calls recorded';
  }

  return {
    kind,
    kindIcon,
    kindSubtitle,
    worldSizeValue,
    worldSizeSubtitle,
    ranksLoadedValue,
    ranksLoadedSubtitle,
    ranksLoadedPct,
    stepsLabel,
    stepsIcon,
    stepsValue,
    stepsSubtitle,
  };
}

function renderWorkloadHighlights(
  data: ProfilerSpanData,
  baseline?: ProfilerSpanData,
): m.Children {
  const h = summarizeWorkload(data);
  const benchmarkOnly = isWorkloadOnlySpan(data);
  const workloadItems = buildWorkloadHighlightItems(
    data,
    baseline,
    benchmarkOnly ? 7 : 4,
  );
  const stepMeanDelta =
    data.timing.mean !== undefined && baseline?.timing.mean !== undefined
      ? formatDurationDelta(
          data.timing.mean,
          baseline.timing.mean,
          'lower_is_better',
        )
      : undefined;
  return m(
    'dl.pf-pytorch-workload__highlights',
    highlightBox('Workload', h.kind, h.kindIcon, h.kindSubtitle),
    ...workloadItems.map((item) =>
      highlightBox(
        item.label,
        item.value,
        item.icon,
        item.subtitle,
        undefined,
        item.delta,
        item.deltaTone,
      ),
    ),
    !benchmarkOnly && [
      highlightBox(
        'World size',
        h.worldSizeValue,
        'public',
        h.worldSizeSubtitle,
      ),
      highlightBox(
        'Ranks loaded',
        h.ranksLoadedValue,
        'hub',
        h.ranksLoadedSubtitle,
        h.ranksLoadedPct,
      ),
      highlightBox(
        h.stepsLabel ?? 'Profiled steps',
        h.stepsValue,
        h.stepsIcon ?? 'format_list_numbered',
        stepMeanDelta
          ? [h.stepsSubtitle, renderMetricDelta(stepMeanDelta, undefined, true)]
          : h.stepsSubtitle,
      ),
    ],
  );
}

function highlightBox(
  label: string,
  value: string,
  icon: string,
  subtitle: m.Children,
  pct?: number,
  delta?: MetricDelta | string,
  deltaTone?: MetricDeltaTone,
): m.Children {
  const clamped =
    pct !== undefined && Number.isFinite(pct)
      ? Math.max(0, Math.min(100, pct))
      : undefined;
  return m(
    'div.pf-pytorch-highlight-box',
    m('dt', m(Icon, {icon}), m('span', label)),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', value),
        renderMetricDelta(delta, deltaTone),
      ),
      m(
        '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
        clamped !== undefined && typeof subtitle === 'string'
          ? {
              'role': 'img',
              'aria-label': subtitle,
            }
          : {},
        m('span.pf-pytorch-metric-box__sub', subtitle),
        clamped !== undefined &&
          m(
            '.pf-pytorch-cellbar__track',
            m('.pf-pytorch-cellbar__fill', {
              style: {width: `${clamped.toFixed(1)}%`},
            }),
          ),
      ),
    ),
  );
}

function formatMemoryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 100e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatBandwidthGBps(gbps: number): string {
  if (!Number.isFinite(gbps) || gbps <= 0) return 'N/A';
  if (gbps >= 100) {
    return `${gbps.toLocaleString(undefined, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} GB/s`;
  }
  if (gbps >= 1) return `${gbps.toFixed(1)} GB/s`;
  return `${(gbps * 1000).toFixed(1)} MB/s`;
}

function formatCountDelta(cur: number, base?: number): string | undefined {
  if (base === undefined || !Number.isFinite(cur) || !Number.isFinite(base)) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${sign}${diff.toLocaleString()}) (${pct})`;
}

function formatDurationDelta(
  cur: bigint,
  base?: bigint,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (base === undefined) return undefined;
  const diff = cur - base;
  const absDiff = diff < 0n ? -diff : diff;
  const diffStr =
    diff === 0n
      ? '+0s'
      : `${diff > 0n ? '+' : '-'}${Duration.humanise(absDiff)}`;
  const pctSign = diff >= 0n ? '+' : '';
  const pct =
    base === 0n
      ? diff === 0n
        ? '+0%'
        : `${pctSign}inf%`
      : `${pctSign}${((Number(diff) / Number(base)) * 100).toFixed(1)}%`;
  return {
    text: `(${diffStr}) (${pct})`,
    tone: classifyMetricDelta(Number(cur), Number(base), polarity),
  };
}

function formatPctDelta(
  cur?: number | null,
  base?: number | null,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (
    cur === null ||
    cur === undefined ||
    base === null ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base)
  ) {
    return undefined;
  }
  const diff = cur - base;
  const sign = diff >= 0 ? '+' : '';
  const pct =
    base === 0
      ? diff === 0
        ? '+0%'
        : `${sign}inf%`
      : `${sign}${((diff / base) * 100).toFixed(1)}%`;
  return {
    text: `(${sign}${diff.toFixed(1)}%) (${pct})`,
    tone: classifyMetricDelta(cur, base, polarity),
  };
}

function formatBytesDelta(cur: number, base?: number): string | undefined {
  if (
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur <= 0 ||
    base <= 0
  ) {
    return undefined;
  }
  const diff = cur - base;
  const diffStr =
    diff === 0
      ? '+0 B'
      : `${diff > 0 ? '+' : '-'}${formatMemoryBytes(Math.abs(diff))}`;
  const pctSign = diff >= 0 ? '+' : '';
  const pct = `${pctSign}${((diff / base) * 100).toFixed(1)}%`;
  return `(${diffStr}) (${pct})`;
}

function formatBandwidthDelta(
  cur?: number,
  base?: number,
  polarity: MetricPolarity = 'neutral',
): MetricDelta | undefined {
  if (
    cur === undefined ||
    base === undefined ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur <= 0 ||
    base <= 0
  ) {
    return undefined;
  }
  const diff = cur - base;
  const diffStr =
    diff === 0
      ? '+0.0 GB/s'
      : `${diff > 0 ? '+' : '-'}${formatBandwidthGBps(Math.abs(diff))}`;
  const pctSign = diff >= 0 ? '+' : '';
  const pct = `${pctSign}${((diff / base) * 100).toFixed(1)}%`;
  return {
    text: `(${diffStr}) (${pct})`,
    tone: classifyMetricDelta(cur, base, polarity),
  };
}

function renderSummaryAcceleratorsCard(
  data: ProfilerSpanData,
  openAccelerator: (() => void) | undefined,
  baseline?: ProfilerSpanData,
): m.Children {
  const accelerators = uniqueAccelerators(data);
  const busy =
    data.deviceBusyTime ??
    (data.kernelTime > data.span.duration
      ? data.span.duration
      : data.kernelTime);
  const spanDur = Number(data.span.duration);
  const busyPct = spanDur > 0 ? (Number(busy) / spanDur) * 100 : 0;
  const hasUtil =
    data.deviceUtilizationPct !== null &&
    data.deviceUtilizationPct !== undefined;
  const hasMemUtil =
    data.memoryUtilizationPct !== null &&
    data.memoryUtilizationPct !== undefined;
  const hbmBytes = data.hbmBytes ?? 0;
  const transferBytes = data.memoryTransferBytes ?? 0;
  const transferCount = data.memoryTransferCount ?? 0;
  const transferTime = data.memoryTransferTime ?? 0n;
  const trafficBytes = hbmBytes > 0 ? hbmBytes : transferBytes;
  const bwDurationNs =
    hbmBytes > 0
      ? Number(data.kernelTime > 0n ? data.kernelTime : busy)
      : Number(transferTime);
  const bandwidthGBps =
    trafficBytes > 0 && bwDurationNs > 0
      ? trafficBytes / 1e9 / (bwDurationNs / 1e9)
      : undefined;

  const baseBusy = baseline
    ? (baseline.deviceBusyTime ??
      (baseline.kernelTime > baseline.span.duration
        ? baseline.span.duration
        : baseline.kernelTime))
    : undefined;
  const baseSpanDur = baseline ? Number(baseline.span.duration) : 0;
  const baseBusyPct =
    baseBusy !== undefined && baseSpanDur > 0
      ? (Number(baseBusy) / baseSpanDur) * 100
      : undefined;
  const baseHbmBytes = baseline?.hbmBytes ?? 0;
  const baseTransferBytes = baseline?.memoryTransferBytes ?? 0;
  const baseTransferTime = baseline?.memoryTransferTime ?? 0n;
  const baseTrafficBytes = baseHbmBytes > 0 ? baseHbmBytes : baseTransferBytes;
  const baseBwDurationNs =
    baseHbmBytes > 0
      ? Number(
          (baseline?.kernelTime ?? 0n) > 0n
            ? baseline!.kernelTime
            : (baseBusy ?? 0n),
        )
      : Number(baseTransferTime);
  const baseBandwidthGBps =
    baseTrafficBytes > 0 && baseBwDurationNs > 0
      ? baseTrafficBytes / 1e9 / (baseBwDurationNs / 1e9)
      : undefined;

  return m(
    Card,
    {className: 'pf-pytorch-workload pf-pytorch-summary-accelerators'},
    m(
      'header.pf-pytorch-overview__card-heading',
      m('h2', 'How well was this workload accelerated?'),
      openAccelerator &&
        m(Button, {
        label: 'Explore accelerator',
        icon: 'arrow_forward',
        onclick: openAccelerator,
      }),
    ),
    accelerators.length > 0 &&
      m(
        '.pf-pytorch-accelerator-list',
        accelerators.map((acc) =>
          m(
            '.pf-pytorch-accelerator-chip',
            {key: acc.label},
            renderAcceleratorVendorIcon(acc.vendor),
            m(
              'span.pf-pytorch-accelerator-chip__name',
              acc.apiLabel ? `${acc.apiLabel} · ${acc.label}` : acc.label,
            ),
            acc.count > 1 &&
              m('span.pf-pytorch-accelerator-chip__count', `×${acc.count}`),
          ),
        ),
      ),
    m(
      'dl.pf-pytorch-workload__metrics.pf-pytorch-workload__metrics--accelerator',
      metricBox(
        'Accelerator busy',
        `${busyPct.toFixed(1)}%`,
        undefined,
        busyPct,
        formatPctDelta(busyPct, baseBusyPct),
        baseBusyPct,
      ),
      metricBox(
        'Queue occupancy',
        `${busyPct.toFixed(1)}%`,
        undefined,
        busyPct,
        formatPctDelta(busyPct, baseBusyPct, 'higher_is_better'),
        baseBusyPct,
      ),
      metricBox(
        'Kernel launches',
        data.kernelCount.toLocaleString(),
        undefined,
        undefined,
        formatCountDelta(data.kernelCount, baseline?.kernelCount),
      ),
      metricBox(
        'Compute utilization',
        hasUtil ? `${data.deviceUtilizationPct!.toFixed(1)}%` : 'N/A',
        undefined,
        hasUtil ? data.deviceUtilizationPct! : undefined,
        formatPctDelta(
          data.deviceUtilizationPct,
          baseline?.deviceUtilizationPct,
          'higher_is_better',
        ),
        baseline?.deviceUtilizationPct ?? undefined,
      ),
      metricBox(
        'Memory traffic',
        trafficBytes > 0 ? formatMemoryBytes(trafficBytes) : 'N/A',
        undefined,
        undefined,
        baseline ? formatBytesDelta(trafficBytes, baseTrafficBytes) : undefined,
      ),
      metricBox(
        'Memory bandwidth',
        bandwidthGBps !== undefined
          ? formatBandwidthGBps(bandwidthGBps)
          : 'N/A',
        undefined,
        undefined,
        formatBandwidthDelta(
          bandwidthGBps,
          baseBandwidthGBps,
          'higher_is_better',
        ),
      ),
      metricBox(
        'Memory transfers',
        transferCount.toLocaleString(),
        undefined,
        undefined,
        formatCountDelta(transferCount, baseline?.memoryTransferCount),
      ),
      metricBox(
        'Memory utilization',
        hasMemUtil ? `${data.memoryUtilizationPct!.toFixed(1)}%` : 'N/A',
        undefined,
        hasMemUtil ? data.memoryUtilizationPct! : undefined,
        formatPctDelta(
          data.memoryUtilizationPct,
          baseline?.memoryUtilizationPct,
          'higher_is_better',
        ),
        baseline?.memoryUtilizationPct ?? undefined,
      ),
    ),
    data.peakMemoryBytes !== null &&
      data.peakMemoryBytes !== undefined &&
      data.peakMemoryBytes > 0 &&
      m(
        'dl.pf-pytorch-context',
        metric('Peak device memory', formatMemoryBytes(data.peakMemoryBytes)),
      ),
  );
}

function metric(label: string, value: string): m.Children {
  return m('div', m('dt', label), m('dd', value));
}

function metricBox(
  label: string,
  value: string,
  subtitle?: string,
  pct?: number,
  delta?: MetricDelta | string,
  baselinePct?: number,
): m.Children {
  const clamped =
    pct !== undefined && Number.isFinite(pct)
      ? Math.max(0, Math.min(100, pct))
      : undefined;
  const clampedBaseline =
    baselinePct !== undefined && Number.isFinite(baselinePct)
      ? Math.max(0, Math.min(100, baselinePct))
      : undefined;
  return m(
    'div',
    m('dt', label),
    m(
      'dd',
      m(
        '.pf-pytorch-metric-box__headline',
        m('span.pf-pytorch-metric-box__value', value),
        renderMetricDelta(delta),
      ),
      (subtitle !== undefined ||
        clamped !== undefined ||
        clampedBaseline !== undefined) &&
        m(
          '.pf-pytorch-cellbar.pf-pytorch-cellbar--stacked.pf-pytorch-metric-box__bar',
          clamped !== undefined
            ? {
                'role': 'img',
                'aria-label': subtitle ?? `${clamped.toFixed(1)}%`,
              }
            : {},
          subtitle && m('span.pf-pytorch-metric-box__sub', subtitle),
          clamped !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m('.pf-pytorch-cellbar__fill', {
                style: {width: `${clamped.toFixed(1)}%`},
              }),
            ),
          clampedBaseline !== undefined &&
            m(
              '.pf-pytorch-cellbar__track',
              m(
                '.pf-pytorch-cellbar__fill.pf-pytorch-cellbar__fill--baseline',
                {
                  style: {width: `${clampedBaseline.toFixed(1)}%`},
                },
              ),
            ),
        ),
    ),
  );
}

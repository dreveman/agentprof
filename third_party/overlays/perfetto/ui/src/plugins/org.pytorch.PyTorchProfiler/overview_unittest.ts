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

import m from 'mithril';
import {Time} from '../../base/time';
import type {Trace} from '../../public/trace';
import {
  pendingProfilerSpanSteps,
  preloadProfilerSpan,
  PyTorchOverview,
} from './overview';
import {summarizeWorkload} from './profile_views';
import type {ProfileLoadStep} from './profile_load_progress';
import {
  getLoadTimingsLabel,
  isOverviewCollapsed,
  navigate,
  overviewRoute,
  overviewSubpage,
  resetNavigationForTesting,
  restoreLayout,
  saveLayout,
  setLoadTimingsVisible,
  setOverviewCollapsed,
  traceHost,
} from './navigation';
import {traceState} from '../../core/embedder/agentprof_view_state';
import {computeCudaGraphLayout} from './cuda_graphs';
import {StepsCard} from './steps';
import {TensorInputTable} from './tensors';
import * as overviewData from './overview_data';
import {
  buildCudaGraphs,
  summarizeSteps,
  aggregateTensorInputs,
  type CudaGraphNode,
  type CudaGraphSummary,
  type StepMarker,
  type ProfilerSpan,
  type ProfilerSpanData,
} from './overview_data';

function marker(stepNumber: number, offset: bigint): StepMarker {
  return {
    id: stepNumber,
    stepNumber,
    name: 'ProfilerStep#' + stepNumber,
    ts: Time.fromRaw(10_000_000_000_000_000n + offset),
  };
}

const markers = [marker(5, 0n), marker(6, 10_000_000n), marker(7, 30_000_000n)];
const span: ProfilerSpan = {
  id: 1,
  ts: markers[0]!.ts,
  duration: 50_000_000n,
  name: 'PyTorch Profiler (0)',
  upid: 1,
};
const data: ProfilerSpanData = {
  span,
  timing: summarizeSteps(markers),
  laneCount: 1,
  operatorCalls: 21485,
  threadCount: 2,
  inputCalls: 100,
  pythonCalls: 100,
  operators: [
    {
      name: 'aten::mm',
      count: 21485,
      self: 10_000_000n,
      inclusive: 20_000_000n,
      invalidSelf: 0,
      sampleId: 10,
      sampleTs: span.ts,
      sampleDuration: 20_000_000n,
    },
  ],
  memory: [],
  tensorInputs: [],
  functions: [],
  context: {pid: 1, processName: 'test', ranks: []},
  deviceWork: 6391,
  acceleratorDevices: [
    {id: 0, index: 0, name: 'Test accelerator', vendor: null},
  ],
  acceleratorApis: [],
  kernelCount: 4433,
  kernelTime: 40_000_000n,
  deviceEnd: Time.add(span.ts, span.duration),
  kernels: [],
};

function mockTrace(): Trace {
  return {
    traceInfo: {traceTitle: 'resnet.pftrace'},
    engine: {engineId: 'overview-test'},
    getCurrentRoute: () => ({page: '/pytorch', args: {}}),
    timeline: {panSpanIntoView: vi.fn()},
    selection: {selectSqlEvent: vi.fn()},
    navigate: vi.fn(),
  } as unknown as Trace;
}

test('cadence uses consecutive starts and leaves the final interval unknown', () => {
  const timing = summarizeSteps(markers);
  expect(timing.intervals.map((interval) => interval.duration)).toEqual([
    10_000_000n,
    20_000_000n,
  ]);
  expect(timing.mean).toBe(15_000_000n);
  expect(timing.min).toBe(10_000_000n);
  expect(timing.max).toBe(20_000_000n);
  expect(timing.markers).toHaveLength(3);
});

test('missing or single markers do not fabricate zero timings', () => {
  for (const input of [[], [markers[0]!]]) {
    expect(summarizeSteps(input).mean).toBeUndefined();
    expect(summarizeSteps(input).intervals).toHaveLength(0);
  }
});

test('gaps and non-positive intervals are not treated as individual steps', () => {
  const timing = summarizeSteps([
    marker(5, 0n),
    marker(7, 10n),
    marker(8, 10n),
    marker(9, 20n),
  ]);
  expect(
    timing.intervals.map((interval) => interval.marker.stepNumber),
  ).toEqual([8]);
});

let root: HTMLDivElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => {
  m.render(root, []);
  root.remove();
  vi.restoreAllMocks();
});

function openSpanPicker(draw: () => void) {
  root.querySelector<HTMLButtonElement>('#pytorch-profiler-span')!.click();
  draw();
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-overview__span-item',
    ),
  ];
}

test('steps detail opens its interval in the timeline', () => {
  const trace = mockTrace();
  m.render(root, m(StepsCard, {host: traceHost(trace), data}));
  expect(root.querySelector('h2')?.textContent).toBe('Step cadence');
  expect(
    [...root.querySelectorAll('dd')].map((node) => node.textContent),
  ).toEqual([
    '2',
    '15ms',
    '15ms',
    '19ms',
    '19.50ms',
    '19.90ms',
    '10ms',
    '20ms',
  ]);
  root.querySelector('button')?.click();
  expect(trace.timeline.panSpanIntoView).toHaveBeenCalledWith(
    markers[0]!.ts,
    markers[1]!.ts,
    {align: 'zoom', margin: 0.1},
  );
  expect(trace.navigate).toHaveBeenCalledWith('#!/viewer');
});

test('summary is the default tab and scopes aggregates to the selected span', async () => {
  const secondRun = {
    ...span,
    id: 2,
    name: 'PyTorch Profiler (1)',
    duration: 70_000_000n,
    workloadType: 'Training' as const,
  };
  const secondData = {
    ...data,
    span: secondRun,
    operatorCalls: 100,
    operators: [{...data.operators[0]!, count: 100}],
    kernelCount: 20,
  };
  const loader = vi
    .spyOn(overviewData, 'loadProfilerSpanData')
    .mockImplementation(async (_engine, selected) =>
      selected.id === span.id ? data : secondData,
    );
  const trace = mockTrace();
  const spans = [span, secondRun];
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans, subpage}));
  draw();
  await Promise.resolve();
  draw();
  expect(root.querySelector('h2')?.textContent).toBe(
    'What work was captured in this profile?',
  );
  expect(
    root.querySelector('.pf-pytorch-overview__summary .pf-pytorch-context'),
  ).not.toBeNull();
  expect(
    root.querySelectorAll(
      '.pf-pytorch-overview__summary .pf-pytorch-workload__highlights > div',
    ),
  ).toHaveLength(4);
  expect(
    root.querySelector(
      '.pf-pytorch-overview__summary > .pf-pytorch-workload__message',
    )?.textContent,
  ).toContain('Detected workload type');
  expect(
    root.querySelector(
      '.pf-pytorch-overview__summary .pf-pytorch-workload__metrics',
    ),
  ).toBeNull();
  expect(
    root.querySelectorAll('.pf-pytorch-overview__content > .pf-card'),
  ).toHaveLength(3);
  expect(root.querySelector('.pf-pytorch-operators')?.textContent).toContain(
    '21,485',
  );
  const options = openSpanPicker(draw);
  expect(options[1]!.textContent).toContain('Profile 2 · Training');
  expect(options[1]!.querySelector('[data-vendor]')).toBeNull();
  options[1]!.click();
  await Promise.resolve();
  draw();
  expect(root.querySelector('.pf-pytorch-operators')?.textContent).toContain(
    '100',
  );
  const selectedSpan = () =>
    root.querySelector('#pytorch-profiler-span')?.textContent;
  draw('/steps');
  expect(selectedSpan()).toContain('Profile 2 · Training');
  expect(root.textContent).toContain('Step cadence');
  draw('/kernels');
  expect(selectedSpan()).toContain('Profile 2 · Training');
  expect(root.textContent).toContain('No compute kernel identities recorded.');
  expect(loader).toHaveBeenCalledTimes(2);
});

const recordedTensorInputs: ProfilerSpanData['tensorInputs'] = [
  {
    operator: 'aten::mm',
    input: '0',
    dtype: 'FLOAT',
    dims: ['512', '512'],
    strides: ['512', '1'],
    count: 5,
  },
];

test('a stale span query cannot overwrite a newer selection', async () => {
  let resolveFirst: ((value: ProfilerSpanData) => void) | undefined;
  const first = new Promise<ProfilerSpanData>((resolve) => {
    resolveFirst = resolve;
  });
  const secondRun = {...span, id: 2};
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockImplementation(
    (_engine, selected) =>
      selected.id === 1
        ? first
        : Promise.resolve({
            ...data,
            span: secondRun,
            operatorCalls: 100,
            operators: [{...data.operators[0]!, count: 100}],
          }),
  );
  const trace = mockTrace();
  const draw = () =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span, secondRun]}));
  draw();
  openSpanPicker(draw)[1]!.click();
  await Promise.resolve();
  resolveFirst?.(data);
  await Promise.resolve();
  draw();
  expect(root.querySelector('#pytorch-profiler-span')?.textContent).toContain(
    'Profile 2 · 50ms',
  );
  expect(root.querySelector('.pf-pytorch-operators')?.textContent).toContain(
    '100',
  );
});

test('CPU spans remain useful without models, ranks, steps, or accelerator activity', async () => {
  const cpu = {
    ...data,
    timing: summarizeSteps([]),
    laneCount: 0,
    deviceWork: 0,
    kernelCount: 0,
    kernelTime: 0n,
    acceleratorDevices: [],
    acceleratorApis: [],
    memory: [
      {
        deviceType: 0,
        deviceId: -1,
        events: 2,
        peakAllocated: 2048n,
        peakReserved: 0n,
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(cpu);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw();
  const tabNames = [...root.querySelectorAll('.pf-tab-strip__tab-title')].map(
    (node) => node.textContent,
  );
  expect(tabNames).toEqual(['Summary', 'Operators', 'Memory']);
  expect(root.textContent).toContain('No accelerator activity recorded');
  expect(root.textContent).toContain('No rank metadata recorded');
  expect(root.textContent).not.toContain('Kernel hotspots');
  draw('/operators');
  expect(root.textContent).toContain('Self elapsed');
  draw('/memory');
  expect(root.textContent).toContain('Tensor memory');
  expect(root.textContent).toContain('CPU');
});

test('acceleration summary uses recorded runtime and device identity rather than assuming CUDA', async () => {
  const hipGraph: overviewData.CudaGraphSummary = {
    graphId: '7',
    ugpu: 0,
    replayCount: 5,
    nodeCount: 2,
    streamCount: 1,
    totalDuration: 1_000_000n,
    minReplayDuration: 200_000n,
    meanReplayDuration: 200_000n,
    maxReplayDuration: 200_000n,
    sampleReplayStart: Time.fromRaw(1_000_000_000n),
    sampleReplayDuration: 200_000n,
    sampleLaunchId: null,
    hasExplicitDependencies: false,
    explicitEdgeCount: 0,
    replays: [],
    nodes: [
      {
        id: 1,
        nodeId: 1,
        name: 'void aiter::ar_ll_gfx9<std::bfloat16_t, 4, 256>()',
        stream: 2,
        ts: Time.fromRaw(1_000_000_000n),
        duration: 100_000n,
        totalDuration: 500_000n,
        callCount: 5,
        collective: true,
        predecessorNodeIds: [],
      },
    ],
  };
  const hip = {
    ...data,
    acceleratorApis: ['HIP'],
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'Recorded alternate device',
        vendor: 'AMD',
        cudaGraphs: [hipGraph],
      },
      {id: 1, index: 1, name: 'NVIDIA H100', vendor: 'NVIDIA'},
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(hip);
  expect(computeCudaGraphLayout(hipGraph).items[0]?.collective).toBe(true);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw();
  expect(root.textContent).toContain('HIP · Recorded alternate device');
  expect(root.textContent).toContain('HIP · NVIDIA H100');
  expect(root.textContent).toContain('HIP Graph');
  expect(root.querySelector('[data-vendor="amd"] svg')).not.toBeNull();
  expect(
    root
      .querySelector('[data-vendor="amd"] svg path:nth-child(2)')
      ?.getAttribute('fill'),
  ).toBe('#4BA579');
  expect(root.querySelector('[data-vendor="nvidia"] svg')).not.toBeNull();
  expect(root.textContent).not.toContain('CUDA');
  expect(root.textContent).not.toContain('Kernel hotspots');
  draw('/accelerator');
  expect(root.textContent).toContain('HIP graphs');
  expect(root.textContent).toContain('1 graph ·');
  expect(root.textContent).not.toContain('CUDA');
});

test('tensor inputs preserve shape, dtype, strides, and call signatures', () => {
  const fields = [1, 2].flatMap((id) => [
    {
      id,
      name: 'aten::mm',
      key: 'kineto.inputs[0].dtype',
      value: 'SCALAR_TYPE_FLOAT',
    },
    {id, name: 'aten::mm', key: 'kineto.inputs[0].dims[0]', value: '512'},
    {id, name: 'aten::mm', key: 'kineto.inputs[0].dims[1]', value: '512'},
    {id, name: 'aten::mm', key: 'kineto.inputs[0].strides[0]', value: '512'},
    {id, name: 'aten::mm', key: 'kineto.inputs[0].strides[1]', value: '1'},
  ]);
  expect(aggregateTensorInputs(fields)).toEqual([
    {
      operator: 'aten::mm',
      input: '0',
      dtype: 'FLOAT',
      dims: ['512', '512'],
      strides: ['512', '1'],
      count: 2,
    },
  ]);
  const longShape = aggregateTensorInputs([
    {
      id: 1,
      name: 'aten::view',
      key: 'kineto.inputs[0].dims[0]',
      value: '9007199254740993',
    },
  ]);
  expect(longShape[0]!.dims?.[0]).toBe('9007199254740993');
});

test('recorded functions and operators expand to show their sample call timeline and launched kernels', async () => {
  const withFunctions: ProfilerSpanData = {
    ...data,
    functions: [
      {
        name: '## backward ##',
        count: 5,
        total: 35_000_000n,
        operatorCalls: 265,
        sampleId: 90,
        sampleTs: span.ts,
        sampleDuration: 7_000_000n,
        kernelCount: 265,
        operators: [
          {
            name: 'aten::convolution_backward',
            count: 265,
            self: 24_000_000n,
            inclusive: 30_000_000n,
            invalidSelf: 0,
            sampleId: 91,
            sampleTs: span.ts,
            sampleDuration: 100_000n,
            kernels: [
              {
                name: 'sm80_wgrad_kernel',
                count: 265,
                total: 15_000_000n,
                sampleId: 900,
                sampleTs: Time.add(span.ts, 20_000n),
                sampleDuration: 60_000n,
              },
            ],
          },
        ],
        kernels: [
          {
            name: 'sm80_wgrad_kernel',
            count: 265,
            total: 15_000_000n,
            sampleId: 900,
            sampleTs: Time.add(span.ts, 20_000n),
            sampleDuration: 60_000n,
          },
        ],
      },
    ],
    operators: [
      {
        ...data.operators[0]!,
        kernels: [
          {
            name: 'ampere_sgemm_kernel',
            count: 10,
            total: 5_000_000n,
            sampleId: 901,
            sampleTs: Time.add(span.ts, 10_000n),
            sampleDuration: 50_000n,
          },
        ],
      },
      {
        name: 'aten::convolution_backward',
        count: 265,
        self: 24_000_000n,
        inclusive: 30_000_000n,
        invalidSelf: 0,
        sampleId: 91,
        sampleTs: span.ts,
        sampleDuration: 100_000n,
        kernels: [
          {
            name: 'sm80_wgrad_kernel',
            count: 265,
            total: 15_000_000n,
            sampleId: 900,
            sampleTs: Time.add(span.ts, 20_000n),
            sampleDuration: 60_000n,
          },
        ],
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(
    withFunctions,
  );
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw();
  expect(
    root.querySelectorAll('.pf-pytorch-overview__content > .pf-card'),
  ).toHaveLength(4);
  expect(root.textContent).toContain(
    'In what functions did we spend most time?',
  );
  const recWf = root.querySelector(
    '.pf-pytorch-overview__summary .pf-pytorch-recording-waterfall',
  );
  expect(recWf?.textContent).toContain('Profile timeline');
  expect(recWf?.textContent).toContain('Functions only');
  expect(recWf?.querySelectorAll('.pf-pytorch-waterfall__row')).toHaveLength(0);
  recWf
    ?.querySelector<HTMLElement>('.pf-pytorch-recording-waterfall__header')
    ?.click();
  draw();
  expect(
    recWf?.querySelectorAll('.pf-pytorch-waterfall__row').length,
  ).toBeGreaterThanOrEqual(2);
  expect(root.textContent).toContain('What operators were used the most?');
  expect(root.textContent).toContain('## backward ##');
  expect(
    root.querySelector('.pf-pytorch-functions')?.textContent,
  ).not.toContain('aten::convolution_backward');
  expect(
    root.querySelector(
      '.pf-pytorch-function-row__name .pf-pytorch-timeline-link',
    ),
  ).toBeNull();
  const fnNameButton = root.querySelector<HTMLButtonElement>(
    '.pf-pytorch-function-row__name .pf-pytorch-prompt-link',
  );
  fnNameButton?.click();
  expect(trace.navigate).toHaveBeenLastCalledWith('#!/pytorch/functions');
  draw('/functions');
  expect(
    root.querySelector('.pf-tab-strip__tab--active')?.textContent,
  ).toContain('Functions');
  expect(root.textContent).toContain('Recorded functions');
  expect(root.textContent).toContain('Call instances');
  expect(root.textContent).not.toContain('Call timeline');
  const showFnCallsBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-function-expanded .pf-pytorch-call-instances button',
    ),
  ].find((b) => b.getAttribute('aria-label') === 'Call instances');
  showFnCallsBtn?.click();
  draw('/functions');
  const instanceTimelineIcon = root.querySelector<HTMLButtonElement>(
    '.pf-pytorch-function-expanded .pf-pytorch-call-instances .pf-pytorch-timeline-link',
  );
  expect(instanceTimelineIcon).not.toBeNull();
  instanceTimelineIcon?.click();
  expect(trace.timeline.panSpanIntoView).toHaveBeenCalledWith(
    span.ts,
    Time.add(span.ts, 7_000_000n),
    {align: 'zoom', margin: 0.1},
  );
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 90, {
    scrollToSelection: true,
  });
  const firstCallRow = root.querySelector<HTMLElement>(
    '.pf-pytorch-function-expanded .pf-pytorch-call-instances tbody tr.pf-pytorch-session-row',
  );
  firstCallRow?.click();
  draw('/functions');
  expect(root.textContent).toContain('Call timeline');
  expect(root.textContent).not.toContain('Sample');
  expect(root.textContent).toContain('aten::convolution_backward');
  expect(root.textContent).not.toContain('sm80_wgrad_kernel');
  root
    .querySelector<HTMLElement>(
      '.pf-pytorch-function-expanded .pf-pytorch-operator-row',
    )
    ?.click();
  draw('/functions');
  expect(root.textContent).toContain('Device kernels launched');
  expect(root.textContent).toContain('sm80_wgrad_kernel');
  root
    .querySelector<HTMLButtonElement>(
      '.pf-pytorch-function-expanded .pf-pytorch-operator-row__name [title$="in Operators"]',
    )
    ?.click();
  expect(trace.navigate).toHaveBeenLastCalledWith('#!/pytorch/operators');
  draw('/operators');
  expect(root.textContent).toContain('Recorded operators');
  expect(
    root
      .querySelector('.pf-pytorch-session-row--focused')
      ?.getAttribute('data-operator'),
  ).toBe('aten::convolution_backward');
  expect(root.textContent).toContain('sm80_wgrad_kernel');
  root
    .querySelector<HTMLButtonElement>(
      '.pf-pytorch-operator-expanded .pf-pytorch-kernels__name [title$="in Accelerator"]',
    )
    ?.click();
  expect(trace.navigate).toHaveBeenLastCalledWith('#!/pytorch/accelerator');
});

test('clicking column headers on summary changes function and operator sort order', async () => {
  const multi: ProfilerSpanData = {
    ...data,
    functions: [
      {
        name: '## backward ##',
        count: 5,
        total: 35_000_000n,
        operatorCalls: 100,
        sampleId: 90,
        sampleTs: span.ts,
        sampleDuration: 7_000_000n,
        operators: [],
      },
      {
        name: 'nccl:all_reduce',
        count: 25,
        total: 2_000_000n,
        operatorCalls: 0,
        sampleId: 91,
        sampleTs: span.ts,
        sampleDuration: 80_000n,
        operators: [],
      },
    ],
    operators: [
      {
        name: 'aten::mm',
        count: 10,
        self: 20_000_000n,
        inclusive: 20_000_000n,
        invalidSelf: 0,
        sampleId: 10,
        sampleTs: span.ts,
        sampleDuration: 2_000_000n,
      },
      {
        name: 'aten::empty',
        count: 500,
        self: 1_000_000n,
        inclusive: 1_000_000n,
        invalidSelf: 0,
        sampleId: 11,
        sampleTs: span.ts,
        sampleDuration: 2_000n,
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(multi);
  const trace = mockTrace();
  const draw = () => m.render(root, m(PyTorchOverview, {trace, spans: [span]}));
  draw();
  await Promise.resolve();
  draw();
  const fnNames = () =>
    [
      ...root.querySelectorAll(
        '.pf-pytorch-function-row__name .pf-pytorch-prompt-link .pf-button__label',
      ),
    ].map((el) => el.textContent);
  const opNames = () =>
    [
      ...root.querySelectorAll(
        '.pf-pytorch-operator-row__name .pf-pytorch-prompt-link .pf-button__label',
      ),
    ].map((el) => el.textContent);
  expect(fnNames()).toEqual(['## backward ##', 'nccl:all_reduce']);
  expect(opNames()).toEqual(['aten::mm', 'aten::empty']);

  const fnCallsHeader = [
    ...root.querySelectorAll<HTMLElement>(
      '.pf-pytorch-functions th.pf-pytorch-sortable',
    ),
  ].find((th) => th.textContent === 'Calls');
  fnCallsHeader?.click();
  draw();
  expect(fnCallsHeader?.getAttribute('aria-sort')).toBe('descending');
  expect(fnNames()).toEqual(['nccl:all_reduce', '## backward ##']);
  fnCallsHeader?.click();
  draw();
  expect(fnCallsHeader?.getAttribute('aria-sort')).toBe('ascending');
  expect(fnNames()).toEqual(['## backward ##', 'nccl:all_reduce']);

  const opCallsHeader = [
    ...root.querySelectorAll<HTMLElement>(
      '.pf-pytorch-operators th.pf-pytorch-sortable',
    ),
  ].find((th) => th.textContent === 'Calls');
  opCallsHeader?.click();
  draw();
  expect(opCallsHeader?.getAttribute('aria-sort')).toBe('descending');
  expect(opNames()).toEqual(['aten::empty', 'aten::mm']);
});

test('recorded tensor inputs get their own conditional detail tab', async () => {
  const cpu = {
    ...data,
    timing: summarizeSteps([]),
    deviceWork: 0,
    acceleratorApis: [],
    acceleratorDevices: [],
    tensorInputs: recordedTensorInputs,
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(cpu);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw('/tensors');
  expect(root.textContent).toContain('Recorded tensor inputs');
  expect(root.textContent).toContain('[512, 512]');
  expect(root.textContent).toContain('FLOAT');
  expect(
    root.querySelector('.pf-tab-strip__tab--active')?.textContent,
  ).toContain('Tensors');
  root.querySelector<HTMLElement>('.pf-pytorch-tensor-row')?.click();
  draw('/tensors');
  expect(root.textContent).toContain('Elements per tensor');
  expect(root.textContent).toContain('262,144');
  expect(root.textContent).toContain('1 MiB');
  expect(root.textContent).toContain('Contiguous (row-major)');
});

test('memory tab renders usage over time chart and accelerator tab supports multi-device cards and baseline comparison', async () => {
  const k1 = {
    name: 'kernel_alpha',
    count: 10,
    total: 20_000_000n,
    minDuration: 1_500_000n,
    maxDuration: 2_500_000n,
    ugpu: 0,
    sampleId: 1001,
    sampleTs: span.ts,
    sampleDuration: 2_000_000n,
    metrics: {
      workgroup_size: 128,
      grid_size: 64,
      registers_per_thread: 32,
      sm__maximum_warps_per_active_cycle_pct: 50,
    },
  };
  const k2 = {
    name: 'kernel_beta',
    count: 20,
    total: 10_000_000n,
    minDuration: 400_000n,
    maxDuration: 600_000n,
    ugpu: 0,
    sampleId: 1002,
    sampleTs: span.ts,
    sampleDuration: 500_000n,
    metrics: {
      workgroup_size: 256,
      grid_size: 128,
      registers_per_thread: 64,
      sm__maximum_warps_per_active_cycle_pct: 75,
    },
  };
  const rich: ProfilerSpanData = {
    ...data,
    deviceBusyTime: 30_000_000n,
    commandBufferEmptyTime: 20_000_000n,
    memory: [
      {
        deviceType: 1,
        deviceId: 0,
        events: 4,
        peakAllocated: 4_194_304n,
        peakReserved: 8_388_608n,
      },
    ],
    memoryPoints: [
      {
        id: 700,
        ts: span.ts,
        deviceType: 1,
        deviceId: 0,
        deltaBytes: 2_097_152n,
        allocatedBytes: 2_097_152n,
        reservedBytes: 8_388_608n,
        operator: 'aten::empty',
      },
      {
        id: 701,
        ts: Time.add(span.ts, 10_000_000n),
        deviceType: 1,
        deviceId: 0,
        deltaBytes: 2_097_152n,
        allocatedBytes: 4_194_304n,
        reservedBytes: 8_388_608n,
        operator: 'aten::mm',
      },
    ],
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'GPU Zero',
        vendor: 'NVIDIA',
        deviceWork: 30,
        kernelCount: 30,
        kernelTime: 30_000_000n,
        busyTime: 30_000_000n,
        emptyTime: 20_000_000n,
        streamCount: 2,
        utilizationPct: null,
        memoryUtilizationPct: 18.0,
        memoryTransferCount: 12,
        memoryTransferBytes: 50_000_000,
        memoryTransferTime: 250_000n,
        kernels: [k1, k2],
      },
      {
        id: 1,
        index: 1,
        name: 'GPU One',
        vendor: 'NVIDIA',
        deviceWork: 5,
        kernelCount: 5,
        kernelTime: 5_000_000n,
        busyTime: 5_000_000n,
        emptyTime: 45_000_000n,
        streamCount: 1,
        utilizationPct: 42.5,
        memoryUtilizationPct: 32.0,
        memoryTransferCount: 8,
        memoryTransferBytes: 30_000_000,
        memoryTransferTime: 150_000n,
        kernels: [k1],
      },
    ],
    deviceUtilizationPct: 42.5,
    memoryUtilizationPct: 25.0,
    memoryTransferCount: 20,
    memoryTransferBytes: 80_000_000,
    memoryTransferTime: 400_000n,
    kernels: [k1, k2],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(rich);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw();
  expect(root.textContent).toContain('How well was this workload accelerated?');
  expect(root.textContent).toContain('Accelerator busy');
  expect(root.textContent).toContain('Queue occupancy');
  expect(root.textContent).toContain('Compute utilization');
  expect(root.textContent).toContain('Memory traffic');
  expect(root.textContent).toContain('Memory bandwidth');
  expect(root.textContent).toContain('Memory transfers');
  expect(root.textContent).toContain('Memory utilization');
  expect(root.textContent).toContain('80.0 MB');
  expect(root.textContent).toContain('200.0 GB/s');
  expect(root.textContent).toContain('25.0%');
  expect(root.textContent).toContain('60.0%');
  expect(root.textContent).toContain('Explore accelerator');
  expect(
    [
      ...root.querySelectorAll(
        '.pf-pytorch-accelerator-list .pf-pytorch-accelerator-chip__name',
      ),
    ].map((el) => el.textContent),
  ).toEqual(['GPU Zero', 'GPU One']);
  expect(
    root.querySelectorAll(
      '.pf-pytorch-summary-accelerators .pf-pytorch-workload__metrics--accelerator > div',
    ),
  ).toHaveLength(8);

  draw('/memory');
  expect(root.querySelector('svg.pf-pytorch-memory__chart')).not.toBeNull();
  expect(root.textContent).toContain('Memory usage over time');
  expect(root.textContent).toContain('Largest allocation changes');
  const changeHeaders = root.querySelectorAll<HTMLElement>(
    '.pf-pytorch-memory-changes-table th.pf-pytorch-sortable',
  );
  expect(changeHeaders).toHaveLength(5);
  expect(changeHeaders[1]!.getAttribute('aria-sort')).toBe('descending');
  changeHeaders[2]!.click();
  draw('/memory');
  expect(changeHeaders[2]!.getAttribute('aria-sort')).toBe('descending');
  const firstSourceDesc = root.querySelector(
    '.pf-pytorch-memory-changes-table tbody tr td:first-child',
  )?.textContent;
  expect(firstSourceDesc).toContain('aten::mm');
  changeHeaders[2]!.click();
  draw('/memory');
  expect(changeHeaders[2]!.getAttribute('aria-sort')).toBe('ascending');
  const firstSourceAsc = root.querySelector(
    '.pf-pytorch-memory-changes-table tbody tr td:first-child',
  )?.textContent;
  expect(firstSourceAsc).toContain('aten::empty');

  draw('/accelerator');
  expect(
    root.querySelectorAll('.pf-pytorch-overview__content > .pf-card'),
  ).toHaveLength(2);
  expect(root.textContent).toContain('GPU Zero #0');
  expect(root.textContent).toContain('GPU One #1');
  expect(root.textContent).not.toContain('Accelerator activity');
  expect(root.textContent).toContain('42.5%');
  expect(root.textContent).toContain('2 kernel types ·');
  expect(root.querySelectorAll('.pf-pytorch-kernel-row')).toHaveLength(0);

  const deviceHeaders = root.querySelectorAll<HTMLElement>(
    '.pf-pytorch-device-row',
  );
  deviceHeaders[0]!.click();
  deviceHeaders[1]!.click();
  draw('/accelerator');
  expect(root.textContent).toContain('20ms (40.0%) empty');
  const kernelRows = root.querySelectorAll<HTMLElement>(
    '.pf-pytorch-kernel-row',
  );
  expect(kernelRows).toHaveLength(3);
  kernelRows[0]!.click();
  draw('/accelerator');
  expect(root.querySelectorAll('.pf-pytorch-kernel-expanded')).toHaveLength(1);
  expect(root.textContent).toContain('Kernel name');
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: {writeText},
    configurable: true,
  });
  const copyBtn = root.querySelector<HTMLButtonElement>('.pf-pytorch-copy-btn');
  expect(copyBtn).not.toBeNull();
  copyBtn?.click();
  expect(writeText).toHaveBeenCalledWith('kernel_alpha');
  expect(root.textContent).toContain('Execution & Timing');
  expect(root.textContent).not.toContain('Occupancy');
  expect(root.textContent).not.toContain('Launch Statistics');

  // Expand launch instances and inspect launch #1
  const showLaunchesBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-kernel-expanded .pf-pytorch-call-instances button',
    ),
  ].find((b) => b.getAttribute('aria-label') === 'Launch instances');
  showLaunchesBtn?.click();
  draw('/accelerator');
  const firstLaunchRow = root.querySelector<HTMLElement>(
    '.pf-pytorch-kernel-expanded .pf-pytorch-call-instances tbody tr.pf-pytorch-session-row',
  );
  firstLaunchRow?.click();
  draw('/accelerator');
  expect(root.textContent).toContain('Occupancy');
  expect(root.textContent).toContain('Launch Statistics');
  // Collapsed by default until accordion headers are clicked
  expect(root.textContent).not.toContain('Theoretical Occupancy [%]');
  for (const details of root.querySelectorAll<HTMLDetailsElement>(
    '.pf-pytorch-kernel-expanded details.pf-accordion__item',
  )) {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  }
  draw('/accelerator');
  expect(root.textContent).toContain('Theoretical Occupancy [%]');
  const setBaselineBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-kernel-detail-toolbar button',
    ),
  ].find((b) => b.textContent?.includes('Set as baseline'));
  setBaselineBtn?.click();
  draw('/accelerator');
  expect(root.textContent).toContain('Baseline kernel: kernel_alpha');

  kernelRows[1]!.click();
  draw('/accelerator');
  const showBetaLaunchesBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-kernel-expanded .pf-pytorch-call-instances button',
    ),
  ].find(
    (b) =>
      b.getAttribute('aria-label') === 'Launch instances' &&
      b.closest('.pf-pytorch-device-row')?.textContent?.includes('20 launches'),
  );
  showBetaLaunchesBtn?.click();
  draw('/accelerator');
  const betaLaunchRows = root.querySelectorAll<HTMLElement>(
    '.pf-pytorch-kernel-expanded .pf-pytorch-call-instances tbody tr.pf-pytorch-session-row',
  );
  betaLaunchRows[betaLaunchRows.length - 1]?.click();
  draw('/accelerator');
  for (const details of root.querySelectorAll<HTMLDetailsElement>(
    '.pf-pytorch-kernel-expanded details.pf-accordion__item',
  )) {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  }
  draw('/accelerator');
  expect(root.textContent).toContain('75% (+25) (+50%)');
  expect(root.textContent).toContain('64 (+32) (+100%)');
  expect(root.textContent).not.toContain('command buffer empty');
});

test('detail tabs show top 10 items by default with a button to show all', async () => {
  const manyFunctions = Array.from({length: 12}, (_, i) => ({
    name: `fn_${i}`,
    count: 1,
    total: BigInt((20 - i) * 1_000_000),
    operatorCalls: 1,
    sampleId: 100 + i,
    sampleTs: span.ts,
    sampleDuration: 1_000_000n,
    operators: [],
  }));
  const manyOperators = Array.from({length: 12}, (_, i) => ({
    name: `aten::op_${i}`,
    count: 1,
    self: BigInt((20 - i) * 1_000_000),
    inclusive: BigInt((20 - i) * 1_000_000),
    invalidSelf: 0,
    sampleId: 200 + i,
    sampleTs: span.ts,
    sampleDuration: 1_000_000n,
  }));
  const manyKernels = Array.from({length: 12}, (_, i) => ({
    name: `kernel_${i}`,
    count: 1,
    total: BigInt((20 - i) * 1_000_000),
    ugpu: 0,
    sampleId: 300 + i,
    sampleTs: span.ts,
    sampleDuration: 1_000_000n,
  }));
  const manyData: ProfilerSpanData = {
    ...data,
    functions: manyFunctions,
    operators: manyOperators,
    kernels: manyKernels,
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'GPU Zero',
        vendor: 'NVIDIA',
        deviceWork: 12,
        kernelCount: 12,
        kernelTime: 12_000_000n,
        kernels: manyKernels,
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(manyData);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw();
  await Promise.resolve();
  draw();
  expect(root.querySelectorAll('.pf-pytorch-function-row')).toHaveLength(5);
  expect(root.querySelectorAll('.pf-pytorch-operator-row')).toHaveLength(5);

  draw('/functions');
  expect(root.querySelectorAll('.pf-pytorch-function-row')).toHaveLength(10);
  const showAllFns = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-function__more button',
    ),
  ].find((b) => b.textContent?.includes('Show all 12 functions'));
  expect(showAllFns).toBeDefined();
  showAllFns?.click();
  draw('/functions');
  expect(root.querySelectorAll('.pf-pytorch-function-row')).toHaveLength(12);

  draw('/operators');
  expect(root.querySelectorAll('.pf-pytorch-operator-row')).toHaveLength(10);
  const showAllOps = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-function__more button',
    ),
  ].find((b) => b.textContent?.includes('Show all 12 operators'));
  expect(showAllOps).toBeDefined();
  showAllOps?.click();
  draw('/operators');
  expect(root.querySelectorAll('.pf-pytorch-operator-row')).toHaveLength(12);

  draw('/accelerator');
  expect(root.querySelectorAll('.pf-pytorch-kernel-row')).toHaveLength(0);
  root.querySelector<HTMLElement>('.pf-pytorch-device-row')?.click();
  draw('/accelerator');
  expect(root.querySelectorAll('.pf-pytorch-kernel-row')).toHaveLength(10);
  const showAllKernels = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-function__more button',
    ),
  ].find((b) => b.textContent?.includes('Show all 12 kernels'));
  expect(showAllKernels).toBeDefined();
  showAllKernels?.click();
  draw('/accelerator');
  expect(root.querySelectorAll('.pf-pytorch-kernel-row')).toHaveLength(12);
});

test('missing tensor shape metadata is distinct from an explicitly recorded scalar shape', () => {
  const inputs = aggregateTensorInputs([
    {
      id: 1,
      name: 'dtype only',
      key: 'kineto.inputs[0].dtype',
      value: 'SCALAR_TYPE_FLOAT',
    },
    {
      id: 2,
      name: 'scalar',
      key: 'kineto.inputs[0].dtype',
      value: 'SCALAR_TYPE_FLOAT',
    },
    {id: 2, name: 'scalar', key: 'kineto.inputs[0].dims', value: '[]'},
    {id: 2, name: 'scalar', key: 'kineto.inputs[0].strides', value: '[]'},
  ]);
  expect(
    inputs.find((input) => input.operator === 'dtype only')?.dims,
  ).toBeNull();
  expect(inputs.find((input) => input.operator === 'scalar')?.dims).toEqual([]);
  m.render(root, m(TensorInputTable, {inputs}));
  const rows = [...root.querySelectorAll('tbody tr')];
  expect(
    rows
      .find((row) => row.textContent?.includes('dtype only'))
      ?.querySelectorAll('td')[2]?.textContent,
  ).toBe('Not recorded');
  expect(
    rows
      .find((row) => row.textContent?.includes('scalar'))
      ?.querySelectorAll('td')[2]?.textContent,
  ).toBe('[]');
});

test('missing spans do not become an invented whole-trace recording', () => {
  const trace = mockTrace();
  m.render(root, m(PyTorchOverview, {trace}));
  expect(root.querySelector('[role="status"]')?.textContent).toContain(
    'Loading profiles',
  );
  m.render(root, m(PyTorchOverview, {trace, error: 'Query unavailable'}));
  expect(root.querySelector('[role="alert"]')?.textContent).toContain(
    'Query unavailable',
  );
  m.render(root, m(PyTorchOverview, {trace, spans: []}));
  expect(root.textContent).toContain(
    'No PyTorch Workload or PyTorch Profiler profiles exist in this trace.',
  );
  expect(root.querySelector('select')).toBeNull();
  const timelineBtn = [
    ...root.querySelectorAll<HTMLButtonElement>('button'),
  ].find((b) => b.textContent?.includes('Open timeline'));
  expect(timelineBtn).toBeDefined();
  timelineBtn?.click();
  expect(trace.navigate).toHaveBeenCalledWith('#!/viewer');
});

test('workload highlights surface training vs inference, world size, loaded ranks, and step cadence', () => {
  const trainingDdp: ProfilerSpanData = {
    ...data,
    context: {
      pid: 100,
      pids: [100, 101, 102, 103],
      processName: 'train.py',
      ranks: [0, 1, 2, 3],
      worldSize: 4,
      backend: 'nccl',
    },
    functions: [
      {
        name: '## forward ##',
        count: 4,
        total: 40_000_000n,
        operatorCalls: 100,
        sampleId: 1,
        sampleTs: span.ts,
        sampleDuration: 10_000_000n,
        operators: [],
      },
      {
        name: 'DistributedDataParallel.forward',
        count: 4,
        total: 39_000_000n,
        operatorCalls: 100,
        sampleId: 2,
        sampleTs: span.ts,
        sampleDuration: 9_500_000n,
        operators: [],
      },
      {
        name: '## backward ##',
        count: 4,
        total: 60_000_000n,
        operatorCalls: 200,
        sampleId: 3,
        sampleTs: span.ts,
        sampleDuration: 15_000_000n,
        operators: [],
      },
      {
        name: 'Optimizer.step#SGD.step',
        count: 4,
        total: 4_000_000n,
        operatorCalls: 12,
        sampleId: 4,
        sampleTs: span.ts,
        sampleDuration: 1_000_000n,
        operators: [],
      },
    ],
  };
  expect(summarizeWorkload(trainingDdp)).toEqual({
    kind: 'Training',
    kindIcon: 'model_training',
    kindSubtitle: 'DDP · SGD · Forward, backward & optimizer',
    worldSizeValue: '4 ranks',
    worldSizeSubtitle: 'NCCL backend · Eager',
    ranksLoadedValue: '4 of 4',
    ranksLoadedSubtitle: 'Ranks 0, 1, 2, 3 (100% of world)',
    ranksLoadedPct: 100,
    stepsLabel: 'Profiled steps',
    stepsIcon: 'format_list_numbered',
    stepsValue: '3 steps',
    stepsSubtitle: 'Steps 5–7 · 15ms mean · P50 15ms · P99 19.90ms',
  });

  const inferenceCpu: ProfilerSpanData = {
    ...data,
    timing: summarizeSteps([]),
    context: {
      pid: 42,
      processName: 'infer.py',
      ranks: [],
    },
    functions: [],
  };
  expect(summarizeWorkload(inferenceCpu)).toEqual({
    kind: 'Inference',
    kindIcon: 'bolt',
    kindSubtitle: 'Operator execution (no backward pass)',
    worldSizeValue: '1 process',
    worldSizeSubtitle: 'Non-distributed · Eager',
    ranksLoadedValue: '1',
    ranksLoadedSubtitle: 'No rank metadata recorded',
    ranksLoadedPct: undefined,
    stepsLabel: 'Top operator',
    stepsIcon: 'functions',
    stepsValue: 'aten::mm',
    stepsSubtitle: '21,485 calls · 10ms self',
  });
});

test('rank summary card is shown only when multiple ranks are loaded and highlights stragglers', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(data);
  const trace = mockTrace();
  const draw = () => m.render(root, m(PyTorchOverview, {trace, spans: [span]}));
  draw();
  await Promise.resolve();
  draw();
  expect(root.querySelector('.pf-pytorch-ranks-card')).toBeNull();

  const multiRankData: ProfilerSpanData = {
    ...data,
    context: {
      pid: 100,
      pids: [100, 101],
      processName: 'train.py',
      ranks: [0, 1],
      worldSize: 2,
      backend: 'nccl',
    },
    ranksSummary: [
      {
        rank: 0,
        upid: 1,
        pid: 100,
        spanId: 1,
        spanTs: span.ts,
        spanDuration: span.duration,
        ugpu: 0,
        deviceIndex: 0,
        deviceName: 'NVIDIA H100',
        deviceVendor: 'NVIDIA',
        operatorCalls: 1000,
        stepCount: 4,
        stepTime: 180_000_000n,
        activeStart: span.ts,
        activeEnd: Time.add(span.ts, 200_000_000n),
        activeDuration: 200_000_000n,
        kernelCount: 500,
        kernelTime: 160_000_000n,
        computeKernelTime: 60_000_000n,
        collectiveKernelTime: 100_000_000n,
        deviceBusyTime: 150_000_000n,
        activityBins: [0.5, 1.0, 0.8],
        steps: [
          {
            id: 10,
            name: 'ProfilerStep#2',
            ts: span.ts,
            duration: 45_000_000n,
          },
          {
            id: 11,
            name: '## forward ##',
            ts: span.ts,
            duration: 20_000_000n,
          },
        ],
      },
      {
        rank: 1,
        upid: 2,
        pid: 101,
        spanId: 2,
        spanTs: span.ts,
        spanDuration: span.duration,
        ugpu: 1,
        deviceIndex: 1,
        deviceName: 'NVIDIA H100',
        deviceVendor: 'NVIDIA',
        operatorCalls: 1000,
        stepCount: 4,
        stepTime: 192_000_000n,
        activeStart: span.ts,
        activeEnd: Time.add(span.ts, 210_000_000n),
        activeDuration: 210_000_000n,
        kernelCount: 500,
        kernelTime: 155_000_000n,
        computeKernelTime: 65_000_000n,
        collectiveKernelTime: 90_000_000n,
        deviceBusyTime: 148_000_000n,
        activityBins: [0.6, 0.9, 1.0],
        steps: [
          {
            id: 20,
            name: 'ProfilerStep#2',
            ts: span.ts,
            duration: 48_000_000n,
          },
        ],
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(
    multiRankData,
  );
  const nextTrace = mockTrace();
  const drawMulti = () =>
    m.render(root, m(PyTorchOverview, {trace: nextTrace, spans: [span]}));
  drawMulti();
  await Promise.resolve();
  drawMulti();

  const card = root.querySelector('.pf-pytorch-ranks-card');
  expect(card).not.toBeNull();
  expect(card?.textContent).toContain('Is any of the ranks a straggler?');
  expect(card?.textContent).toContain('Rank 0');
  expect(card?.textContent).toContain('Rank 1');
  expect(card?.textContent).toContain('Straggler');
  expect(card?.textContent).toContain('+12ms');
  expect(card?.querySelectorAll('.pf-pytorch-spark')).toHaveLength(2);

  const rankRows = card!.querySelectorAll<HTMLElement>('.pf-pytorch-rank-row');
  expect(rankRows).toHaveLength(2);
  rankRows[0]!.click();
  drawMulti();
  expect(card?.textContent).toContain('Rank 0 step & phase timeline');
  expect(card?.textContent).toContain('Step 2');

  const setRankBaselineBtn = [
    ...card!.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-kernel-detail-toolbar button',
    ),
  ].find((b) => b.textContent?.includes('Set as baseline'));
  expect(setRankBaselineBtn).toBeDefined();
  setRankBaselineBtn?.click();
  drawMulti();
  expect(card?.textContent).toContain('Baseline rank:');
  expect(card?.textContent).toContain('Rank 0 (NVIDIA H100 #0)');
  expect(card?.textContent).toContain('(+12ms) (+6.7%)');
  expect(card?.textContent).toContain('(+5ms) (+8.3%)');
  expect(card?.textContent).toContain('(-10ms) (-10.0%)');

  rankRows[1]!.click();
  drawMulti();
  expect(card?.textContent).toContain('Comparing metrics against baseline:');
  expect(card?.textContent).toContain('(+3ms) (+6.7%)');
});

test('CUDA graph visualization appears only when CUDA graphs are used and scales to thousands of kernels', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(data);
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));
  draw('/accelerator');
  await Promise.resolve();
  draw('/accelerator');
  expect(root.querySelector('.pf-pytorch-cudagraph-section')).toBeNull();

  // Build a multi-stream CUDA graph with explicit dependencies and 2,400 nodes
  // across 3 streams to verify LOD clustering, critical path, and UI rendering.
  const largeNodes: CudaGraphNode[] = [];
  for (let i = 0; i < 2400; i++) {
    const stream = 7 + (i % 3);
    const stepIdx = Math.floor(i / 3);
    const preds: number[] = [];
    if (stepIdx > 0) {
      preds.push(i - 3 + 1);
      if (i % 3 === 1 && stepIdx % 50 === 0) {
        preds.push(i); // Cross-stream fork dependency
      }
    }
    largeNodes.push({
      id: 10000 + i,
      nodeId: i + 1,
      name:
        i % 15 === 0
          ? 'ncclDevKernel_AllReduce_Sum_f32'
          : `triton_poi_fused_add_mul_${i % 40}`,
      stream,
      ts: Time.add(span.ts, BigInt(stepIdx * 10_000)),
      duration: i % 3 === 0 ? 8_000n : 4_000n,
      totalDuration: i % 3 === 0 ? 32_000n : 16_000n,
      callCount: 4,
      collective: i % 15 === 0,
      predecessorNodeIds: preds,
    });
  }
  const largeGraph: CudaGraphSummary = {
    graphId: '88',
    ugpu: 0,
    replayCount: 4,
    nodeCount: largeNodes.length,
    streamCount: 3,
    totalDuration: 48_000_000n,
    meanReplayDuration: 8_000_000n,
    minReplayDuration: 7_800_000n,
    maxReplayDuration: 8_200_000n,
    sampleLaunchId: 500,
    sampleReplayStart: span.ts,
    sampleReplayDuration: 8_000_000n,
    hasExplicitDependencies: true,
    explicitEdgeCount: 2410,
    nodes: largeNodes,
  };

  const layout = computeCudaGraphLayout(largeGraph, {maxRenderItems: 90});
  expect(layout.streams).toEqual([7, 8, 9]);
  expect(layout.totalVisibleNodes).toBe(2400);
  expect(layout.items.length).toBeLessThanOrEqual(95);
  expect(layout.clusteredNodeCount).toBeGreaterThan(2000);
  expect(layout.criticalNodeIds.size).toBeGreaterThan(0);

  const built = buildCudaGraphs(
    [
      {
        id: 1,
        ugpu: 0,
        ts: span.ts,
        duration: 10_000n,
        name: 'k_entry',
        streamId: 7,
        graphId: '42',
        nodeId: 1,
        deps: null,
        launchId: 900,
      },
      {
        id: 2,
        ugpu: 0,
        ts: Time.add(span.ts, 12_000n),
        duration: 20_000n,
        name: 'k_branch',
        streamId: 8,
        graphId: '42',
        nodeId: 2,
        deps: '1',
        launchId: 900,
      },
    ],
    [],
  );
  expect(built).toHaveLength(1);
  expect(built[0]!.hasExplicitDependencies).toBe(true);
  expect(built[0]!.nodes[1]!.predecessorNodeIds).toEqual([1]);

  const extraGraphs: CudaGraphSummary[] = Array.from(
    {length: 11},
    (_, idx) => ({
      ...largeGraph,
      graphId: String(100 + idx),
      nodes: largeGraph.nodes.slice(0, 2),
      nodeCount: 2,
    }),
  );
  const withGraphData: ProfilerSpanData = {
    ...data,
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'NVIDIA H100',
        vendor: 'NVIDIA',
        deviceWork: 2400,
        kernelCount: 9600,
        kernelTime: 48_000_000n,
        busyTime: 32_000_000n,
        emptyTime: 18_000_000n,
        streamCount: 3,
        kernels: [],
        cudaGraphs: [largeGraph, ...extraGraphs],
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(
    withGraphData,
  );
  const cgTrace = mockTrace();
  const drawCg = (subpage?: string) =>
    m.render(
      root,
      m(PyTorchOverview, {trace: cgTrace, spans: [span], subpage}),
    );
  drawCg('/accelerator');
  await Promise.resolve();
  drawCg('/accelerator');

  // Collapsed by default in the Accelerators tab
  expect(root.textContent).toContain('CUDA graphs');
  expect(root.querySelector('.pf-pytorch-cudagraph-section')).toBeNull();
  const showGraphsBtn = [
    ...root.querySelectorAll<HTMLButtonElement>('button'),
  ].find((b) => b.getAttribute('aria-label') === 'CUDA graphs');
  expect(showGraphsBtn).toBeDefined();
  showGraphsBtn?.click();
  drawCg('/accelerator');

  const section = root.querySelector('.pf-pytorch-cudagraph-section');
  expect(section).not.toBeNull();
  expect(section?.querySelectorAll('.pf-pytorch-cudagraph-row')).toHaveLength(
    10,
  );
  const showAllGraphsBtn = [
    ...section!.querySelectorAll<HTMLButtonElement>('button'),
  ].find((b) => b.textContent?.includes('Show all 12 graphs'));
  expect(showAllGraphsBtn).toBeDefined();
  showAllGraphsBtn?.click();
  drawCg('/accelerator');
  expect(section?.querySelectorAll('.pf-pytorch-cudagraph-row')).toHaveLength(
    12,
  );

  // Graph rows are collapsed until expanded
  expect(section?.querySelector('svg.pf-pytorch-cudagraph__svg')).toBeNull();
  const expandGraph88Btn = section?.querySelector<HTMLButtonElement>(
    'button[aria-label="Show CUDA Graph #88"]',
  );
  expect(expandGraph88Btn).not.toBeNull();
  expandGraph88Btn?.click();
  drawCg('/accelerator');

  expect(section?.textContent).toContain('Graph #88');
  expect(section?.textContent).toContain('2,400 across 3 streams');
  expect(section?.textContent).toContain('Explicit DAG (2,410 recorded edges)');
  expect(section?.querySelector('svg.pf-pytorch-cudagraph__svg')).toBeNull();
  const showReplaysBtn = [
    ...section!.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-call-instances button',
    ),
  ].find((b) => b.getAttribute('aria-label') === 'Replay instances');
  expect(showReplaysBtn).toBeDefined();
  showReplaysBtn?.click();
  drawCg('/accelerator');
  const firstReplayRow = section?.querySelector<HTMLElement>(
    '.pf-pytorch-call-instances tbody tr.pf-pytorch-session-row',
  );
  expect(firstReplayRow).not.toBeNull();
  firstReplayRow?.click();
  drawCg('/accelerator');
  expect(
    section?.querySelector('svg.pf-pytorch-cudagraph__svg'),
  ).not.toBeNull();
  expect(
    section!.querySelectorAll('g.pf-pytorch-cudagraph__item').length,
  ).toBeLessThanOrEqual(125);

  const clusterEl = section!.querySelector<SVGGElement>(
    'g.pf-pytorch-cudagraph__item--cluster',
  );
  expect(clusterEl).not.toBeNull();
  clusterEl?.dispatchEvent(new MouseEvent('click', {bubbles: true}));
  drawCg('/accelerator');
  expect(section?.textContent).toContain('Reset view');

  const canvasWrap = section!.querySelector<HTMLElement>(
    '.pf-pytorch-cudagraph__canvas-wrap',
  );
  expect(canvasWrap).not.toBeNull();
  const axisBefore = [
    ...section!.querySelectorAll('.pf-pytorch-cudagraph__axis-label'),
  ].map((el) => el.textContent);
  canvasWrap?.dispatchEvent(
    new KeyboardEvent('keydown', {code: 'KeyW', key: 'w', bubbles: true}),
  );
  drawCg('/accelerator');
  const axisZoomed = [
    ...section!.querySelectorAll('.pf-pytorch-cudagraph__axis-label'),
  ].map((el) => el.textContent);
  expect(axisZoomed).not.toEqual(axisBefore);

  canvasWrap?.dispatchEvent(
    new KeyboardEvent('keydown', {code: 'KeyD', key: 'd', bubbles: true}),
  );
  drawCg('/accelerator');
  const axisPanned = [
    ...section!.querySelectorAll('.pf-pytorch-cudagraph__axis-label'),
  ].map((el) => el.textContent);
  expect(axisPanned).not.toEqual(axisZoomed);
});

test('multi-file trace banner prioritizes primary trace files over sidecars and formats sizes with SI units', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue({
    ...data,
    peakMemoryBytes: 275_330_248_704,
  });
  const multiFileTrace = {
    ...mockTrace(),
    traceInfo: {
      traceTitle: 'mi350x_workload.pftrace (1 MB)',
      source: {
        type: 'MULTIPLE_FILES',
        files: [
          new File([new Uint8Array(1129)], 'mi350x_workload.pftrace'),
          new File([new Uint8Array(2500)], 'mi350x_gpu_counters.pftrace'),
          new File([new Uint8Array(5000)], 'rank0.pt.trace.pftrace'),
          new File([new Uint8Array(4800)], 'rank1.pt.trace.pftrace'),
        ],
      },
    },
  } as unknown as Trace;
  const drawMulti = () =>
    m.render(root, m(PyTorchOverview, {trace: multiFileTrace, spans: [span]}));
  drawMulti();
  await Promise.resolve();
  drawMulti();

  const banner = root.querySelector<HTMLElement>(
    '.pf-pytorch-overview__banner--multi',
  );
  expect(banner).not.toBeNull();
  expect(banner?.textContent).toContain('rank0.pt.trace.pftrace (5.0 KB)');
  expect(banner?.textContent).toContain('+3 more');
  expect(banner?.textContent).not.toContain('rank1.pt.trace.pftrace');
  expect(root.textContent).toContain('test (PID 1)');
  expect(
    root.querySelector('.pf-pytorch-summary-accelerators')?.textContent,
  ).toContain('Peak device memory275.3 GB');

  banner?.querySelector('button')?.click();
  drawMulti();
  expect(banner?.textContent).toContain('4 files');
  const items = [
    ...banner!.querySelectorAll('.pf-pytorch-overview__banner-list li'),
  ].map((li) => li.textContent);
  expect(items).toEqual([
    'rank1.pt.trace.pftrace (4.8 KB)',
    'mi350x_gpu_counters.pftrace (2.5 KB)',
    'mi350x_workload.pftrace (1.1 KB)',
  ]);
});

test('marking a profiler run as baseline compares high-level summary and accelerator metrics against another run', async () => {
  const secondSpan: ProfilerSpan = {
    id: 2,
    ts: Time.add(span.ts, 100_000_000n),
    duration: 40_000_000n,
    name: 'PyTorch Profiler (1)',
    upid: 1,
  };
  const firstRunData: ProfilerSpanData = {
    ...data,
    span,
    operatorCalls: 1000,
    kernelCount: 400,
    kernelTime: 25_000_000n,
    deviceBusyTime: 25_000_000n,
    deviceUtilizationPct: 50.0,
    memoryUtilizationPct: 20.0,
    memoryTransferCount: 50,
    memoryTransferBytes: 100_000_000,
    memoryTransferTime: 1_000_000n,
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'NVIDIA H100',
        vendor: 'NVIDIA',
        deviceWork: 450,
        kernelCount: 400,
        kernelTime: 25_000_000n,
        busyTime: 25_000_000n,
        emptyTime: 25_000_000n,
        utilizationPct: 50.0,
        memoryUtilizationPct: 20.0,
        memoryTransferCount: 50,
        memoryTransferBytes: 100_000_000,
        memoryTransferTime: 1_000_000n,
      },
    ],
  };
  const secondRunData: ProfilerSpanData = {
    ...data,
    span: secondSpan,
    operatorCalls: 1200,
    kernelCount: 500,
    kernelTime: 30_000_000n,
    deviceBusyTime: 30_000_000n,
    deviceUtilizationPct: 75.0,
    memoryUtilizationPct: 30.0,
    memoryTransferCount: 60,
    memoryTransferBytes: 150_000_000,
    memoryTransferTime: 1_000_000n,
    acceleratorDevices: [
      {
        id: 0,
        index: 0,
        name: 'NVIDIA H100',
        vendor: 'NVIDIA',
        deviceWork: 560,
        kernelCount: 500,
        kernelTime: 30_000_000n,
        busyTime: 30_000_000n,
        emptyTime: 10_000_000n,
        utilizationPct: 75.0,
        memoryUtilizationPct: 30.0,
        memoryTransferCount: 60,
        memoryTransferBytes: 150_000_000,
        memoryTransferTime: 1_000_000n,
      },
    ],
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockImplementation(
    async (_engine, s) => (s.id === 2 ? secondRunData : firstRunData),
  );
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(
      root,
      m(PyTorchOverview, {trace, spans: [span, secondSpan], subpage}),
    );
  draw();
  await Promise.resolve();
  draw();

  const setBaselineBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-overview__actions button',
    ),
  ].find((b) => b.textContent?.includes('Set as baseline'));
  expect(setBaselineBtn).toBeDefined();
  setBaselineBtn?.click();
  draw();
  expect(root.textContent).toContain('Baseline run:');
  expect(root.textContent).toContain('resnet.pftrace · Profile 1 · 50ms');

  // Switch to Span 2 to compare against Span 1
  openSpanPicker(draw)[1]!.click();
  await Promise.resolve();
  draw();

  expect(root.textContent).toContain('Comparing against baseline:');
  expect(root.textContent).toContain('(+100) (+25.0%)');
  expect(root.textContent).toContain('(+25.0%) (+50.0%)');
  expect(root.textContent).toContain('(+50.0 MB) (+50.0%)');
  expect(root.textContent).toContain('(+50.0 GB/s) (+50.0%)');
  expect(
    root.querySelectorAll('.pf-pytorch-cellbar__fill--baseline').length,
  ).toBeGreaterThanOrEqual(4);

  draw('/accelerator');
  expect(root.textContent).toContain('(+5ms) (+20.0%)');
  expect(root.textContent).toContain('(+25.0%) (+50.0%)');

  const clearBtn = root.querySelector<HTMLButtonElement>(
    '.pf-pytorch-overview__baseline-banner button',
  );
  clearBtn?.click();
  draw();
  expect(root.textContent).not.toContain('Comparing against baseline:');
});

test('workload metrics render top 4 highlights after Workload card in "What work was captured in this profile?" and detailed Workload tab', async () => {
  const workloadSpan: ProfilerSpan = {
    id: 1,
    ts: markers[0]!.ts,
    duration: 50_000_000n,
    name: 'PyTorch Profiler',
    upid: 1,
    index: 0,
  };
  const workloadData: ProfilerSpanData = {
    ...data,
    span: workloadSpan,
    workloadMetrics: {
      sliceId: 901,
      ts: workloadSpan.ts,
      duration: 3_200_000_000n,
      name: 'Profile',
      trackName: 'Spans',
      spanIndex: 0,
      engine: 'sglang',
      label: 'prefill_decode',
      latencyBasis: 'per-token decode intervals',
      timestampBasis: 'user-supplied measured start',
      metricBasis: 'whole measured generation pass',
      outputTokenThroughput: 85.4,
      totalTokenThroughput: 340.2,
      inputTokenThroughput: 254.8,
      requestThroughput: 2.5,
      durationS: 3.2,
      successfulRequests: 8,
      batchSize: 16,
      maxConcurrency: 8,
      inputTokens: 1024,
      outputTokens: 256,
      meanTtftMs: 42.1,
      medianTtftMs: 40.0,
      p90TtftMs: 55.0,
      p95TtftMs: 58.0,
      p99TtftMs: 60.0,
      meanTtitMs: 11.75,
      medianTtitMs: 11.5,
      p90TtitMs: 13.0,
      p95TtitMs: 14.0,
      p99TtitMs: 15.25,
      maxTtitMs: 18.0,
      meanE2eLatencyMs: 410.0,
      medianE2eLatencyMs: 405.0,
      p99E2eLatencyMs: 450.0,
    },
  };

  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(
    workloadData,
  );
  const trace = mockTrace();
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [workloadSpan], subpage}));
  draw();
  await Promise.resolve();
  draw();

  expect(root.querySelector('.pf-pytorch-summary-workload')).toBeNull();
  expect(root.textContent).not.toContain('How did the workload perform?');
  const highlightBoxes = [
    ...root.querySelectorAll(
      '.pf-pytorch-overview__summary .pf-pytorch-workload__highlights > div',
    ),
  ];
  expect(highlightBoxes).toHaveLength(8);
  expect(
    highlightBoxes.map(
      (box) => box.querySelector('dt span:last-child')?.textContent,
    ),
  ).toEqual([
    'Workload',
    'Workload duration',
    'Output TPGS',
    'Mean TTFT',
    'Mean TTIT',
    'World size',
    'Ranks loaded',
    'Profiled steps',
  ]);
  const summarySection = root.querySelector('.pf-pytorch-overview__summary');
  expect(summarySection?.textContent).toContain(
    'SGLang · bs=16 · C=8 · Prefill & autoregressive decode',
  );
  expect(summarySection?.textContent).not.toContain('no backward pass');
  expect(summarySection?.textContent).toContain('3.20 s');
  expect(summarySection?.textContent).toContain('8 requests · prefill_decode');
  expect(summarySection?.textContent).toContain('85.4 tok/s');
  expect(summarySection?.textContent).toContain(
    'Output tokens per accelerator per second · 256 generated tokens',
  );
  expect(summarySection?.textContent).not.toContain('tok/s/GPU');
  expect(summarySection?.textContent).toContain('42.10 ms');
  expect(summarySection?.textContent).toContain('11.75 ms');
  expect(summarySection?.textContent).not.toContain('340.2 tok/s');

  // Switch to the Workload tab
  draw('/workload');
  const detailCard = root.querySelector('.pf-pytorch-workload-detail');
  expect(detailCard).not.toBeNull();
  expect(detailCard?.textContent).toContain('Workload performance');
  expect(detailCard?.textContent).toContain('Output TPGS');
  expect(detailCard?.textContent).toContain('Total TPGS');
  expect(detailCard?.textContent).toContain('Input TPGS');
  expect(detailCard?.textContent).not.toContain('Output token throughput');
  expect(detailCard?.textContent).not.toContain('Total token throughput');
  expect(detailCard?.textContent).not.toContain('Input token throughput');
  expect(detailCard?.textContent).toContain(
    'Output tokens per accelerator per second · 256 generated tokens',
  );
  expect(detailCard?.textContent).toContain('340.2 tok/s');
  expect(detailCard?.textContent).toContain('254.8 tok/s');
  expect(detailCard?.textContent).toContain('Batch size');
  expect(detailCard?.textContent).toContain('Configured batch size (bs)');
  expect(detailCard?.textContent).toContain('Concurrency');
  expect(detailCard?.textContent).toContain('Max concurrent requests (C)');
  expect(detailCard?.textContent).toContain('Latency breakdown');
  expect(detailCard?.textContent).toContain('Time to first token (TTFT)');
  expect(detailCard?.textContent).toContain('Inter-token latency (TTIT)');
  expect(detailCard?.textContent).toContain('End-to-end latency (E2E)');

  const inspectBtn = [
    ...detailCard!.querySelectorAll<HTMLButtonElement>('button'),
  ].find((b) => b.textContent?.includes('Inspect in timeline'));
  expect(inspectBtn).toBeDefined();
  inspectBtn?.click();
  expect(trace.selection.selectSqlEvent).toHaveBeenCalledWith('slice', 901, {
    scrollToSelection: true,
  });

  // Verify baseline comparison deltas on Summary and Workload tabs
  const secondWorkloadSpan: ProfilerSpan = {
    ...workloadSpan,
    id: 2,
    ts: Time.add(workloadSpan.ts, 100_000_000n),
    index: 1,
  };
  const secondWorkloadData: ProfilerSpanData = {
    ...workloadData,
    span: secondWorkloadSpan,
    workloadMetrics: {
      ...workloadData.workloadMetrics!,
      sliceId: 902,
      spanIndex: 1,
      outputTokenThroughput: 102.48,
      meanTtftMs: 33.68,
    },
  };
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockImplementation(
    async (_engine, s) => (s.id === 2 ? secondWorkloadData : workloadData),
  );
  const drawMulti = (subpage?: string) =>
    m.render(
      root,
      m(PyTorchOverview, {
        trace,
        spans: [workloadSpan, secondWorkloadSpan],
        subpage,
      }),
    );
  drawMulti();
  await Promise.resolve();
  drawMulti();

  const setBaselineBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-overview__actions button',
    ),
  ].find((b) => b.textContent?.includes('Set as baseline'));
  setBaselineBtn?.click();
  drawMulti();

  openSpanPicker(drawMulti)[1]!.click();
  await Promise.resolve();
  drawMulti();

  const updatedSummarySection = root.querySelector(
    '.pf-pytorch-overview__summary',
  );
  expect(updatedSummarySection?.textContent).toContain(
    '(+17.1 tok/s) (+20.0%)',
  );
  expect(updatedSummarySection?.textContent).toContain('(-8.4 ms) (-20.0%)');
  expect(
    updatedSummarySection?.querySelectorAll(
      '.pf-pytorch-metric-diff__delta--better',
    ).length,
  ).toBeGreaterThanOrEqual(2);

  drawMulti('/workload');
  const updatedDetailCard = root.querySelector('.pf-pytorch-workload-detail');
  expect(updatedDetailCard?.textContent).toContain('(+17.1 tok/s) (+20.0%)');
  expect(updatedDetailCard?.textContent).toContain('(-8.42 ms) (-20.0%)');

  const clearBtn = root.querySelector<HTMLButtonElement>(
    '.pf-pytorch-overview__baseline-banner button',
  );
  clearBtn?.click();
  drawMulti();
});

test('loading a span surfaces step-by-step progress and completed query timings', async () => {
  let finishLoad: ((value: ProfilerSpanData) => void) | undefined;
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockImplementation(
    (_engine, _span, onProgress) => {
      onProgress?.({
        currentStepIndex: 5,
        completedSteps: 5,
        totalSteps: 14,
        currentStepLabel: 'CPU operators',
        currentStepDetail:
          'Aggregating cpu_op self and inclusive durations (slices.self_dur)',
        startedAtMs: 0,
        elapsedMs: 420,
        steps: [
          {
            id: 'step_markers',
            label: 'Step markers',
            detail: 'Scanning ProfilerStep#N annotations and lane counts',
            status: 'done',
            durationMs: 12,
            rows: 4,
          },
          {
            id: 'cpu_operators',
            label: 'CPU operators',
            detail:
              'Aggregating cpu_op self and inclusive durations (slices.self_dur)',
            status: 'running',
            startedAtMs: 100,
          },
        ],
      });
      return new Promise<ProfilerSpanData>((resolve) => {
        finishLoad = resolve;
      });
    },
  );
  const trace = mockTrace();
  const draw = () => m.render(root, m(PyTorchOverview, {trace, spans: [span]}));
  draw();
  const statusCard = root.querySelector('.pf-pytorch-loading[role="status"]');
  expect(statusCard?.textContent).toContain('Loading profile…');
  expect(statusCard?.textContent).toContain('Step 6 of 14 · 36%');
  expect(statusCard?.textContent).toContain('CPU operators');
  expect(statusCard?.textContent).toContain('4 rows · 12 ms');

  finishLoad?.({
    ...data,
    totalLoadMs: 850,
    loadTimings: [
      {
        id: 'step_markers',
        label: 'Step markers',
        detail: 'Scanning ProfilerStep#N annotations and lane counts',
        status: 'done',
        durationMs: 12,
        rows: 4,
      },
      {
        id: 'cpu_operators',
        label: 'CPU operators',
        detail:
          'Aggregating cpu_op self and inclusive durations (slices.self_dur)',
        status: 'done',
        durationMs: 838,
        rows: 120,
      },
    ],
  });
  await Promise.resolve();
  draw();

  // Query timings is exposed via the topbar More options menu, not the header toolbar.
  expect(
    [
      ...root.querySelectorAll<HTMLButtonElement>(
        '.pf-pytorch-overview__actions button',
      ),
    ].some((b) => b.textContent?.includes('Query timings')),
  ).toBe(false);
  expect(getLoadTimingsLabel()).toBe('Query timings (850 ms)');
  expect(root.querySelector('.pf-pytorch-loading--timings')).toBeNull();
  setLoadTimingsVisible(true);
  draw();
  expect(
    root.querySelector('.pf-pytorch-loading--timings')?.textContent,
  ).toContain('Profile query timings');
  expect(
    root.querySelector('.pf-pytorch-loading--timings')?.textContent,
  ).toContain('Total 850 ms across 2 steps');
  setLoadTimingsVisible(false);
});

test('preloading a span reports the same steps when it loads, fails, or is cached', async () => {
  const pending = pendingProfilerSpanSteps();
  const ids = pending.map((step) => step.id);
  let steps: ReadonlyArray<ProfileLoadStep> = [];
  const onProgress = (next: ReadonlyArray<ProfileLoadStep>) => {
    steps = next;
    expect(steps.map((step) => step.id)).toEqual(ids);
  };
  const loadTimings = overviewData
    .pendingSpanLoadSteps()
    .map((step) => ({...step, status: 'done' as const, durationMs: 1}));
  const loader = vi
    .spyOn(overviewData, 'loadProfilerSpanData')
    .mockImplementationOnce(async (_engine, _span, report) => {
      const [first, ...rest] = overviewData.pendingSpanLoadSteps();
      report?.({
        currentStepIndex: 0,
        completedSteps: 0,
        totalSteps: ids.length - 1,
        currentStepLabel: first!.label,
        currentStepDetail: first!.detail,
        startedAtMs: 0,
        elapsedMs: 0,
        steps: [{...first!, status: 'running'}, ...rest],
      });
      throw new Error('query failed');
    })
    .mockResolvedValue({...data, loadTimings});
  const trace = mockTrace();

  await expect(preloadProfilerSpan(trace, span, onProgress)).rejects.toThrow(
    'query failed',
  );
  expect(steps[0]!.status).toBe('failed');
  expect(steps.slice(1).every((step) => step.status === 'skipped')).toBe(true);

  await preloadProfilerSpan(trace, span);
  await preloadProfilerSpan(trace, span, onProgress);
  expect(loader).toHaveBeenCalledTimes(2);
  expect(steps.slice(0, -1)).toEqual(loadTimings);
  // The mocked span has no functions to draw.
  expect(steps.at(-1)!.status).toBe('skipped');
});

test('data loaders query org.pytorch.* SQL modules directly and fail when modules are missing', async () => {
  const queries: string[] = [];
  const failingEngine = {
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      throw new Error('Module org.pytorch.spans not found');
    }),
  } as unknown as Trace['engine'];

  await expect(overviewData.loadProfilerSpans(failingEngine)).rejects.toThrow(
    'Module org.pytorch.spans not found',
  );
  await expect(
    overviewData.loadProfilerSpanData(failingEngine, span),
  ).rejects.toThrow('Module org.pytorch.spans not found');
  await expect(
    overviewData.loadWorkloadMetrics(failingEngine, span),
  ).rejects.toThrow('Module org.pytorch.spans not found');
  await expect(
    overviewData.loadRecordingWaterfall(failingEngine, span),
  ).rejects.toThrow('Module org.pytorch.spans not found');
  await expect(
    overviewData.loadSampleWaterfall(
      failingEngine,
      'function',
      1,
      '## forward ##',
      span.ts,
      span.duration,
    ),
  ).rejects.toThrow('Module org.pytorch.spans not found');
  await expect(
    overviewData.loadTraceArchiveFiles(failingEngine),
  ).rejects.toThrow('Module org.pytorch.spans not found');

  expect(
    queries.every((q) => q.includes('INCLUDE PERFETTO MODULE org.pytorch.')),
  ).toBe(true);
});

test('workload spans without a PyTorch profile display Workload in the Span selector and compare against Profile spans', async () => {
  const grouped = overviewData.groupProfilerSpans([
    {
      id: 10,
      ts: markers[0]!.ts,
      duration: 50_000_000n,
      name: 'PyTorch Profiler (0)',
      upid: 1,
    },
    {
      id: 20,
      ts: Time.add(markers[0]!.ts, 100_000_000n),
      duration: 3_200_000_000n,
      name: 'PyTorch Workload',
      upid: 0,
      spanIndex: 1,
    },
  ]);
  expect(grouped.map((s) => s.name)).toEqual(['Profile', 'Workload']);
  expect(grouped.map((s) => s.index)).toEqual([0, 1]);

  const profileSpan: ProfilerSpan = {
    ...grouped[0]!,
    workloadType: 'Inference',
    acceleratorLabels: ['NVIDIA H100', 'NVIDIA H200'],
  };
  const benchmarkSpan: ProfilerSpan = {
    ...grouped[1]!,
    workloadType: 'Inference',
    acceleratorLabels: ['GPU_API_HIP'],
  };
  const profileData: ProfilerSpanData = {
    ...data,
    span: profileSpan,
    workloadMetrics: {
      sliceId: 901,
      ts: profileSpan.ts,
      duration: 4_000_000_000n,
      name: 'Profile',
      trackName: 'Spans',
      spanIndex: 0,
      engine: 'vllm',
      label: 'bs=8 isl=160 osl=40',
      outputTokenThroughput: 80.0,
      totalTokenThroughput: 400.0,
      inputTokenThroughput: 320.0,
      requestThroughput: 2.0,
      durationS: 4.0,
      successfulRequests: 8,
      inputTokens: 1280,
      outputTokens: 320,
      meanTtftMs: 50.0,
      medianTtftMs: 48.0,
      p99TtftMs: 65.0,
      meanTtitMs: 12.0,
      medianTtitMs: 11.8,
      p99TtitMs: 15.0,
      meanE2eLatencyMs: 500.0,
      medianE2eLatencyMs: 490.0,
      p99E2eLatencyMs: 540.0,
    },
  };
  const benchmarkData: ProfilerSpanData = {
    span: benchmarkSpan,
    timing: summarizeSteps([]),
    laneCount: 0,
    operatorCalls: 0,
    threadCount: 0,
    inputCalls: 0,
    pythonCalls: 0,
    operators: [],
    memory: [],
    tensorInputs: [],
    functions: [],
    context: {pid: null, processName: null, ranks: []},
    workloadMetrics: {
      ...profileData.workloadMetrics!,
      sliceId: 902,
      ts: benchmarkSpan.ts,
      duration: 3_200_000_000n,
      name: 'PyTorch Workload',
      spanIndex: 1,
      outputTokenThroughput: 100.0,
      totalTokenThroughput: 500.0,
      inputTokenThroughput: 400.0,
      requestThroughput: 2.5,
      durationS: 3.2,
      meanTtftMs: 40.0,
      meanTtitMs: 10.0,
      meanE2eLatencyMs: 400.0,
    },
    deviceWork: 0,
    acceleratorDevices: [],
    acceleratorApis: [],
    kernelCount: 0,
    kernelTime: 0n,
    deviceEnd: Time.add(benchmarkSpan.ts, benchmarkSpan.duration),
    kernels: [],
  };

  vi.spyOn(overviewData, 'loadProfilerSpanData').mockImplementation(
    async (_engine, s) => (s.id === 20 ? benchmarkData : profileData),
  );
  const trace = mockTrace();
  const draw = (spans = [profileSpan, benchmarkSpan]) =>
    m.render(root, m(PyTorchOverview, {trace, spans}));
  const hint = () => root.querySelector('.pf-pytorch-overview__baseline-hint');
  draw([profileSpan]);
  await Promise.resolve();
  draw([profileSpan]);
  expect(hint()).toBeNull();
  draw();
  expect(hint()?.textContent).toBe(
    'To compare profiles, select a profile, choose Set as baseline, then select another profile.',
  );

  expect(
    root.querySelector('label[for="pytorch-profiler-span"]')?.textContent,
  ).toBe('Profile');
  const picker = root.querySelector<HTMLButtonElement>(
    '#pytorch-profiler-span',
  )!;
  const options = openSpanPicker(draw);
  const labels = [
    'Profile 1 · Inference · NVIDIA H100, NVIDIA H200 · 50ms',
    'Profile 2 · Workload · Inference · AMD (HIP) · 3.200s',
  ];
  const pickerLabel = (button: HTMLButtonElement) =>
    button.querySelector('.pf-pytorch-overview__span-option-text')?.textContent;
  expect(options.map((option) => option.title)).toEqual(labels);
  expect(options.map(pickerLabel)).toEqual(labels);
  expect(pickerLabel(picker)).toBe(labels[0]);
  const firstIcon = (element: Element, container: string) =>
    element.querySelector(container)?.firstElementChild;
  const pickerIcon = (button: HTMLButtonElement) =>
    firstIcon(button, '.pf-pytorch-overview__span-option');
  expect(
    pickerIcon(options[0]!)?.querySelectorAll('[data-vendor="nvidia"]'),
  ).toHaveLength(1);
  expect(
    pickerIcon(options[1]!)?.querySelector('[data-vendor="amd"]'),
  ).not.toBeNull();
  expect(
    pickerIcon(picker)?.querySelector('[data-vendor="nvidia"]'),
  ).not.toBeNull();
  expect(picker.getAttribute('aria-expanded')).toBe('true');
  expect(picker.getAttribute('aria-haspopup')).toBe('menu');
  expect(options[0]!.getAttribute('aria-checked')).toBe('true');
  expect(options[1]!.getAttribute('aria-checked')).toBe('false');
  expect(document.activeElement).toBe(options[0]);
  options[0]!.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'End', bubbles: true}),
  );
  expect(document.activeElement).toBe(options[1]);
  options[1]!.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'ArrowUp', bubbles: true}),
  );
  expect(document.activeElement).toBe(options[0]);
  options[1]!.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
  );
  draw();
  expect(picker.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(picker);

  // Set Profile span as baseline, then switch to Benchmark span
  const setBaselineBtn = [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-overview__actions button',
    ),
  ].find((b) => b.textContent?.includes('Set as baseline'));
  setBaselineBtn?.click();
  draw();

  const baselineIcon = () =>
    root.querySelector(
      '.pf-pytorch-baseline-banner__text > .pf-pytorch-span-accelerator-icons',
    );
  expect(hint()).toBeNull();
  expect(
    baselineIcon()?.querySelector('[data-vendor="nvidia"]'),
  ).not.toBeNull();
  expect(baselineIcon()?.previousSibling?.textContent).toBe('Baseline run: ');
  openSpanPicker(draw)[1]!.click();
  await Promise.resolve();
  draw();
  expect(
    pickerIcon(picker)?.querySelector('[data-vendor="amd"]'),
  ).not.toBeNull();
  expect(
    baselineIcon()?.querySelector('[data-vendor="nvidia"]'),
  ).not.toBeNull();
  expect(baselineIcon()?.previousSibling?.textContent).toBe(
    'Comparing against baseline: ',
  );
  expect(baselineIcon()?.nextSibling?.textContent).toContain(
    'Profile 1 · 50ms',
  );
  expect(pickerLabel(picker)).toBe(labels[1]);
  expect(picker.getAttribute('aria-expanded')).toBe('false');

  const tabNames = [...root.querySelectorAll('.pf-tab-strip__tab-title')].map(
    (node) => node.textContent,
  );
  expect(tabNames).toEqual(['Summary', 'Workload']);
  expect(root.textContent).toContain('Workload (no PyTorch Profiler trace)');
  expect(root.textContent).not.toContain('What operators were used the most?');
  expect(root.textContent).not.toContain('TPGS');
  expect(root.textContent).not.toContain('tok/s/GPU');
  expect(root.textContent).toContain('(+20.0 tok/s) (+25.0%)');
  expect(root.textContent).toContain('(-10.0 ms) (-20.0%)');

  const clearBtn = root.querySelector<HTMLButtonElement>(
    '.pf-pytorch-overview__baseline-banner button',
  );
  clearBtn?.click();
  draw();
  expect(hint()).not.toBeNull();
});

test('header timeline button and collapsed rail match AgentProf overview UX', async () => {
  resetNavigationForTesting();
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue(data);
  let routePage = '/pytorch';
  const trace = {
    ...mockTrace(),
    getCurrentRoute: () => ({page: routePage, subpage: '', args: {}}),
  } as unknown as Trace;
  const draw = (subpage?: string) =>
    m.render(root, m(PyTorchOverview, {trace, spans: [span], subpage}));

  draw('/summary');
  await Promise.resolve();
  draw('/summary');

  const actions = () => [
    ...root.querySelectorAll<HTMLButtonElement>(
      '.pf-pytorch-overview__actions button',
    ),
  ];
  const openTimeline = actions().find((b) =>
    b.textContent?.includes('Open timeline'),
  );
  expect(openTimeline).toBeDefined();
  openTimeline?.click();
  expect(trace.navigate).toHaveBeenCalledWith('#!/viewer');

  routePage = '/viewer';
  draw();
  const closeTimeline = actions().find((b) =>
    b.textContent?.includes('Close timeline'),
  );
  expect(closeTimeline).toBeDefined();
  closeTimeline?.click();
  expect(trace.navigate).toHaveBeenCalledWith('#!/pytorch/summary');

  routePage = '/pytorch';
  draw('/operators');
  const collapseBtn = actions().find(
    (b) => b.getAttribute('aria-label') === 'Collapse overview',
  );
  expect(collapseBtn).toBeDefined();
  collapseBtn?.click();
  expect(isOverviewCollapsed()).toBe(true);
  expect(trace.navigate).toHaveBeenCalledWith('#!/viewer');

  routePage = '/viewer';
  draw();
  const rail = root.querySelector('aside.pf-pytorch-overview--collapsed');
  expect(rail).not.toBeNull();
  const expandBtn = rail?.querySelector<HTMLButtonElement>(
    'button[aria-label="Expand overview"]',
  );
  expect(expandBtn).not.toBeNull();
  const sectionToolbar = rail?.querySelector(
    '[role="toolbar"][aria-label="Overview sections"]',
  );
  expect(sectionToolbar).not.toBeNull();
  const operatorsBtn = sectionToolbar?.querySelector<HTMLButtonElement>(
    'button[aria-label="Operators"]',
  );
  expect(operatorsBtn?.getAttribute('aria-pressed')).toBe('true');

  const summaryBtn = sectionToolbar?.querySelector<HTMLButtonElement>(
    'button[aria-label="Summary"]',
  );
  expect(summaryBtn?.getAttribute('aria-pressed')).toBe('false');
  summaryBtn?.click();
  expect(isOverviewCollapsed()).toBe(false);
  draw();
  expect(root.querySelector('aside.pf-pytorch-overview--collapsed')).toBeNull();
  setOverviewCollapsed(false);
  resetNavigationForTesting();
});

test('PyTorch restored layout survives temporary bare initial-route redraws before opening split view', () => {
  resetNavigationForTesting();
  let routePage = '/pytorch';
  const trace = {
    engine: {engineId: 'pytorch-reloaded-1'},
    traceInfo: {cached: false, uuid: 'pytorch-uuid-1'},
    settings: {
      get: (id: string) =>
        id === 'splitSecondaryPages' ? {get: () => true} : undefined,
    },
    raf: {scheduleFullRedraw: vi.fn()},
    getCurrentRoute: () => ({page: routePage, subpage: '', args: {}}),
    navigate: vi.fn(),
  } as unknown as Trace;

  const state = traceState(trace);
  state.write('pytorch.layout.route', '/pytorch/operators');
  state.write('pytorch.layout.collapsed', true);

  restoreLayout(trace);
  expect(isOverviewCollapsed()).toBe(true);
  expect(overviewRoute(trace)).toBe('/pytorch/operators');

  for (let i = 0; i < 3; i++) {
    expect(overviewSubpage(trace, '')).toBe('/operators');
    saveLayout(trace);
    expect(overviewRoute(trace)).toBe('/pytorch/operators');
    expect(state.read('pytorch.layout.route')).toBe('/pytorch/operators');
  }

  routePage = '/viewer';
  expect(overviewSubpage(trace, '')).toBe('/operators');
  saveLayout(trace);
  expect(state.read('pytorch.layout.route')).toBe('/pytorch/operators');
  expect(isOverviewCollapsed()).toBe(true);

  navigate(trace, '/pytorch/summary');
  expect(overviewRoute(trace)).toBe('/pytorch/summary');
  expect(overviewSubpage(trace, '')).toBe('/summary');
  expect(isOverviewCollapsed()).toBe(false);
  resetNavigationForTesting();
});

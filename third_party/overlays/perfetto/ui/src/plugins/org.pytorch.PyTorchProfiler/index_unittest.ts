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
import {EvtSource} from '../../base/events';
import {Duration, Time} from '../../base/time';
import {AgentprofEmbedder} from '../../core/embedder/agentprof_embedder';
import {resolveActiveOverview} from '../../core/embedder/agentprof_topbar';
import type {Trace} from '../../public/trace';
import PyTorchProfilerPlugin, {PYTORCH_OVERVIEW_COMMAND} from './index';
import {resetNavigationForTesting} from './navigation';
import * as overviewData from './overview_data';

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
  resetNavigationForTesting();
});

afterEach(() => {
  m.render(root, []);
  root.remove();
  vi.restoreAllMocks();
});

test('AgentprofEmbedder keeps Agent Profiler branding and enables PyTorch and GPU plugins', () => {
  const embedder = new AgentprofEmbedder();
  expect(embedder.branding.appTitle).toBe('Agent Profiler');
  expect(embedder.defaultPlugins).toContain('dev.agentprof.Agentprof');
  expect(embedder.defaultPlugins).toContain('org.pytorch.PyTorchProfiler');
  expect(embedder.defaultPlugins).toContain('dev.perfetto.Gpu');
  expect(embedder.defaultPlugins).toContain('dev.perfetto.GpuByProcess');
});

test('onTraceLoad skips registration when no PyTorch spans exist', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpans').mockResolvedValue([]);
  const registerPage = vi.fn();
  const registerCommand = vi.fn();
  const suggest = vi.fn();
  const trace = {
    pages: {registerPage},
    commands: {registerCommand},
    sidebar: {addMenuItem: vi.fn()},
    engine: {engineId: 'empty-trace'},
    getCurrentRoute: () => ({page: '/viewer', args: {}}),
    initialPage: {suggest},
    traceInfo: {traceTitle: 'agent.pftrace'},
    navigate: vi.fn(),
  } as unknown as Trace;

  await new PyTorchProfilerPlugin().onTraceLoad(trace);

  expect(registerPage).not.toHaveBeenCalled();
  expect(registerCommand).not.toHaveBeenCalled();
  expect(suggest).not.toHaveBeenCalled();
});

test('onTraceLoad skips registration when span discovery fails', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpans').mockRejectedValue(
    new Error('Query unavailable'),
  );
  const registerPage = vi.fn();
  const registerCommand = vi.fn();
  const suggest = vi.fn();
  const trace = {
    pages: {registerPage},
    commands: {registerCommand},
    sidebar: {addMenuItem: vi.fn()},
    engine: {engineId: 'error-trace'},
    getCurrentRoute: () => ({page: '/viewer', args: {}}),
    initialPage: {suggest},
    traceInfo: {traceTitle: 'trace.pftrace'},
    navigate: vi.fn(),
  } as unknown as Trace;

  await expect(
    new PyTorchProfilerPlugin().onTraceLoad(trace),
  ).resolves.toBeUndefined();
  expect(registerPage).not.toHaveBeenCalled();
  expect(registerCommand).not.toHaveBeenCalled();
  expect(suggest).not.toHaveBeenCalled();
});

test('onTraceLoad registers PyTorch overview and suggests /pytorch below AgentProf priority', async () => {
  vi.spyOn(overviewData, 'loadProfilerSpans').mockResolvedValue([
    {
      id: 1,
      ts: Time.fromRaw(1000n),
      duration: Duration.fromRaw(5000n),
      name: 'Profile',
      upid: 1,
    },
  ]);
  vi.spyOn(overviewData, 'loadProfilerSpanData').mockResolvedValue({
    span: {
      id: 1,
      ts: Time.fromRaw(1000n),
      duration: Duration.fromRaw(5000n),
      name: 'Profile',
      upid: 1,
    },
    timing: {markers: [], intervals: []},
    laneCount: 0,
    operatorCalls: 1,
    threadCount: 1,
    inputCalls: 0,
    pythonCalls: 0,
    operators: [],
    memory: [],
    tensorInputs: [],
    functions: [],
    context: {pid: 100, processName: 'python', ranks: []},
    deviceWork: 0,
    acceleratorDevices: [],
    acceleratorApis: [],
    kernelCount: 0,
    kernelTime: Duration.fromRaw(0n),
    deviceEnd: Time.fromRaw(6000n),
    kernels: [],
  });
  const registerPage = vi.fn();
  const registerCommand = vi.fn();
  const suggest = vi.fn();
  const navigate = vi.fn();
  const onTraceReady = new EvtSource<void>();
  const trace = {
    pages: {registerPage},
    commands: {registerCommand},
    sidebar: {addMenuItem: vi.fn()},
    engine: {engineId: 'pytorch-trace'},
    getCurrentRoute: () => ({page: '/pytorch', args: {}}),
    initialPage: {suggest},
    onTraceReady,
    traceInfo: {traceTitle: 'training.pftrace'},
    navigate,
  } as unknown as Trace;

  await new PyTorchProfilerPlugin().onTraceLoad(trace);

  // The page must not open while other plugins can still suggest a start page.
  expect(suggest).toHaveBeenCalledWith('/pytorch', 90);
  expect(registerPage).not.toHaveBeenCalled();
  await onTraceReady.notify();

  expect(registerPage).toHaveBeenCalledWith({
    route: '/pytorch',
    render: expect.any(Function),
  });
  const page = registerPage.mock.calls[0]?.[0];
  m.render(root, page.render());
  expect(root.querySelector('h1')).toBeNull();
  expect(
    root.querySelector('label[for="pytorch-profiler-span"]')?.textContent,
  ).toBe('Profile');
  expect(root.textContent).toContain('training.pftrace');

  const command = registerCommand.mock.calls[0]?.[0];
  expect(command.id).toBe(PYTORCH_OVERVIEW_COMMAND);
  command.callback();
  expect(navigate).toHaveBeenCalledWith('#!/pytorch');
});

test('resolveActiveOverview picks AgentProf or PyTorch overview cleanly', () => {
  const makeTrace = (commands: ReadonlyArray<string>) =>
    ({
      commands: {hasCommand: (id: string) => commands.includes(id)},
    }) as unknown as Trace;

  expect(
    resolveActiveOverview(
      makeTrace(['dev.agentprof.Agentprof.OpenOverview']),
      '/agentprof',
    )?.route,
  ).toBe('/agentprof');
  expect(
    resolveActiveOverview(
      makeTrace([PYTORCH_OVERVIEW_COMMAND]),
      '/pytorch',
    )?.route,
  ).toBe('/pytorch');
  expect(
    resolveActiveOverview(
      makeTrace(['dev.agentprof.Agentprof.OpenOverview', PYTORCH_OVERVIEW_COMMAND]),
      '/viewer',
    )?.route,
  ).toBe('/agentprof');
  expect(
    resolveActiveOverview(
      makeTrace(['dev.agentprof.Agentprof.OpenOverview', PYTORCH_OVERVIEW_COMMAND]),
      '/pytorch',
    )?.route,
  ).toBe('/pytorch');
  expect(resolveActiveOverview(makeTrace([]), '/viewer')).toBeUndefined();
});

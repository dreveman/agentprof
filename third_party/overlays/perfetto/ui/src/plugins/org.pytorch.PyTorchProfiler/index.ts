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
import {AppImpl} from '../../core/app_impl';
import {cacheTrace} from '../../core/cache_manager';
import {enableSplitViewByDefault} from '../../core/embedder/agentprof_split_view';
import {saveViewsWithTrace} from '../../core/embedder/agentprof_trace_state';
import {tarFileListToBlob} from '../../core/trace_stream';
import type {PerfettoPlugin} from '../../public/plugin';
import type {Trace} from '../../public/trace';
import IntellettoPlugin from '../dev.perfetto.Intelletto';
import {registerPyTorchIntellettoTools} from './intelletto_tools';
import {
  closeSecondaryPane,
  navigate,
  restoreLayout,
  setLoadTimingsLabel,
  setLoadTimingsVisible,
  setOverviewCollapsed,
} from './navigation';
import {PyTorchOverview} from './overview';
import {
  loadProfilerSpans,
  prioritizeTraceFiles,
  type ProfilerSpan,
} from './overview_data';
import {PYTORCH_SQL_PACKAGE} from './sql_package';

export {PyTorchOverview, type ProfilerSpan};
export {pendingProfilerSpanSteps, preloadProfilerSpan} from './overview';

export const PYTORCH_OVERVIEW_COMMAND = 'org.pytorch.PyTorchProfiler.OpenOverview';

export default class implements PerfettoPlugin {
  private loadedSpans: ReadonlyArray<ProfilerSpan> = [];

  get spans(): ReadonlyArray<ProfilerSpan> {
    return this.loadedSpans;
  }

  static readonly id = 'org.pytorch.PyTorchProfiler';
  static readonly description =
    'Workload overview for PyTorch profiler traces.';
  static readonly dependencies = [IntellettoPlugin];

  static onActivate(): void {
    try {
      AppImpl.instance.addSqlPackages([PYTORCH_SQL_PACKAGE]);
      enableSplitViewByDefault(AppImpl.instance.settings);
    } catch {
      // Minimal unit-test harnesses may invoke onActivate without AppImpl.
    }
  }

  async onTraceLoad(trace: Trace): Promise<void> {
    let spans: ReadonlyArray<ProfilerSpan>;
    try {
      spans = await loadProfilerSpans(trace.engine);
    } catch {
      return;
    }
    if (spans.length === 0) return;
    this.loadedSpans = spans;

    saveViewsWithTrace(trace);
    restoreLayout(trace);
    setLoadTimingsVisible(false);
    setLoadTimingsLabel(undefined);
    const rawSource = (
      trace.traceInfo as {
        source?: {type?: string; files?: ReadonlyArray<File>};
        uuid?: string;
      }
    ).source;
    const traceUuid = (trace.traceInfo as {uuid?: string}).uuid;
    if (
      rawSource?.type === 'MULTIPLE_FILES' &&
      rawSource.files &&
      rawSource.files.length > 0 &&
      traceUuid
    ) {
      const traceFiles = rawSource.files.filter(
        (f) =>
          f.name !== 'merge_manifest.json' &&
          f.name !== 'perfetto_manifest.json',
      );
      const orderedFiles = prioritizeTraceFiles(
        traceFiles.length > 0 ? traceFiles : rawSource.files,
        (f) => f.name,
        (f) => f.size,
      );
      const names = orderedFiles.map(
        (f) => f.name.split(/[/\\]/).pop() ?? f.name,
      );
      void tarFileListToBlob(rawSource.files)
        .then((blob) => blob.arrayBuffer())
        .then((buffer) =>
          cacheTrace(
            {
              type: 'ARRAY_BUFFER',
              buffer,
              title: names[0] ?? 'Merged recording',
              fileName: names.join('\n'),
            },
            traceUuid,
          ),
        )
        .catch(() => undefined);
    }

    // The overview starts its queries when it opens. Plugins load one at a time,
    // and one that loads later may suggest a better start page, so don't let
    // this page open before the start page is known.
    trace.onTraceReady.addListener(() => {
      trace.pages.registerPage({
        route: '/pytorch',
        render: (subpage) => m(PyTorchOverview, {trace, spans, subpage}),
      });
      m.redraw();
    });
    trace.commands.registerCommand({
      id: PYTORCH_OVERVIEW_COMMAND,
      name: 'Open PyTorch Profiler overview',
      callback: () => {
        setOverviewCollapsed(false);
        closeSecondaryPane(trace);
      },
    });
    trace.sidebar.addMenuItem({
      section: 'current_trace',
      text: 'PyTorch Overview',
      href: '#!/pytorch',
      action: () => {
        setOverviewCollapsed(false);
        navigate(trace, '/pytorch');
      },
      icon: 'dashboard',
      sortOrder: 0.1,
    });
    // Suggest /pytorch below AgentProf's 100 so pure PyTorch traces open
    // PyTorch Overview while hybrid agent+PyTorch traces keep AgentProf first.
    trace.initialPage.suggest('/pytorch', 90);
    try {
      const intelletto = trace.plugins?.getPlugin?.(IntellettoPlugin);
      if (intelletto !== undefined) {
        registerPyTorchIntellettoTools(intelletto, trace);
      }
    } catch {
      // Ignore when IntellettoPlugin is not active in test/minimal environments.
    }
    m.redraw();
  }
}

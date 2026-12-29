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
import {createTraceHosts} from '../../core/embedder/agentprof_view_host';
import {isFlag, viewState} from '../../core/embedder/agentprof_view_state';
import type {Trace} from '../../public/trace';

const OVERVIEW_BASE = '/pytorch';
const SPLIT_VIEWPORT_MIN_WIDTH = 721;

let lastOverviewEngineId: string | undefined;
let lastOverviewRoute = OVERVIEW_BASE;
let secondaryPaneWasOpen = false;
let restoredRoutePending = false;
let overviewCollapsed = false;
let loadTimingsVisible = false;
let loadTimingsLabel: string | undefined;

export function isOverviewCollapsed(): boolean {
  return overviewCollapsed;
}

export function setOverviewCollapsed(collapsed: boolean): void {
  overviewCollapsed = collapsed;
}

export function isLoadTimingsVisible(): boolean {
  return loadTimingsVisible;
}

export function setLoadTimingsVisible(visible: boolean): void {
  loadTimingsVisible = visible;
}

export function getLoadTimingsLabel(): string | undefined {
  return loadTimingsLabel;
}

export function setLoadTimingsLabel(label: string | undefined): void {
  loadTimingsLabel = label;
}

export function isWideSplitViewport(): boolean {
  return (
    typeof window === 'undefined' ||
    (window.innerWidth || 1024) >= SPLIT_VIEWPORT_MIN_WIDTH
  );
}

export function isSplitSecondaryEnabled(settings?: {
  get<T>(id: string): {get(): T} | undefined;
}): boolean {
  return settings?.get<boolean>('splitSecondaryPages')?.get() ?? true;
}

export function traceHref(trace: Trace | undefined, route: string): string {
  if (trace === undefined) return '#!' + route;
  const example = trace.getCurrentRoute?.()?.args?.agentprof_example;
  if (example) return '#!' + route + '?agentprof_example=' + encodeURIComponent(example);
  const key =
    trace.getCurrentRoute?.()?.args?.local_cache_key ||
    (trace.traceInfo.cached ? trace.traceInfo.uuid : undefined);
  return (
    '#!' + route + (key ? '?local_cache_key=' + encodeURIComponent(key) : '')
  );
}

export function overviewRoute(trace?: Trace): string {
  if (trace && trace.engine.engineId === lastOverviewEngineId) {
    return lastOverviewRoute;
  }
  return OVERVIEW_BASE;
}

// The page of the overview, and whether it's collapsed, while another page is
// open next to it.
function savedLayout(trace: Trace) {
  const state = viewState(traceHost(trace), 'pytorch.layout');
  return {
    route: state.value('route', isOverviewRoute, OVERVIEW_BASE),
    collapsed: state.value('collapsed', isFlag, false),
  };
}

const isOverviewRoute = (value: unknown): value is string =>
  typeof value === 'string' && /^\/pytorch(\/[\w:-]+)*$/.test(value);

/** Remembers the layout for UI state files. */
export function saveLayout(trace: Trace): void {
  const {route, collapsed} = savedLayout(trace);
  route.set(overviewRoute(trace));
  collapsed.set(overviewCollapsed);
}

/** Starts a trace with its saved layout, or an open overview. */
export function restoreLayout(trace: Trace): void {
  const {route, collapsed} = savedLayout(trace);
  overviewCollapsed = collapsed.get();
  lastOverviewEngineId = trace.engine.engineId;
  lastOverviewRoute = route.get();
  restoredRoutePending = lastOverviewRoute !== OVERVIEW_BASE;
}

export function overviewSubpage(
  trace: Trace,
  routeSubpage?: string,
): string | undefined {
  const currentPage = trace.getCurrentRoute?.()?.page;
  const isSecondaryOpen =
    currentPage !== undefined && currentPage !== OVERVIEW_BASE;
  if (isSecondaryOpen) {
    secondaryPaneWasOpen = true;
    if (trace.engine.engineId === lastOverviewEngineId) {
      const sub = lastOverviewRoute.slice(OVERVIEW_BASE.length);
      return sub || undefined;
    }
    return undefined;
  }
  if (
    (secondaryPaneWasOpen || restoredRoutePending) &&
    !routeSubpage &&
    trace.engine.engineId === lastOverviewEngineId
  ) {
    // Keep restoredRoutePending across redraws on the temporary bare initial
    // route while trace load / state restore finishes navigating; explicit
    // navigation clears it. Opening a secondary pane doesn't, because a trace
    // that opens in a saved state can show one before the initial route.
    secondaryPaneWasOpen = false;
    const sub = lastOverviewRoute.slice(OVERVIEW_BASE.length);
    return sub || undefined;
  }
  secondaryPaneWasOpen = false;
  restoredRoutePending = false;
  if (routeSubpage !== undefined) {
    lastOverviewEngineId = trace.engine.engineId;
    lastOverviewRoute = `${OVERVIEW_BASE}${routeSubpage}`;
  }
  return routeSubpage;
}

export function closeSecondaryPane(trace: Trace): void {
  const currentPage = trace.getCurrentRoute?.()?.page;
  if (
    overviewCollapsed &&
    currentPage !== undefined &&
    currentPage !== '' &&
    currentPage !== '/' &&
    currentPage !== OVERVIEW_BASE &&
    currentPage !== '/viewer'
  ) {
    trace.navigate(traceHref(trace, '/viewer'));
    return;
  }
  overviewCollapsed = false;
  const target = overviewRoute(trace);
  trace.navigate(traceHref(trace, target));
}

export function navigate(trace: Trace, route: string): void {
  if (route === OVERVIEW_BASE || route.startsWith(`${OVERVIEW_BASE}/`)) {
    overviewCollapsed = false;
    restoredRoutePending = false;
    lastOverviewEngineId = trace.engine.engineId;
    lastOverviewRoute = route;
    const currentPage = trace.getCurrentRoute?.()?.page;
    const splitEnabled = isSplitSecondaryEnabled(trace.settings);
    const isWideViewport = isWideSplitViewport();
    if (
      splitEnabled &&
      isWideViewport &&
      currentPage !== undefined &&
      currentPage !== OVERVIEW_BASE &&
      currentPage !== '/'
    ) {
      trace.raf?.scheduleFullRedraw?.();
      m.redraw();
      return;
    }
  }
  trace.navigate(traceHref(trace, route));
}

/** The host of the profiler views for an open trace. */
export const traceHost = createTraceHosts(navigate);

export function resetNavigationForTesting(): void {
  lastOverviewEngineId = undefined;
  lastOverviewRoute = OVERVIEW_BASE;
  secondaryPaneWasOpen = false;
  restoredRoutePending = false;
  overviewCollapsed = false;
  loadTimingsVisible = false;
  loadTimingsLabel = undefined;
}

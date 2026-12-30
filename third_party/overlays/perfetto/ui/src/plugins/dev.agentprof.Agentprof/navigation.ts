// SPDX-License-Identifier: Apache-2.0
import {createTraceHosts} from '../../core/embedder/agentprof_view_host';
import {isFlag, viewState} from '../../core/embedder/agentprof_view_state';
import type {Trace} from '../../public/trace';

const OVERVIEW_BASE = '/agentprof';
const SPLIT_VIEWPORT_MIN_WIDTH = 721;

let exampleEngineId: string | undefined;
let exampleRouteId = '1';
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

export function isSplitSecondaryEnabled(
  settings?: {get<T>(id: string): {get(): T} | undefined},
): boolean {
  return settings?.get<boolean>('splitSecondaryPages')?.get() ?? true;
}

export function markExample(trace: Trace, routeId = '1'): void {
  exampleEngineId = trace.engine.engineId;
  exampleRouteId = routeId;
}

/** `state` is the name of a bundled UI state, which the link restores. */
export function exampleHref(route: string, routeId: string, state?: string): string {
  return '#!' + route + '?agentprof_example=' + encodeURIComponent(routeId) +
    (state === undefined ? '' : '&example_state=' + encodeURIComponent(state));
}

export function traceHref(trace: Trace | undefined, route: string): string {
  if (trace === undefined) return '#!' + route;
  if (trace.engine.engineId === exampleEngineId) {
    return exampleHref(route, exampleRouteId);
  }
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
  const state = viewState(traceHost(trace), 'agentprof.layout');
  return {
    route: state.value('route', isOverviewRoute, OVERVIEW_BASE),
    collapsed: state.value('collapsed', isFlag, false),
  };
}

const isOverviewRoute = (value: unknown): value is string =>
  typeof value === 'string' && /^\/agentprof(\/[\w:-]+)*$/.test(value);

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
    // Switching tabs inside the left Overview pane while a secondary pane is
    // open keeps the secondary pane open on wide split viewports.
    if (
      route.startsWith(`${OVERVIEW_BASE}/`) &&
      isSplitSecondaryEnabled(trace.settings) &&
      isWideSplitViewport() &&
      currentPage !== undefined &&
      currentPage !== OVERVIEW_BASE &&
      currentPage !== '/'
    ) {
      trace.raf?.scheduleFullRedraw?.();
      return;
    }
  }
  trace.navigate(traceHref(trace, route));
}

/** The host of the profiler views for an open trace. */
export const traceHost = createTraceHosts(navigate);

export function navigateHome(app: {navigate(uri: string): void}): void {
  if (typeof window !== 'undefined') {
    const hasCacheKey = window.location.hash.includes('local_cache_key=');
    const hasDriveParams =
      window.location.search.includes('state=') ||
      window.location.search.includes('drive_client=') ||
      window.location.search.includes('drive_key=');
    if (hasCacheKey || hasDriveParams) {
      const url = new URL(window.location.href);
      for (const name of ['state', 'drive_client', 'drive_key']) {
        url.searchParams.delete(name);
      }
      if (hasCacheKey) url.hash = '#!/';
      window.history.replaceState(null, '', url.toString());
    }
  }
  app.navigate('#!/');
}

export function resetNavigationForTesting(): void {
  exampleEngineId = undefined;
  exampleRouteId = '1';
  lastOverviewEngineId = undefined;
  lastOverviewRoute = OVERVIEW_BASE;
  secondaryPaneWasOpen = false;
  restoredRoutePending = false;
  overviewCollapsed = false;
  loadTimingsVisible = false;
  loadTimingsLabel = undefined;
}

// SPDX-License-Identifier: Apache-2.0
// Keeps the state of the UI when the page is reloaded. Perfetto opens the trace
// again from its cache, but in its first state.
import {AppImpl} from '../app_impl';
import {traceHref} from '../../plugins/dev.agentprof.Agentprof/navigation';
import type {Trace} from '../../public/trace';
import {deserializeAppStatePhase2} from '../state_serialization';
import type {TraceImpl} from '../trace_impl';
import {
  captureUiState,
  hasPage,
  parseUiState,
  restoreOpenTrace,
  type UiState,
} from './agentprof_ui_state';

// The browser keeps this for the tab only, and forgets it when the tab closes.
const KEY = 'agentprof-ui-state';

let reloaded: UiState | undefined;

/** Saves the state when the page goes away. Reads it after a reload, unless
 * the page is a link that has a state of its own. */
export function keepUiStateOnReload(linkHasState: boolean): void {
  const text = window.sessionStorage?.getItem(KEY);
  window.sessionStorage?.removeItem(KEY);
  const [navigation] = performance.getEntriesByType(
    'navigation',
  ) as PerformanceNavigationTiming[];
  if (text && navigation?.type === 'reload' && !linkHasState) {
    const state = parseUiState(text);
    reloaded = state.ok ? state.value : undefined;
  }
  window.addEventListener('pagehide', () => {
    const {trace, isLoadingTrace} = AppImpl.instance;
    if (trace === undefined || isLoadingTrace) return;
    try {
      window.sessionStorage.setItem(KEY, captureUiState(trace));
    } catch {
      // Storage is full or turned off. The trace opens in its first state.
    }
  });
}

/** Gives a trace the state it had before the page was reloaded. Call this
 * before plugins read their state; calling it again does nothing. */
export function restoreAfterReload(trace: Trace): void {
  const state = reloaded;
  reloaded = undefined;
  if (state === undefined) return;
  const opened = trace as TraceImpl;
  if (opened.traceInfo.uuid !== state.trace.id) return;
  for (const {id, state: values} of state.perfetto.store ?? []) {
    opened.setStorageState(id, values ?? {});
  }
  trace.onTraceReady.addListener(() => void restoreWhenOpen(state));
}

async function restoreWhenOpen(state: UiState): Promise<void> {
  // Other plugins may still arrange their tracks now.
  while (AppImpl.instance.isLoadingTrace) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const {trace} = AppImpl.instance;
  if (trace?.traceInfo.uuid !== state.trace.id) return;
  if (state.page !== undefined && hasPage(trace, state.page)) {
    trace.navigate(traceHref(trace, state.page));
  }
  deserializeAppStatePhase2(state.perfetto, trace);
  await restoreOpenTrace(trace, state);
}

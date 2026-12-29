// SPDX-License-Identifier: Apache-2.0
// What the profiler views need from the page that shows them. The UI answers
// from the open trace; an evidence report answers from the data saved in it.
import type {time} from '../../base/time';
import type {Trace} from '../../public/trace';
import type {QueryResult} from '../../trace_processor/query_result';
import {type StateStore, traceState} from './agentprof_view_state';

export interface TimelineTarget {
  /** The event to select, by its ID in `table` ('slice' by default). */
  readonly id?: number;
  readonly table?: string;
  /** The time range to zoom to. */
  readonly start?: time;
  readonly end?: time;
  readonly margin?: number;
}

/** The part of the trace engine that views and loaders use. */
export interface QueryEngine {
  query(sql: string): Promise<QueryResult>;
}

export interface ViewHost {
  readonly engine: QueryEngine;
  /** True when the trace is open: it has a timeline, and queries can run again.
   * A report has neither. */
  readonly live: boolean;
  /** True when a report can open the UI in another tab to show an event. */
  readonly linked?: boolean;
  /** Keeps what the user did to views, for UI state files. Views use it with
   * viewState(). Without it, each view keeps its own state. */
  readonly state?: StateStore;
  /** Shows an event or a time range in the timeline. A report that isn't linked
   * copies the event's ID. */
  open(target: TimelineTarget): void;
  /** Opens another page of the profiler, such as '/pytorch/functions'. */
  openPage(route: string): void;
}

/** Tooltip of a link to an event. */
export function eventLinkTitle(host: ViewHost, what: string): string {
  return host.live
    ? `Open ${what} in timeline`
    : host.linked
      ? `Open ${what} in Agent Profiler`
      : `Copy the event ID of ${what}`;
}

/** Icon of a link to an event. */
export function eventLinkIcon(host: ViewHost): string {
  return host.live || host.linked ? 'open_in_new' : 'tag';
}

/** Creates the function that returns the host for a trace, one per trace. */
export function createTraceHosts(
  navigate: (trace: Trace, route: string) => void,
): (trace: Trace) => ViewHost {
  const hosts = new WeakMap<Trace, ViewHost>();
  return (trace) => {
    let host = hosts.get(trace);
    if (host === undefined) {
      host = {
        engine: trace.engine,
        live: true,
        state: traceState(trace),
        open: ({id, table = 'slice', start, end, margin = 0.1}) => {
          if (start !== undefined && end !== undefined) {
            trace.timeline.panSpanIntoView(start, end, {align: 'zoom', margin});
          }
          navigate(trace, '/viewer');
          if (id !== undefined) {
            trace.selection.selectSqlEvent(table, id, {
              scrollToSelection: true,
            });
          }
        },
        openPage: (route) => navigate(trace, route),
      };
      hosts.set(trace, host);
    }
    return host;
  };
}

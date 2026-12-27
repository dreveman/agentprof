// SPDX-License-Identifier: Apache-2.0
import {z} from 'zod';
import type {Trace} from '../../public/trace';
import {restoreAfterReload} from './agentprof_reload';
import {setTraceState} from './agentprof_view_state';

/** Keeps the state of our views with the trace, in the part of Perfetto's saved
 * state that belongs to plugins. Call this before drawing views of the trace. */
export function saveViewsWithTrace(trace: Trace): void {
  const storage = trace.registerStorage?.<Readonly<Record<string, unknown>>>({
    id: 'dev.agentprof.Views',
    schema: z.record(z.string(), z.unknown()),
    defaultValue: {},
  });
  // Minimal traces in tests can't save anything.
  if (storage === undefined) return;
  restoreAfterReload(trace);
  setTraceState(trace, {
    read: (key) => storage.get()[key],
    write: (key, value) => {
      const {[key]: _, ...others} = storage.get();
      const values = value === undefined ? others : {...others, [key]: value};
      // Sorted, so that the same state always gives the same file.
      storage.set(Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1))));
    },
    keys: () => Object.keys(storage.get()),
  });
}

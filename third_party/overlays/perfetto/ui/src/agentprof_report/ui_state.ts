// SPDX-License-Identifier: Apache-2.0
// What links to the UI need from the trace and from saved UI states, while a
// report is made.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {parseUiState} from '../core/embedder/agentprof_ui_state';
import type {QueryEngine} from '../core/embedder/agentprof_view_host';

/** The ID that the UI has for the trace: that of its only part, or a hash. */
export async function readRecordingId(engine: QueryEngine): Promise<string> {
  const rows = await engine.query('INCLUDE PERFETTO MODULE dev.agentprof.recording; SELECT trace_id FROM dev_agentprof_trace_ids');
  const ids: string[] = [];
  for (const it = rows.iter({}); it.valid(); it.next()) ids.push(String(it.get('trace_id')));
  return ids.length === 1 ? ids[0]! : createHash('sha1').update(ids.sort().join(';')).digest('hex');
}

interface RawState {
  scroll?: {overview?: unknown};
  perfetto: {notes?: unknown[]; store?: {id: string; state?: Record<string, unknown>}[]};
}

export interface LinkedState {
  /** The text of the state file, for the UI. */
  readonly text: string;
  /** The event that it selects. */
  readonly event?: number;
  /** What the report doesn't include, as phrases for a list. */
  readonly omitted: readonly string[];
}

/** Reads a saved UI state, and checks that a link to it will work. */
export async function readLinkedState(
  file: string,
  name: string,
  recordingId: string,
  engine: QueryEngine,
  includeContent: boolean,
): Promise<LinkedState> {
  if (!existsSync(file)) throw new Error(`UI state file not found: ${name}`);
  const text = readFileSync(file, 'utf8');
  const state = parseUiState(text);
  if (!state.ok) throw new Error(`${name}: ${state.error}`);
  const {trace, selectedEvent} = state.value;
  if (trace.id !== recordingId) {
    throw new Error(`${name} was saved for another recording${trace.title ? `, “${trace.title}”` : ''}.`);
  }
  if (selectedEvent !== undefined) {
    const {id, ts} = selectedEvent;
    const rows = await engine.query(`INCLUDE PERFETTO MODULE dev.agentprof.recording; SELECT ts FROM dev_agentprof_events WHERE id = ${id}`);
    if (rows.numRows() === 0 || String(rows.iter({}).get('ts')) !== ts) {
      throw new Error(`${name} selects event ${id}, which isn't the same event in this recording. Save the view again.`);
    }
  }

  // Readers don't see this text in the report, so don't pass it on silently.
  const raw = JSON.parse(text) as RawState;
  const omitted: string[] = [];
  if (!includeContent) {
    const omit = (what: string, present: boolean, remove: () => void) => {
      if (!present) return;
      remove();
      omitted.push(what);
    };
    const {perfetto, scroll} = raw;
    omit('notes', (perfetto.notes?.length ?? 0) > 0, () => {perfetto.notes = [];});
    // The place in the overview is saved as the text of a row, which can be a prompt.
    omit('scroll position of the overview', scroll?.overview !== undefined, () => {delete scroll!.overview;});
    const views = perfetto.store?.flatMap(({state: values = {}}) =>
      Object.keys(values).filter((key) => /\.custom\./.test(key)).map((key) => () => {delete values[key];})) ?? [];
    omit('custom tabs', views.length > 0, () => views.forEach((remove) => remove()));
  }
  return {text: JSON.stringify(raw), event: selectedEvent?.id, omitted};
}

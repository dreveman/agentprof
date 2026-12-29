// SPDX-License-Identifier: Apache-2.0
// Saves the state of the UI for a trace in a file, and opens it again.
//
// The file holds Perfetto's own saved state (track groups, pins, zoom, notes,
// workspaces, and what plugins keep with trace.registerStorage), the open page,
// and the selected event. It doesn't say where the trace is, so the same file
// works for a local file, a bundled example, or a shared trace.

import {z} from 'zod';
import {errResult, okResult, type Result} from '../../base/result';
import type {AppImpl} from '../app_impl';
import {Router} from '../router';
import {
  JsonSerialize,
  parseAppState,
  serializeAppState,
} from '../state_serialization';
import type {SerializedAppState} from '../state_serialization_schema';
import type {TraceImpl} from '../trace_impl';
import {captureScroll, restoreScroll, SCROLL_SCHEMA} from './agentprof_scroll';

const FORMAT = 'agentprof-ui-state';
/** Raise this only for changes that older versions of the UI can't read. */
const VERSION = 1;
const MAX_FILE_CHARS = 16 * 1024 * 1024;
// Larger traces are streamed instead of copied into memory. Perfetto doesn't
// cache streamed traces for reloads.
const MAX_BUFFER_BYTES = 1024 * 1024 * 1024;

const OVERVIEW_COMMANDS: Record<string, string> = {
  agentprof: 'dev.agentprof.Agentprof.OpenOverview',
  pytorch: 'org.pytorch.PyTorchProfiler.OpenOverview',
};
/** Pages that every open trace has. */
export const TRACE_PAGES: ReadonlyArray<string> = [
  'viewer',
  'query',
  'explore',
  'info',
];

const zTime = z.string().regex(/^-?\d{1,19}$/);

const UI_STATE_SCHEMA = z.object({
  format: z.literal(FORMAT),
  version: z.number().int().positive(),
  trace: z.object({id: z.string(), title: z.string().optional()}),
  page: z
    .string()
    .regex(/^(\/[\w:-]+)+$/)
    .optional(),
  // The event's time tells whether these IDs still mean the same event. They can
  // change when the recording is made again or Trace Processor is updated.
  selectedEvent: z
    .object({
      track: z.string(),
      id: z.number().int(),
      ts: zTime,
      dur: zTime.optional(),
      detailsPanel: z.unknown().optional(),
    })
    .optional(),
  scroll: SCROLL_SCHEMA.optional(),
  // Perfetto checks this part itself.
  perfetto: z.unknown(),
});

type UiStateFile = z.infer<typeof UI_STATE_SCHEMA>;

export interface UiState extends Omit<UiStateFile, 'perfetto'> {
  readonly perfetto: SerializedAppState;
}

/** Reads a state file. The error is a sentence to show to the user. */
export function parseUiState(input: unknown): Result<UiState> {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > MAX_FILE_CHARS) {
      return errResult('The UI state file is too large.');
    }
    try {
      data = JSON.parse(input);
    } catch {
      return errResult('This is not a UI state file, or it is damaged.');
    }
  }
  const header = z
    .object({format: z.literal(FORMAT), version: z.number()})
    .safeParse(data);
  if (!header.success) {
    return errResult('This is not a UI state file, or it is damaged.');
  }
  if (header.data.version > VERSION) {
    return errResult(
      'The UI state was saved by a newer version of Agent Profiler.',
    );
  }
  const file = UI_STATE_SCHEMA.safeParse(data);
  const perfetto = file.success
    ? parseAppState(file.data.perfetto)
    : undefined;
  if (!file.success || !perfetto?.ok) {
    return errResult('The UI state file is damaged.');
  }
  return okResult({...file.data, perfetto: perfetto.value});
}

/** Reads a state file that can be of any size. */
export async function readUiState(file: Blob): Promise<Result<UiState>> {
  // Every character takes at least a byte.
  return file.size > 4 * MAX_FILE_CHARS
    ? errResult('The UI state file is too large.')
    : parseUiState(await file.text());
}

/** The current state of the UI for a trace, as the text of a state file. */
export function captureUiState(trace: TraceImpl): string {
  const perfetto = serializeAppState(trace);
  const {page, subpage} = Router.getCurrentRoute();
  const selection = trace.selection.selection;
  let selectedEvent: UiStateFile['selectedEvent'];
  if (selection.kind === 'track_event') {
    const {trackUri, eventId, ts, dur} = selection;
    selectedEvent = {
      track: trackUri,
      id: eventId,
      ts: String(ts),
      dur: dur === undefined ? undefined : String(dur),
      detailsPanel: perfetto.selection.find((s) => s.kind === 'TRACK_EVENT')
        ?.detailsPanel,
    };
  }
  const file: UiStateFile = {
    format: FORMAT,
    version: VERSION,
    trace: {
      id: trace.traceInfo.uuid,
      title: trace.traceInfo.traceTitle || undefined,
    },
    page: page === '' || page === '/' ? undefined : page + subpage,
    selectedEvent,
    scroll: captureScroll(),
    perfetto: {
      ...perfetto,
      selection: perfetto.selection.filter((s) => s.kind !== 'TRACK_EVENT'),
    },
  };
  return JSON.stringify(JSON.parse(JsonSerialize(file)), null, 2) + '\n';
}

/**
 * Opens a trace in a saved state. `open` opens the trace; it's called again
 * without a state if the state turns out to be for another trace.
 * Returns what could not be restored, as phrases to show in a list.
 */
export async function openWithUiState(
  state: UiState,
  open: (perfetto?: SerializedAppState) => Promise<TraceImpl>,
  navigate: (trace: TraceImpl, route: string) => void,
): Promise<string[]> {
  // The overview reads its page when it opens, before loading ends.
  if (state.page !== undefined) {
    const args = window.location.hash.split('?')[1];
    window.history.replaceState(
      null,
      '',
      `#!${state.page}${args === undefined ? '' : `?${args}`}`,
    );
  }
  const trace = await open(state.perfetto);
  if (trace.traceInfo.uuid !== state.trace.id) {
    await open();
    return ['everything, because the UI state was saved for another trace'];
  }
  const missing: string[] = [];
  if (state.page !== undefined) {
    if (hasPage(trace, state.page)) {
      navigate(trace, state.page);
    } else {
      missing.push('the open page');
    }
  }
  if (!(await restoreOpenTrace(trace, state))) {
    missing.push('the selected event');
  }
  return [...missing, ...missingPerfettoState(trace, state.perfetto)];
}

/** Restores what Perfetto doesn't, once the trace is open. Returns whether the
 * selected event was found. */
export async function restoreOpenTrace(
  trace: TraceImpl,
  state: UiState,
): Promise<boolean> {
  const found = await restoreSelectedEvent(trace, state);
  restoreScroll(state.scroll);
  return found;
}

/** Whether the trace has the page of a saved state. */
export function hasPage(trace: TraceImpl, route: string): boolean {
  const page = route.split('/')[1] ?? '';
  const command = OVERVIEW_COMMANDS[page];
  return command === undefined
    ? TRACE_PAGES.includes(page)
    : trace.commands.hasCommand(command);
}

/** Finds an event by its ID, if that still means the same event: the ID can
 * change when the recording is made again or Trace Processor is updated. */
export async function findEvent(
  trace: TraceImpl,
  event: {
    readonly track?: string;
    readonly table?: string;
    readonly id: number;
    readonly ts: string;
    readonly dur?: string;
  },
): Promise<{trackUri: string; eventId: number} | undefined> {
  const isSame = async (trackUri: string, eventId: number) => {
    const details = await trace.tracks
      .getTrack(trackUri)
      ?.renderer.getSelectionDetails?.(eventId)
      .catch(() => undefined);
    return (
      details !== undefined &&
      String(details.ts) === event.ts &&
      (event.dur === undefined || String(details.dur) === event.dur)
    );
  };
  const {track, table = 'slice', id} = event;
  if (track !== undefined && (await isSame(track, id))) {
    return {trackUri: track, eventId: id};
  }
  // The event may be on a track with another ID now.
  const found = await trace.selection.resolveSqlEvent(table, id);
  return found !== undefined && (await isSame(found.trackUri, found.eventId))
    ? found
    : undefined;
}

async function restoreSelectedEvent(
  trace: TraceImpl,
  state: UiState,
): Promise<boolean> {
  const event = state.selectedEvent;
  if (event === undefined) return true;
  const found = await findEvent(trace, event);
  if (found === undefined) return false;
  const {trackUri: track, eventId: id} = found;
  trace.selection.deserialize({
    kind: 'TRACK_EVENT',
    trackKey: track,
    eventId: String(id),
    detailsPanel: event.detailsPanel,
  });
  // Keep the saved zoom, and don't open groups that were closed.
  const node = trace.currentWorkspace.getTrackByUri(track);
  if (node !== undefined && node.findClosestVisibleAncestor() === node) {
    if (Router.getCurrentRoute().page === '/viewer') {
      trace.scrollTo({track: {uri: track, expandGroup: false}});
    } else {
      // scrollTo would leave the page that was saved. This way the timeline
      // scrolls to the event once it's opened.
      trace.tracks.scrollToTrackNodeId = node.id;
    }
  }
  return true;
}

// Compares the state after opening with the saved one.
function missingPerfettoState(
  trace: TraceImpl,
  saved: SerializedAppState,
): string[] {
  const now = serializeAppState(trace);
  const lost = (
    before: ReadonlyArray<unknown> | undefined,
    after: ReadonlyArray<unknown> | undefined,
  ) => {
    const found = new Set((after ?? []).map((item) => JSON.stringify(item)));
    return (before ?? []).filter((item) => !found.has(JSON.stringify(item)))
      .length;
  };
  const missing: string[] = [];
  const count = (n: number, what: string) => {
    if (n > 0) missing.push(`${n} ${what}${n === 1 ? '' : 's'}`);
  };
  count(
    lost(saved.expandedTrackGroups, now.expandedTrackGroups),
    'expanded track group',
  );
  count(lost(saved.pinnedTracks, now.pinnedTracks), 'pinned track');
  count(
    lost(
      saved.notes.map((note) => note.id),
      now.notes.map((note) => note.id),
    ),
    'note',
  );
  count(
    lost(
      saved.workspaces?.map((workspace) => workspace.id),
      now.workspaces?.map((workspace) => workspace.id),
    ),
    'workspace',
  );
  const area = saved.selection.find((s) => s.kind === 'AREA');
  if (
    area?.kind === 'AREA' &&
    area.trackUris.some((uri) => trace.tracks.getTrack(uri) === undefined)
  ) {
    missing.push('part of the selected area');
  }
  return missing;
}

/** Opens the current trace again, in a saved state. */
export async function reopenWithUiState(
  app: AppImpl,
  state: UiState,
  navigate: (trace: TraceImpl, route: string) => void,
): Promise<string[]> {
  const current = app.trace;
  if (current === undefined) throw new Error('Open the trace first.');
  if (current.traceInfo.uuid !== state.trace.id) {
    const title = state.trace.title;
    throw new Error(
      `The UI state was saved for another trace${title ? `, “${title}”` : ''}.`,
    );
  }
  const {source, traceTitle} = current.traceInfo;
  const title = traceTitle || 'trace';
  const fileName =
    source.type === 'ARRAY_BUFFER' && source.fileName !== undefined
      ? source.fileName
      : title;
  const file = await current.getTraceFile();
  return openWithUiState(
    state,
    (perfetto) => openBlob(app, file, title, perfetto, fileName),
    navigate,
  );
}

/** Opens a trace that is in memory or on disk, optionally in a saved state. */
export async function openBlob(
  app: AppImpl,
  file: Blob,
  title: string,
  perfetto?: SerializedAppState,
  fileName = title,
): Promise<TraceImpl> {
  return file.size <= MAX_BUFFER_BYTES
    ? app.openTraceFromBuffer(
        {buffer: await file.arrayBuffer(), title, fileName},
        perfetto,
      )
    : app.openTraceFromStream(
        blobStream(file),
        {title, getTraceFile: async () => file},
        perfetto,
      );
}

function blobStream(blob: Blob) {
  const CHUNK_BYTES = 32 * 1024 * 1024;
  let offset = 0;
  return {
    readChunk: async () => {
      const chunk = blob.slice(offset, offset + CHUNK_BYTES);
      offset += chunk.size;
      return {
        data: new Uint8Array(await chunk.arrayBuffer()),
        eof: offset >= blob.size,
        bytesRead: offset,
        bytesTotal: blob.size,
      };
    },
  };
}


// SPDX-License-Identifier: Apache-2.0
// Shows what a link in an evidence report asks for: the report opened this tab,
// and posts what to show. The recording comes from this tab, from the browser's
// cache, from the bundled examples, from Google Drive if the report has a copy
// there, or from a file that the user chooses.
import m from 'mithril';
import type {Result} from '../../base/result';
import {Time} from '../../base/time';
import {AppImpl} from '../../core/app_impl';
import {tryGetTrace} from '../../core/cache_manager';
import {
  parseReportMessage,
  reportAnswer,
  type ShowRequest,
} from '../../core/embedder/agentprof_report_message';
import {
  findEvent,
  openBlob,
  openWithUiState,
  parseUiState,
  reopenWithUiState,
  type UiState,
} from '../../core/embedder/agentprof_ui_state';
import type {SerializedAppState} from '../../core/state_serialization_schema';
import type {TraceImpl} from '../../core/trace_impl';
import {alertModal, closeModal, promptModal} from '../../widgets/modal';
import {downloadRecording} from './drive_open';
import {type DriveSettings, parseDriveLink} from './drive_project';
import {traceHost} from './navigation';
import {openRoute, pickFile, showMissingUiState} from './ui_state_commands';

const DIALOG = 'AgentprofReportLink';

type Open = (perfetto?: SerializedAppState) => Promise<TraceImpl>;

/** Listens for links in reports. `findExample` returns how to open an example.
 * Without `drive`, recordings are not opened from Google Drive. */
export function registerReportLinks(
  findExample: (name: string) => Open | undefined,
  drive?: DriveSettings,
): void {
  let last: string | undefined;
  let next: Result<ShowRequest> | undefined;
  let busy = false;
  window.addEventListener('message', ({data, source}: MessageEvent) => {
    // Only the page that opened this tab. Its origin says nothing, because
    // reports are files.
    if (source === null || source !== window.opener) return;
    const message = parseReportMessage(data);
    if (message === undefined) return;
    (source as Window).postMessage(reportAnswer(message.id), '*');
    if (message.id === last) return;
    last = message.id;
    next = message.request;
    // The user went back to the report and followed another link.
    closeModal(DIALOG);
    if (!busy) void showAll();
  });

  // One at a time. Of the links followed in the meantime, only the last counts.
  const showAll = async () => {
    busy = true;
    while (next !== undefined) {
      const request = next;
      next = undefined;
      try {
        if (!request.ok) throw new Error(request.error);
        await show(request.value, findExample, drive);
      } catch (error) {
        void alertModal({
          key: DIALOG,
          title: 'Could not show what the report links to',
          content: m('p', error instanceof Error ? error.message : String(error)),
        });
      }
    }
    busy = false;
  };
}

class OtherRecording extends Error {}

async function show(
  request: ShowRequest,
  findExample: (name: string) => Open | undefined,
  drive: DriveSettings | undefined,
): Promise<void> {
  const app = AppImpl.instance;
  while (app.isLoadingTrace) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const {recording} = request;
  const state = readState(request);
  if (app.trace?.traceInfo.uuid === recording.id) {
    if (state !== undefined) {
      showMissingUiState(await reopenWithUiState(app, state, openRoute));
    }
  } else if (!(await openRecording(recording, state, findExample, drive))) {
    return;
  }
  const {trace} = app;
  if (trace === undefined) return;
  if (request.event !== undefined) {
    const {table, id, ts, dur} = request.event;
    const event = {table, id, ts: String(ts), dur: dur?.toString()};
    if ((await findEvent(trace, event)) === undefined) {
      throw new Error(
        `The recording is open, but event ${id} is not the one in the report. The report may have been made with another version of Agent Profiler.`,
      );
    }
    traceHost(trace).open({table, id});
  } else if (request.range !== undefined) {
    const {start, end} = request.range;
    traceHost(trace).open({start: Time.fromRaw(start), end: Time.fromRaw(end)});
  }
}

function readState({state: text, recording}: ShowRequest): UiState | undefined {
  if (text === undefined) return undefined;
  const state = parseUiState(text);
  if (!state.ok) throw new Error(state.error);
  if (state.value.trace.id !== recording.id) {
    throw new Error('The link in the report is for another recording.');
  }
  return state.value;
}

/** Opens a recording that isn't open. Returns false if the user cancels. */
async function openRecording(
  {id, file: fileName, example, drive: driveSearch}: ShowRequest['recording'],
  state: UiState | undefined,
  findExample: (name: string) => Open | undefined,
  drive: DriveSettings | undefined,
): Promise<boolean> {
  const app = AppImpl.instance;
  const openChecked = async (open: Open) => {
    // Forget where the recording that is open now came from.
    window.history.replaceState(null, '', '#!/');
    const checked: Open = async (perfetto) => {
      const trace = await open(perfetto);
      if (trace.traceInfo.uuid !== id) throw new OtherRecording();
      return trace;
    };
    if (state === undefined) await checked();
    else showMissingUiState(await openWithUiState(state, checked, openRoute));
  };

  const cached = await tryGetTrace(id);
  if (cached !== undefined) {
    await openChecked((perfetto) => app.openTraceFromBuffer(cached, perfetto));
    return true;
  }
  const openExample = example === undefined ? undefined : findExample(example);
  if (openExample !== undefined) {
    try {
      await openChecked(openExample);
      return true;
    } catch (error) {
      // The example has changed since. The user may still have the old one.
      if (!(error instanceof OtherRecording)) throw error;
    }
  }

  let problem: string | undefined;
  const link = driveSearch === undefined ? undefined : parseDriveLink(driveSearch);
  if (link !== undefined && drive !== undefined) {
    try {
      const open = await downloadRecording(link, drive);
      if (open !== undefined) {
        await openChecked(open);
        return true;
      }
    } catch (error) {
      // The user may have the file.
      problem = `It could not be opened from Google Drive. ${
        error instanceof OtherRecording ? 'The file there is another recording.'
          : error instanceof Error ? error.message : String(error)}`;
    }
  }

  let other: File | undefined;
  for (;;) {
    const file = await askForFile(fileName, problem);
    if (file === undefined) {
      // Don't leave another recording open in the state of this one.
      if (other !== undefined && state !== undefined) await openBlob(app, other, other.name);
      return false;
    }
    other = undefined;
    try {
      await openChecked((perfetto) => openBlob(app, file, file.name, perfetto));
      return true;
    } catch (error) {
      if (error instanceof OtherRecording) {
        other = file;
        problem = `“${file.name}” is another recording.`;
      } else {
        problem = `“${file.name}” could not be opened.`;
      }
    }
  }
}

async function askForFile(
  name: string,
  problem: string | undefined,
): Promise<File | undefined> {
  for (;;) {
    const answer = await promptModal({
      key: DIALOG,
      title: 'Choose the recording',
      content: [
        problem !== undefined && m('p', problem),
        m('p', 'To see this part of the report, choose the recording that it was made from: ', m('strong', name)),
        m('p', 'The file stays on this device.'),
      ],
      buttons: [
        {text: 'Choose file', value: 'choose', primary: true},
        {text: 'Cancel', value: 'cancel'},
      ],
    });
    if (answer !== 'choose') return undefined;
    const file = await pickFile();
    if (file !== undefined) return file;
  }
}

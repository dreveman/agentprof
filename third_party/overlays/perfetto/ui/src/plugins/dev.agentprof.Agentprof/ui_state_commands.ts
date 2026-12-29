// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {download} from '../../base/download_utils';
import {AppImpl} from '../../core/app_impl';
import {
  captureUiState,
  parseUiState,
  readUiState,
  reopenWithUiState,
} from '../../core/embedder/agentprof_ui_state';
import type {TraceImpl} from '../../core/trace_impl';
import type {Trace} from '../../public/trace';
import {showModal} from '../../widgets/modal';
import type {IntellettoToolRegistrar} from '../dev.perfetto.Intelletto';
import {traceHref} from './navigation';

export const SAVE_UI_STATE_COMMAND = 'dev.agentprof.SaveUiState';
export const OPEN_UI_STATE_COMMAND = 'dev.agentprof.OpenUiState';

/** Commands to save the state of the UI in a file, and to open such a file.
 * Scripts can pass arguments to do both without a download or a file dialog. */
export function registerUiStateCommands(trace: Trace): void {
  trace.commands.registerCommand({
    id: SAVE_UI_STATE_COMMAND,
    name: 'Agent Profiler: Save UI state',
    // Returns the file's text. Pass false to skip the download.
    callback: async (save: unknown) => {
      const current = AppImpl.instance.trace;
      if (current === undefined) return undefined;
      const content = captureUiState(current);
      if (save !== false) {
        const title = current.traceInfo.traceTitle || 'trace';
        await download({
          content,
          fileName: `${title}.ui-state.json`,
          mimeType: 'application/json',
        });
      }
      return content;
    },
  });
  trace.commands.registerCommand({
    id: OPEN_UI_STATE_COMMAND,
    name: 'Agent Profiler: Open UI state',
    // Takes the file's text, or asks for a file. Returns what was not restored.
    callback: async (content: unknown) => {
      const file = typeof content === 'string' ? undefined : await pickFile('.json,application/json');
      if (typeof content !== 'string' && file === undefined) return undefined;
      const state = file ? await readUiState(file) : parseUiState(content);
      if (!state.ok) {
        showUiStateError(state.error);
        return [state.error];
      }
      try {
        const missing = await reopenWithUiState(
          AppImpl.instance,
          state.value,
          openRoute,
        );
        showMissingUiState(missing);
        return missing;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showUiStateError(message);
        return [message];
      }
    },
  });
}

/** Lets agents save the state, in the UI's assistant and through WebMCP. */
export function registerUiStateTool(registrar: IntellettoToolRegistrar): void {
  registrar.registerTool({
    name: 'save_ui_state',
    description:
      'Save what the UI shows now: the page, open rows, the selected event, ' +
      'track groups, zoom, pins and notes. Returns the text of a UI state ' +
      'file. Write it to a .json file unchanged. "Open UI state" opens it ' +
      'again, and evidence reports can link to it.',
    mutating: false,
    shape: {},
    callback: async () => {
      const {trace} = AppImpl.instance;
      return trace === undefined ? 'No recording is open.' : captureUiState(trace);
    },
  });
}

export function openRoute(trace: TraceImpl, route: string): void {
  trace.navigate(traceHref(trace, route));
}

export function showUiStateError(message: string): void {
  showModal({
    title: 'Could not open the UI state',
    content: m('p', message),
    buttons: [{text: 'OK', primary: true}],
  });
}

export function showMissingUiState(missing: ReadonlyArray<string>): void {
  if (missing.length === 0) return;
  showModal({
    title: 'Some of the UI state could not be restored',
    content: m(
      'div',
      m('p', 'The trace is open, but this is missing:'),
      m(
        'ul',
        missing.map((item) => m('li', item)),
      ),
    ),
    buttons: [{text: 'OK', primary: true}],
  });
}

/** Shows the browser's file dialog. `accept` limits the files in it. */
export function pickFile(accept = ''): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0]);
    input.oncancel = () => resolve(undefined);
    input.click();
  });
}

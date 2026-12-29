// SPDX-License-Identifier: Apache-2.0
// Opens a trace from Google Drive, with the UI state that was saved next to it.
import m from 'mithril';
import {errResult, okResult, type Result} from '../../base/result';
import {AppImpl} from '../../core/app_impl';
import {
  openBlob,
  openWithUiState,
  readUiState,
} from '../../core/embedder/agentprof_ui_state';
import type {SerializedAppState} from '../../core/state_serialization_schema';
import type {TraceImpl} from '../../core/trace_impl';
import {alertModal, closeModal, promptModal, showModal} from '../../widgets/modal';
import {
  type Access,
  driveRequest,
  GoogleDrive,
  type GoogleError,
  readCachedToken,
  signInProblem,
} from './drive_google';
import {
  type DriveFile,
  type DriveLink,
  driveLink,
  type DriveProject,
  type DriveSettings,
  projectNumber,
} from './drive_project';
import {rememberDriveFile} from './drive_share';
import {
  extractReportDriveLink,
  extractReportTitle,
  isEvidenceReportHtml,
  MAX_REPORT_BYTES,
  openEvidenceReport,
} from './report_viewer';
import {openRoute, showMissingUiState} from './ui_state_commands';

const BUSY = 'AgentprofDriveBusy';

/** Says why something didn't work, in a dialog. */
class Stopped extends Error {}

/** Opens a link. The user is asked before anything goes to Google. */
export async function openDriveLink(
  link: DriveLink,
  settings: DriveSettings,
): Promise<void> {
  await tellProblems(async () => {
    const resolved = await readLink(link, settings);
    if (resolved !== undefined) await openAnswers(resolved.answers, resolved.project);
  });
}

/**
 * Downloads only the recording of a link, for a caller that knows how to show
 * it. Returns how to open it, or undefined if the user cancels. Fails with a
 * sentence to show to the user.
 */
export async function downloadRecording(
  {trace, project}: DriveLink,
  settings: DriveSettings,
): Promise<((perfetto?: SerializedAppState) => Promise<TraceImpl>) | undefined> {
  try {
    const resolved = await readLink({trace, project}, settings);
    const [recording] = resolved?.answers ?? [];
    if (recording === undefined) return undefined;
    if (!recording.ok) throw new Stopped(recording.error.message);
    return (perfetto) => openDownload(recording.value, perfetto);
  } finally {
    closeModal(BUSY);
  }
}

/** Reads the files of a link. Returns undefined if the user cancels. */
async function readLink(
  link: DriveLink,
  settings: DriveSettings,
): Promise<{readonly answers: Answer[]; readonly project: DriveProject} | undefined> {
  const project = link.project ?? (await settings.project());
  if (project === undefined) {
    throw new Stopped(
      'This link needs a Google Cloud project. Set one up first with the command “Agent Profiler: Set up Google Drive”.',
    );
  }
  if (!(await settings.isAccepted(project))) {
    if (!(await askToUse(project))) return undefined;
    settings.accept(project);
  }
  const files = link.state ? [link.trace, link.state] : [link.trace];

  // Files that anyone with the link can open need no Google account.
  const access: Access = {apiKey: project.apiKey};
  busy('Opening from Google Drive…');
  const answers = await readAll(access, files);
  if (answers.every(({ok}) => ok)) return {answers, project};

  // Reuse a recently cached token before loading Google's scripts or opening a popup.
  const cachedToken = readCachedToken(project.clientId);
  let reusableToken: string | undefined;
  let initialAnswers: Answer[] | undefined;
  if (cachedToken !== undefined) {
    const cachedAnswers = await readAll({token: cachedToken}, files);
    if (cachedAnswers.every(({ok}) => ok)) {
      return {answers: cachedAnswers, project};
    }
    if (!cachedAnswers.some(isUnauthorized)) {
      reusableToken = cachedToken;
      initialAnswers = cachedAnswers;
    }
  }

  busy('Connecting to Google Drive…');
  const drive = await GoogleDrive.load(project).catch(() => {
    throw new Stopped(
      'Google’s scripts could not be loaded. A content blocker or the network may stop them.',
    );
  });
  const token =
    reusableToken ??
    (await signIn(drive, {force: cachedToken !== undefined}));
  if (token === undefined) return undefined;
  busy('Opening from Google Drive…');
  return {
    answers: await readWithPicker(drive, token, files, initialAnswers),
    project,
  };
}

/** Lets the user choose a trace (with optional UI state) or evidence report in Drive. */
export async function browseDrive(drive: GoogleDrive): Promise<void> {
  await tellProblems(async () => {
    // This runs right after a click, so sign-in can open its window.
    let signedIn = await drive.signIn();
    if (!signedIn.ok) throw new Stopped(signInProblem(signedIn.error));
    let token = signedIn.value;
    let picked: DriveFile[] | undefined;
    try {
      picked = await drive.pick(token);
    } catch (error) {
      drive.clearCachedToken();
      throw error;
    }
    if (picked === undefined) return;
    if (picked.length > 2) {
      throw new Stopped('Select one recording (with optional UI state), or one evidence report.');
    }
    busy('Opening from Google Drive…');
    let answers = await readAll({token}, picked);
    if (answers.some(isUnauthorized)) {
      const refreshed = await signIn(drive, {force: true});
      if (refreshed === undefined) return;
      token = refreshed;
      busy('Opening from Google Drive…');
      answers = await readAll({token}, picked);
    }
    // A UI state is a small JSON file. Which one it is doesn't matter.
    const isState = await Promise.all(
      answers.map(async (answer) => answer.ok && (await answer.value.content.slice(0, 2_000).text()).includes('"agentprof-ui-state"')),
    );
    const order = [isState.indexOf(false), isState.indexOf(true)];
    const files = order.filter((index) => index >= 0);
    if (order[0] === -1 || files.length !== picked.length) {
      throw new Stopped('Select one recording (with optional UI state), or one evidence report.');
    }
    await openAnswers(files.map((index) => answers[index]!), drive.project);
  });
}

interface Download {
  readonly file: DriveFile;
  /** Read without signing in. */
  readonly isPublic: boolean;
  readonly content: Blob;
  readonly name?: string;
}
type Answer = Result<Download, GoogleError>;

async function tellProblems(action: () => Promise<void>): Promise<void> {
  try {
    await action();
    closeModal(BUSY);
  } catch (error) {
    await alertModal({
      key: BUSY,
      title: 'Could not open from Google Drive',
      content: m('p', error instanceof Error ? error.message : String(error)),
    });
  }
}

function busy(text: string): void {
  void showModal({
    key: BUSY,
    title: text,
    icon: 'add_to_drive',
    content: m('p', 'Large recordings take a while.'),
    buttons: [],
  });
}

async function askToUse(project: DriveProject): Promise<boolean> {
  const answer = await promptModal({
    key: 'AgentprofDriveAsk',
    title: 'Open from Google Drive?',
    content: m(
      '.ap-drive',
      m(
        'p',
        'This link opens a recording from Google Drive with Google Cloud project ',
        m('strong', projectNumber(project)),
        ', which belongs to whoever shared it.',
      ),
      m(
        'p',
        'If the recording isn’t public, Google asks you to sign in and to select its files. The project can’t see your other files.',
      ),
    ),
    buttons: [
      {text: 'Continue', value: 'continue', primary: true},
      {text: 'Cancel', value: 'cancel'},
    ],
  });
  return answer === 'continue';
}

/** Signs in. Asks for another click if the browser blocked Google's window. */
async function signIn(
  drive: GoogleDrive,
  options?: {readonly force?: boolean},
): Promise<string | undefined> {
  let signedIn = await drive.signIn(options);
  if (!signedIn.ok && signedIn.error.type === 'popup_blocked') {
    const answer = await promptModal({
      key: 'AgentprofDriveSignIn',
      title: 'Sign in to Google',
      content: m('p', 'You need to sign in to Google to open this recording.'),
      buttons: [
        {text: 'Sign in', value: 'signIn', primary: true},
        {text: 'Cancel', value: 'cancel'},
      ],
    });
    if (answer !== 'signIn') return undefined;
    signedIn = await drive.signIn(options);
  }
  if (!signedIn.ok) throw new Stopped(signInProblem(signedIn.error));
  return signedIn.value;
}

async function read(access: Access, file: DriveFile): Promise<Answer> {
  const get = (params: Readonly<Record<string, string>>) =>
    driveRequest(
      access,
      `/${file.id}`,
      {...params, supportsAllDrives: 'true'},
      {file},
    );
  const [answer, details] = await Promise.all([
    get({alt: 'media'}),
    get({fields: 'name'}),
  ]);
  if (!answer.ok) return answer;
  try {
    const content = await answer.value.blob();
    // The name is only a title. Do without it if Drive doesn't tell.
    const {name} = details.ok
      ? await details.value.json().catch(() => ({}))
      : {name: undefined};
    return okResult({
      file,
      isPublic: 'apiKey' in access,
      content,
      name: typeof name === 'string' ? name : undefined,
    });
  } catch {
    return errResult({message: 'The download from Google Drive stopped.'});
  }
}

const readAll = (access: Access, files: ReadonlyArray<DriveFile>) =>
  Promise.all(files.map((file) => read(access, file)));

/** Drive says "not found" for files that the user hasn't picked yet. */
const needsPicking = (answer: Answer) =>
  !answer.ok && (answer.error.status === 403 || answer.error.status === 404);

const isUnauthorized = (answer: Answer) =>
  !answer.ok && answer.error.status === 401;

/** Reads the files, and has the user pick those that need it. */
async function readWithPicker(
  drive: GoogleDrive,
  token: string,
  files: ReadonlyArray<DriveFile>,
  initialAnswers?: Answer[],
): Promise<Answer[]> {
  const answers = initialAnswers ?? (await readAll({token}, files));
  for (;;) {
    if (answers.some(isUnauthorized)) {
      const refreshed = await signIn(drive, {force: true});
      if (refreshed === undefined) {
        throw new Stopped('The recording was not opened, because Google sign-in was cancelled.');
      }
      token = refreshed;
      busy('Opening from Google Drive…');
      const retried = await readAll({token}, files);
      answers.splice(0, answers.length, ...retried);
      continue;
    }
    const missing = files.filter((_, i) => needsPicking(answers[i]!));
    if (missing.length === 0) return answers;
    const which =
      files.length === 1
        ? 'the recording'
        : missing.length === 2
          ? 'both files: the recording and its UI state'
          : missing[0] === files[0]
            ? 'the recording'
            : 'the UI state';
    const canSkip = missing.length === 1 && missing[0] !== files[0];
    const answer = await promptModal({
      key: 'AgentprofDrivePick',
      title: 'Select the files to open',
      content: m(
        '.ap-drive',
        m('p', `Google shows its file picker next. Select ${which}. Agent Profiler can read only the files that you select.`),
        m(
          'p',
          'If the picker is empty, the files may not be shared with this Google account. Otherwise, open ',
          missing.map(({id}, i) => [
            i > 0 && ' and ',
            m(
              'a',
              {
                href: `https://drive.google.com/file/d/${id}/view`,
                target: '_blank',
                rel: 'noopener',
              },
              missing.length > 1 ? `file ${i + 1}` : 'the file',
            ),
          ]),
          ' in Google Drive once, and try again.',
        ),
      ),
      buttons: [
        {text: 'Select files', value: 'pick', primary: true},
        ...(canSkip
          ? [{text: 'Open without the UI state', value: 'skip'} as const]
          : []),
        {text: 'Cancel', value: 'cancel'},
      ],
    });
    if (answer === 'skip') return answers;
    if (answer !== 'pick') throw new Stopped('The recording was not opened, because its files were not selected.');
    // After Cancel, show the advice about an empty picker again.
    if ((await drive.pick(token, missing)) === undefined) continue;
    busy('Opening from Google Drive…');
    for (const [i, file] of files.entries()) {
      if (needsPicking(answers[i]!)) answers[i] = await read({token}, file);
    }
  }
}

async function openDownload(
  {file, isPublic, content, name = 'Google Drive recording'}: Download,
  perfetto?: SerializedAppState,
): Promise<TraceImpl> {
  const trace = await openBlob(AppImpl.instance, content, name, perfetto);
  // Sharing it again needs no other upload.
  rememberDriveFile(trace.traceInfo.uuid, file, isPublic);
  return trace;
}

async function looksLikeHtml(file: Blob, name?: string): Promise<boolean> {
  if (name !== undefined && /\.html?$/i.test(name)) return true;
  if (file.type && /^text\/html\b/i.test(file.type)) return true;
  const head = (await file.slice(0, 512).text()).replace(/^\uFEFF/, '').trimStart();
  return /^<!doctype\s+html\b/i.test(head) || /^<html[\s>]/i.test(head);
}

async function openAnswers(
  [trace, savedState]: ReadonlyArray<Answer>,
  project?: DriveProject,
): Promise<void> {
  if (trace === undefined || !trace.ok) {
    throw new Stopped(trace?.error.message ?? 'The recording is missing.');
  }
  const {content: file, name, file: driveFile} = trace.value;
  if (await looksLikeHtml(file, name)) {
    if (savedState !== undefined) {
      throw new Stopped(
        'Select either a recording (with optional UI state) or a single evidence report.',
      );
    }
    if (file.size > MAX_REPORT_BYTES) {
      throw new Stopped(
        'This HTML file is too large to open as an evidence report.',
      );
    }
    const html = await file.text();
    if (!isEvidenceReportHtml(html)) {
      throw new Stopped(
        'This HTML file is not an Agent Profiler evidence report.',
      );
    }
    closeModal(BUSY);
    const fileName = name || 'evidence-report.html';
    openEvidenceReport(AppImpl.instance, {
      title: extractReportTitle(html, fileName),
      fileName,
      html,
      driveFile,
      driveLink: extractReportDriveLink(html),
      reportUrl: driveLink({trace: driveFile, project}),
    });
    return;
  }
  const open = (perfetto?: SerializedAppState) =>
    openDownload(trace.value, perfetto);
  closeModal(BUSY);
  const state = savedState?.ok
    ? await readUiState(savedState.value.content)
    : undefined;
  if (!state?.ok) {
    await open();
    if (savedState !== undefined) {
      showMissingUiState([
        `everything, because ${state ? state.error.replace(/^\w/, (c) => c.toLowerCase()).replace(/\.$/, '') : 'its file could not be opened'}`,
      ]);
    }
    return;
  }
  showMissingUiState(await openWithUiState(state.value, open, openRoute));
}

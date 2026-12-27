// SPDX-License-Identifier: Apache-2.0
// Copies a link that opens a trace as it looks now. The trace goes to the user's
// Google Drive once, and each link has a new file with the UI state.
import m from 'mithril';
import {AppImpl} from '../../core/app_impl';
import {captureUiState} from '../../core/embedder/agentprof_ui_state';
import type {TraceImpl} from '../../core/trace_impl';
import {Button, ButtonVariant} from '../../widgets/button';
import {Checkbox} from '../../widgets/checkbox';
import {CopyToClipboardButton} from '../../widgets/copy_to_clipboard_button';
import {closeModal, showModal} from '../../widgets/modal';
import {driveRequest, type GoogleDrive, signInProblem} from './drive_google';
import {type DriveFile, driveLink} from './drive_project';

const DIALOG = 'AgentprofDriveShare';
const STORAGE_KEY = 'agentprof-drive-files';
const MAX_REMEMBERED = 100;

// Which files in Drive are copies of which traces, so that a trace is uploaded
// only once. Kept in this browser. A trace can have two copies: one that anyone
// with the link can open, and one that isn't public. Otherwise a private link
// would lead to a public file, or a public link would open up a private one.
type Remembered = ReadonlyArray<readonly [copy: string, file: DriveFile]>;

const copyKey = (trace: string, isPublic: boolean) =>
  isPublic ? `${trace} public` : trace;

function remembered(): Remembered {
  try {
    const files = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(files) ? files : [];
  } catch {
    return [];
  }
}

export function rememberDriveFile(
  trace: string,
  {id, resourceKey}: DriveFile,
  isPublic: boolean,
): void {
  const key = copyKey(trace, isPublic);
  const others = remembered().filter(([copy]) => copy !== key);
  const files = [...others, [key, {id, resourceKey}]].slice(-MAX_REMEMBERED);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
  } catch {
    // The trace is uploaded again next time.
  }
}

interface Permission {
  readonly id: string;
  readonly type: 'user' | 'group' | 'domain' | 'anyone';
  readonly role: string;
  readonly emailAddress?: string;
  readonly domain?: string;
}

class Problem extends Error {}

/** One link: uploads what is missing, and gives both files the same readers. */
class Share {
  anyone = false;
  progress?: string;
  problem?: string;
  link?: string;
  files: DriveFile[] = [];
  private readonly abort = new AbortController();

  constructor(
    private readonly trace: TraceImpl,
    private readonly drive: GoogleDrive,
    // Taken before the dialog opens.
    private readonly state: string,
  ) {}

  cancel(): void {
    this.abort.abort();
  }

  private report(progress: string | undefined): void {
    this.progress = progress;
    m.redraw();
  }

  async start(): Promise<void> {
    this.problem = undefined;
    this.report('Signing in…');
    try {
      // Straight from the click, so that Google's window can open.
      const signedIn = await this.drive.signIn();
      if (!signedIn.ok) throw new Problem(signInProblem(signedIn.error));
      await this.upload(signedIn.value);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.problem = error instanceof Error ? error.message : String(error);
    } finally {
      this.report(undefined);
    }
  }

  private async upload(token: string): Promise<void> {
    const {uuid, traceTitle} = this.trace.traceInfo;
    const title = traceTitle || 'recording';
    let recording = await this.existing(token, uuid);
    const isNew = recording === undefined;
    if (recording === undefined) {
      const file = await this.trace.getTraceFile().catch(() => {
        throw new Problem('This recording can’t be read back to upload it.');
      });
      recording = await this.send(token, file, title, 'the recording');
      rememberDriveFile(uuid, recording, this.anyone);
    }
    const state = await this.send(
      token,
      new Blob([this.state], {type: 'application/json'}),
      `${title}.ui-state.json`,
      'the UI state',
      'application/json',
    );
    this.report('Setting who can open it…');
    if (this.anyone) {
      const reader = {type: 'anyone', role: 'reader'} as const;
      if (isNew) await this.allow(token, recording, reader);
      await this.allow(token, state, reader);
    } else if (!isNew) {
      await this.copyReaders(token, recording, state);
    }
    this.files = [recording, state];
    this.link = driveLink({
      trace: recording,
      state,
      project: this.drive.project,
    });
  }

  /** The copy in Drive, unless it was deleted or is no longer public. */
  private async existing(
    token: string,
    uuid: string,
  ): Promise<DriveFile | undefined> {
    const key = copyKey(uuid, this.anyone);
    const file = remembered().find(([copy]) => copy === key)?.[1];
    if (file === undefined) return undefined;
    const found = await driveRequest(
      this.anyone ? {apiKey: this.drive.project.apiKey} : {token},
      `/${file.id}`,
      {fields: 'name,trashed', supportsAllDrives: 'true'},
      {file, signal: this.abort.signal},
    );
    if (!found.ok) return undefined;
    const {trashed} = await found.value.json();
    return trashed === true ? undefined : file;
  }

  private async send(
    token: string,
    content: Blob,
    name: string,
    what: string,
    mimeType?: string,
  ): Promise<DriveFile> {
    this.report(`Uploading ${what}…`);
    const sent = await this.drive.client.uploadFile(
      token,
      content,
      'root',
      name,
      {
        mimeType,
        signal: this.abort.signal,
        onProgress: (done, total) =>
          this.report(
            `Uploading ${what}… ${Math.floor((100 * done) / Math.max(1, total))}%`,
          ),
      },
    );
    if (!sent.ok) {
      throw new Problem(`Could not upload ${what}. ${sent.error.cause ?? ''}`);
    }
    return sent.value;
  }

  private async allow(
    token: string,
    file: DriveFile,
    {type, role, emailAddress, domain}: Omit<Permission, 'id'>,
  ): Promise<void> {
    const named = type === 'user' || type === 'group';
    const answer = await driveRequest(
      {token},
      `/${file.id}/permissions`,
      {
        supportsAllDrives: 'true',
        // The recording's own invitation is enough.
        ...(named && {sendNotificationEmail: 'false'}),
      },
      {method: 'POST', file, body: {type, role, emailAddress, domain}},
    );
    if (!answer.ok) {
      throw new Problem(
        `The files are in your Drive, but could not be shared. ${answer.error.message}`,
      );
    }
  }

  /** Whoever can open the recording can open its new UI state. */
  private async copyReaders(token: string, from: DriveFile, to: DriveFile) {
    const answer = await driveRequest(
      {token},
      `/${from.id}/permissions`,
      {
        fields: 'permissions(id,type,role,emailAddress,domain)',
        supportsAllDrives: 'true',
      },
      {file: from},
    );
    // Only people who may share the recording can see who has access. Others
    // choose who can open their UI state themselves.
    if (!answer.ok) return;
    const {permissions = []}: {permissions?: Permission[]} =
      await answer.value.json();
    for (const permission of permissions) {
      if (permission.role === 'owner') continue;
      await this.allow(token, to, {...permission, role: 'reader'});
    }
  }

  /** Google's own dialog, for both files at once. */
  async chooseReaders(): Promise<void> {
    const signedIn = await this.drive.signIn();
    if (!signedIn.ok) {
      this.problem = signInProblem(signedIn.error);
      m.redraw();
      return;
    }
    closeModal(DIALOG);
    const dialog = new gapi.drive.share.ShareClient();
    dialog.setOAuthToken(signedIn.value);
    dialog.setItemIds(this.files.map(({id}) => id));
    dialog.showSettingsDialog();
  }
}

export function showShare(drive: GoogleDrive): void {
  const {trace} = AppImpl.instance;
  if (trace === undefined) return;
  const share = new Share(trace, drive, captureUiState(trace));
  void showModal({
    key: DIALOG,
    title: 'Share with Google Drive',
    icon: 'add_to_drive',
    onClose: () => share.cancel(),
    content: () => m('.ap-drive', shareContent(share)),
    buttons: [{text: 'Close'}],
  });
}

function shareContent(share: Share): m.Children {
  const {link, progress, problem} = share;
  if (link !== undefined) {
    return [
      m('p', 'This link opens the recording as you see it now.'),
      m(
        '.ap-drive__link',
        m('input', {
          'readonly': true,
          'value': link,
          'aria-label': 'Link',
          'onfocus': (event: Event) =>
            (event.target as HTMLInputElement).select(),
        }),
        m(CopyToClipboardButton, {
          textToCopy: link,
          label: 'Copy link',
          variant: ButtonVariant.Filled,
        }),
      ),
      !share.anyone && [
        m(
          'p',
          'Only people with access to both files in your Drive can open it.',
        ),
        m(Button, {
          label: 'Choose who can open it',
          icon: 'group_add',
          variant: ButtonVariant.Outlined,
          onclick: () => void share.chooseReaders(),
        }),
      ],
      problem && m('p', {role: 'alert'}, problem),
    ];
  }
  return [
    m(
      'p',
      'Uploads the recording and what you see now to your Google Drive, and gives you a link.',
    ),
    m(
      'p',
      m('strong', 'Check what is in the recording first. '),
      'It can contain prompts, replies, file paths and tool output.',
    ),
    m(Checkbox, {
      label: 'Anyone with the link can open it, without a Google account',
      checked: share.anyone,
      disabled: progress !== undefined,
      onchange: () => {
        share.anyone = !share.anyone;
      },
    }),
    problem && m('p', {role: 'alert'}, problem),
    m(Button, {
      label: problem ? 'Try again' : 'Upload and create link',
      icon: 'cloud_upload',
      variant: ButtonVariant.Filled,
      disabled: progress !== undefined,
      onclick: () => void share.start(),
    }),
    progress && m('p', {role: 'status'}, progress),
  ];
}

// SPDX-License-Identifier: Apache-2.0
// Google Drive with a user's own project. Signing in, uploading and the file
// picker come from Perfetto's Google Drive plugin, which can't be used as a
// whole because its project is fixed.
import {errResult, okResult, type Result} from '../../base/result';
import {
  DriveClient,
  isValidDriveId,
} from '../dev.perfetto.GoogleDrive/google/drive_client';
import {
  GoogleOAuthClient,
  type AuthError,
} from '../dev.perfetto.GoogleDrive/google/oauth_client';
import {projectNumber, type DriveProject} from './drive_project';

/** Covers only the files that the user opens or uploads with the UI. */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';

export interface DriveFile {
  readonly id: string;
  /** Some files need it when they are opened with a link. */
  readonly resourceKey?: string;
}

export interface GoogleError {
  readonly status?: number;
  /** Google's name for the problem, such as API_KEY_INVALID. */
  readonly reason?: string;
  readonly message: string;
}

/** Proof of access: a signed-in user, or only a project's API key, which is
 * enough for files that anyone with the link can open. */
export type Access = {readonly token: string} | {readonly apiKey: string};

export async function driveRequest(
  access: Access,
  path: string,
  params: Readonly<Record<string, string>> = {},
  init: {
    readonly file?: DriveFile;
    readonly method?: string;
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  } = {},
): Promise<Result<Response, GoogleError>> {
  const url = new URL(FILES_URL + path);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  const headers: Record<string, string> = {};
  if ('token' in access) headers['Authorization'] = `Bearer ${access.token}`;
  else url.searchParams.set('key', access.apiKey);
  if (init.file?.resourceKey !== undefined) {
    headers['X-Goog-Drive-Resource-Keys'] =
      `${init.file.id}/${init.file.resourceKey}`;
  }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      signal: init.signal,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return response.ok
      ? okResult(response)
      : errResult(await readError(response));
  } catch {
    return errResult({message: 'Google Drive could not be reached.'});
  }
}

async function readError(response: Response): Promise<GoogleError> {
  const {status} = response;
  const body = await response.json().catch(() => undefined);
  const error = body?.error;
  const reason = [...(error?.details ?? []), ...(error?.errors ?? [])]
    .map((detail: {reason?: unknown}) => detail?.reason)
    .find((reason) => typeof reason === 'string');
  return {
    status,
    reason,
    message:
      typeof error?.message === 'string'
        ? error.message
        : `Google Drive answered with HTTP ${status}.`,
  };
}

export function isDriveFile(file: DriveFile): boolean {
  return (
    isValidDriveId(file.id) &&
    (file.resourceKey === undefined || isValidDriveId(file.resourceKey))
  );
}

export class GoogleDrive {
  private constructor(
    readonly project: DriveProject,
    private readonly oauth: GoogleOAuthClient,
    readonly client: DriveClient,
  ) {}

  private static loaded = new Map<string, Promise<GoogleDrive>>();

  /** Loads Google's scripts. Nothing from Google is loaded before this. */
  static load(project: DriveProject): Promise<GoogleDrive> {
    const key = `${project.clientId} ${project.apiKey}`;
    let loading = GoogleDrive.loaded.get(key);
    if (loading === undefined) {
      loading = Promise.all([
        GoogleOAuthClient.create({clientId: project.clientId}),
        DriveClient.create({
          apiKey: project.apiKey,
          appId: projectNumber(project),
        }),
      ]).then(([oauth, client]) => new GoogleDrive(project, oauth, client));
      loading.catch(() => GoogleDrive.loaded.delete(key));
      GoogleDrive.loaded.set(key, loading);
    }
    return loading;
  }

  /** Signs in if needed. Call this straight from a click: it can open a
   * window, which browsers allow only then. */
  signIn(): Promise<Result<string, AuthError>> {
    return this.oauth.authenticate([SCOPE]);
  }
}

export function signInProblem(error: AuthError): string {
  switch (error.type) {
    case 'popup_blocked':
      return 'The browser blocked the Google sign-in window. Allow pop-ups for this page and try again.';
    case 'popup_closed':
      return 'The Google window was closed before sign-in finished.';
    case 'missing_scopes':
      return 'Agent Profiler was not allowed to use the files you choose.';
    case 'error':
      return `Google sign-in failed: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`;
  }
}

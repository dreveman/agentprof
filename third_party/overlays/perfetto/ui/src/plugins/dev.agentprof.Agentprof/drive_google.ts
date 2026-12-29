// SPDX-License-Identifier: Apache-2.0
// Google Drive with a user's own project. Signing in, uploading and the file
// picker come from Perfetto's Google Drive plugin, which can't be used as a
// whole because its project is fixed.
import {errResult, okResult, type Result} from '../../base/result';
import {DriveClient} from '../dev.perfetto.GoogleDrive/google/drive_client';
import {
  GoogleOAuthClient,
  type AuthError,
} from '../dev.perfetto.GoogleDrive/google/oauth_client';
import {projectNumber, type DriveFile, type DriveProject} from './drive_project';

/** Covers only the files that the user opens or uploads with the UI. */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const TOKEN_STORAGE_PREFIX = 'agentprof-drive-token:';
// Google access tokens expire after 60 minutes; keep a 10-minute safety buffer.
const TOKEN_TTL_MS = 50 * 60 * 1000;

interface StoredToken {
  readonly token: string;
  readonly expiresAtMs: number;
}

export function readCachedToken(clientId: string): string | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  const key = TOKEN_STORAGE_PREFIX + clientId;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<StoredToken>;
    if (
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.expiresAtMs === 'number' &&
      Date.now() < parsed.expiresAtMs
    ) {
      return parsed.token;
    }
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors or malformed entries.
  }
  return undefined;
}

export function saveCachedToken(
  clientId: string,
  token: string,
  ttlMs = TOKEN_TTL_MS,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entry: StoredToken = {token, expiresAtMs: Date.now() + ttlMs};
    localStorage.setItem(TOKEN_STORAGE_PREFIX + clientId, JSON.stringify(entry));
  } catch {
    // Storage full or disabled; fall back to in-memory caching only.
  }
}

export function clearCachedToken(clientId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(TOKEN_STORAGE_PREFIX + clientId);
  } catch {
    // Ignore storage errors.
  }
}

export function evictCachedToken(token: string): void {
  if (typeof localStorage !== 'undefined') {
    try {
      const toDelete: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(TOKEN_STORAGE_PREFIX)) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as Partial<StoredToken>;
          if (parsed.token === token) toDelete.push(key);
        } catch {
          toDelete.push(key);
        }
      }
      for (const key of toDelete) localStorage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
  }
  GoogleDrive.resetLoaded();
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
    if (response.ok) return okResult(response);
    if ('token' in access && response.status === 401) {
      evictCachedToken(access.token);
    }
    return errResult(await readError(response));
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

export class GoogleDrive {
  private constructor(
    readonly project: DriveProject,
    private oauth: GoogleOAuthClient,
    readonly client: DriveClient,
  ) {}

  private static loaded = new Map<string, Promise<GoogleDrive>>();

  static resetLoaded(): void {
    GoogleDrive.loaded.clear();
  }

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

  clearCachedToken(): void {
    clearCachedToken(this.project.clientId);
  }

  /** Signs in if needed, reusing a recently cached token across tabs/reloads.
   * Call this straight from a click when interactive sign-in may be required. */
  async signIn(
    options?: {readonly force?: boolean},
  ): Promise<Result<string, AuthError>> {
    if (!options?.force) {
      const cached = readCachedToken(this.project.clientId);
      if (cached !== undefined) return okResult(cached);
    } else {
      clearCachedToken(this.project.clientId);
      // Create a fresh OAuth client so any revoked in-memory token is bypassed.
      this.oauth = await GoogleOAuthClient.create({
        clientId: this.project.clientId,
      });
    }
    const result = await this.oauth.authenticate([SCOPE]);
    if (result.ok) saveCachedToken(this.project.clientId, result.value);
    return result;
  }

  /** Shows these files, or all files if there are none, in Google's picker.
   * The user has to pick a file before the UI may read it. Returns the files
   * that were picked, or undefined if the user cancelled. */
  pick(token: string, files: ReadonlyArray<DriveFile> = []) {
    return new Promise<DriveFile[] | undefined>((resolve, reject) => {
      const {picker} = google;
      const view = new picker.DocsView(picker.ViewId.DOCS);
      view.setMode(picker.DocsViewMode.LIST);
      if (files.length > 0) view.setFileIds(files.map(({id}) => id).join(','));
      const builder = new picker.PickerBuilder()
        .setAppId(projectNumber(this.project))
        .setDeveloperKey(this.project.apiKey)
        .setOAuthToken(token)
        .setOrigin(window.location.origin)
        .addView(view)
        .setCallback(({action, docs = []}) => {
          if (action === picker.Action.PICKED) resolve([...docs]);
          else if (action === picker.Action.CANCEL) resolve(undefined);
          else if (action === picker.Action.ERROR) {
            reject(new Error('Google’s file picker could not be shown. Is the Google Picker API on?'));
          }
        });
      // Perfetto declares only the parts of the picker that it uses.
      const {Feature} = picker as unknown as {
        readonly Feature: {readonly MULTISELECT_ENABLED: string};
      };
      if (files.length !== 1) {
        (builder as unknown as {enableFeature(feature: string): void}).enableFeature(Feature.MULTISELECT_ENABLED);
      }
      builder
        .setTitle(files.length > 1 ? `Select ${files.length} files to open them` : 'Select the file to open it')
        .build()
        .setVisible(true);
    });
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

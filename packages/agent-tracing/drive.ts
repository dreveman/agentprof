// SPDX-License-Identifier: Apache-2.0
// Shared Google Drive configuration, OAuth2 loopback login, and private trace
// upload helper used by all four harness plugins, the AI skill CLI, and
// evidence reports. Uses only built-in Node modules (Node 16.20.2+ compatible).
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {homedir} from 'node:os';
import {basename, dirname, join} from 'node:path';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEFAULT_UI_ORIGIN = 'https://ui.agentprof.dev';
const CLIENT_ID_RE = /^(\d{6,20})(-[a-z0-9]+)?\.apps\.googleusercontent\.com$/;
const API_KEY_RE = /^[\w-]{20,100}$/;

export interface DriveConfig {
  version: 1;
  /** Web OAuth client ID for ui.agentprof.dev. */
  webClientId?: string;
  /** HTTP-referrer-restricted API key for ui.agentprof.dev. */
  apiKey?: string;
  /** Origin of Agent Profiler UI (default: https://ui.agentprof.dev). */
  uiOrigin?: string;
  /** Desktop OAuth client ID in the same Google Cloud project. */
  desktopClientId?: string;
  /** Desktop OAuth client secret (required by Google's Desktop token endpoint). */
  desktopClientSecret?: string;
  /** OAuth2 refresh token scoped strictly to drive.file. */
  refreshToken?: string;
  /** Opt-in: automatically upload finished .pftrace recordings privately to Drive. */
  autoUpload?: boolean;
  /** Optional Google Drive folder ID for uploaded traces. */
  folderId?: string;
  /** Hide the harness startup suggestion when the user dismisses it. */
  dismissed?: boolean;
}

export interface DriveEndpoints {
  readonly authUrl?: string;
  readonly tokenUrl?: string;
  readonly uploadUrl?: string;
  readonly filesUrl?: string;
}

export interface UploadedDriveFile {
  readonly id: string;
  readonly name: string;
  readonly resourceKey?: string;
}

export interface AutoUploadResult {
  readonly skipped?: boolean;
  readonly uploaded: boolean;
  readonly fileId?: string;
  readonly resourceKey?: string;
  readonly link?: string;
  readonly warning?: string;
}

const DEFAULT_ENDPOINTS: Required<DriveEndpoints> = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files',
  filesUrl: 'https://www.googleapis.com/drive/v3/files',
};

export function driveProjectNumber(clientId: string | undefined): string | undefined {
  if (!clientId) return undefined;
  return CLIENT_ID_RE.exec(clientId.trim())?.[1];
}

export function validateWebClientId(clientId: string): string | undefined {
  return CLIENT_ID_RE.test(clientId.trim())
    ? undefined
    : 'Client ID should look like 123456789012-abc123.apps.googleusercontent.com.';
}

export function validateApiKey(apiKey: string): string | undefined {
  const trimmed = apiKey.trim();
  if (/^GOCSPX-/i.test(trimmed)) {
    return 'That looks like an OAuth client secret (GOCSPX-...), not a Google API key (AIza...). Copy the API key from APIs & Services → Credentials.';
  }
  return API_KEY_RE.test(trimmed)
    ? undefined
    : 'API key should start with AIza... (20 to 100 letters, digits, dashes, or underscores).';
}

export function normalizeUiOrigin(origin?: string): string {
  const raw = (origin ?? DEFAULT_UI_ORIGIN).trim();
  if (!raw) return DEFAULT_UI_ORIGIN;
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`UI origin must use http or https: ${raw}`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function driveConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.AGENTPROF_DRIVE_CONFIG?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, 'agentprof', 'drive.json');
  const home = env.HOME?.trim() || homedir();
  return join(home, '.config', 'agentprof', 'drive.json');
}

export function readDriveConfig(env: NodeJS.ProcessEnv = process.env): DriveConfig {
  const file = driveConfigPath(env);
  if (!existsSync(file)) return {version: 1};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {version: 1};
    const obj = parsed as Record<string, unknown>;
    const str = (key: string) => (typeof obj[key] === 'string' && obj[key].trim() ? obj[key].trim() : undefined);
    const bool = (key: string) => (typeof obj[key] === 'boolean' ? obj[key] : undefined);
    return {
      version: 1,
      webClientId: str('webClientId'),
      apiKey: str('apiKey'),
      uiOrigin: str('uiOrigin'),
      desktopClientId: str('desktopClientId'),
      desktopClientSecret: str('desktopClientSecret'),
      refreshToken: str('refreshToken'),
      autoUpload: bool('autoUpload'),
      folderId: str('folderId'),
      dismissed: bool('dismissed'),
    };
  } catch {
    return {version: 1};
  }
}

export function writeDriveConfig(config: DriveConfig, env: NodeJS.ProcessEnv = process.env): string {
  const file = driveConfigPath(env);
  const dir = dirname(file);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const clean: Record<string, unknown> = {version: 1};
  for (const [key, value] of Object.entries(config)) {
    if (key !== 'version' && value !== undefined) clean[key] = value;
  }
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, {force: true});
  }
  return file;
}

export function dismissDriveSetup(env: NodeJS.ProcessEnv = process.env): string {
  const current = readDriveConfig(env);
  return writeDriveConfig({...current, dismissed: true}, env);
}

export function isDriveConfigured(config: DriveConfig): boolean {
  return Boolean(
    (config.webClientId && CLIENT_ID_RE.test(config.webClientId) &&
      config.apiKey && API_KEY_RE.test(config.apiKey)) ||
    config.refreshToken,
  );
}

export function canUploadToDrive(config: DriveConfig): boolean {
  return Boolean(config.desktopClientId && config.refreshToken);
}

export function isAutoUploadEnabled(config: DriveConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const override = (env.AGENTPROF_AUTO_UPLOAD ?? '').trim().toLowerCase();
  if (override === '0' || override === 'false' || override === 'off') return false;
  if (!canUploadToDrive(config)) return false;
  if (override === '1' || override === 'true' || override === 'on') return true;
  return config.autoUpload === true;
}

export function driveSetupHint(
  env: NodeJS.ProcessEnv = process.env,
  dismissCommand = '/tracing drive dismiss',
): string | undefined {
  const flag = (env.AGENTPROF_DRIVE_HINT ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') return undefined;
  const config = readDriveConfig(env);
  if (config.dismissed || isDriveConfigured(config)) return undefined;
  return `Agent Profiler: Connect Google Drive for shareable UI deep links & optional auto-upload — ask your agent to "set up Google Drive for Agent Profiler" (or run ${dismissCommand} to hide).`;
}

export function formatDriveLink(options: {
  readonly traceId: string;
  readonly traceResourceKey?: string;
  readonly stateId?: string;
  readonly stateResourceKey?: string;
  readonly webClientId?: string;
  readonly apiKey?: string;
  readonly uiOrigin?: string;
}): string {
  const ids = options.stateId ? [options.traceId, options.stateId] : [options.traceId];
  const resourceKeys: Record<string, string> = {};
  if (options.traceResourceKey) resourceKeys[options.traceId] = options.traceResourceKey;
  if (options.stateId && options.stateResourceKey) resourceKeys[options.stateId] = options.stateResourceKey;
  const state: Record<string, unknown> = {ids};
  if (Object.keys(resourceKeys).length > 0) state.resourceKeys = resourceKeys;
  const base = normalizeUiOrigin(options.uiOrigin);
  const url = new URL(base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('state', JSON.stringify(state));
  if (options.webClientId && options.apiKey) {
    url.searchParams.set('drive_client', options.webClientId);
    url.searchParams.set('drive_key', options.apiKey);
  }
  return url.toString();
}

export function formatDriveStatus(config: DriveConfig, configFile: string): string {
  const parts: string[] = [];
  if (isDriveConfigured(config)) {
    const project = driveProjectNumber(config.webClientId ?? config.desktopClientId);
    parts.push(`Google Drive configured${project ? ` (project ${project})` : ''}`);
  } else {
    parts.push('Google Drive not configured');
  }
  if (canUploadToDrive(config)) {
    parts.push(`auto-upload: ${config.autoUpload ? 'on' : 'off'}`);
  } else {
    parts.push('CLI upload: not signed in');
  }
  if (config.dismissed && !isDriveConfigured(config)) {
    parts.push('startup hint: dismissed');
  }
  return `${parts.join(' · ')} (${configFile})`;
}

interface HttpResponse {
  readonly status: number;
  readonly body: string;
}

function sendHttpRequest(
  urlString: string,
  options: {
    readonly method: string;
    readonly headers?: Record<string, string>;
    readonly body?: Buffer | string;
    readonly timeoutMs?: number;
  },
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === 'http:' ? httpRequest : httpsRequest;
    const payload = typeof options.body === 'string' ? Buffer.from(options.body, 'utf8') : options.body;
    const headers: Record<string, string> = {
      ...(options.headers ?? {}),
      ...(payload !== undefined ? {'content-length': String(payload.length)} : {}),
    };
    const req = transport(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method,
        headers,
        timeout: options.timeoutMs ?? 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes <= 2 * 1024 * 1024) chunks.push(chunk);
        });
        res.once('end', () => resolve({status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8')}));
        res.once('error', reject);
      },
    );
    req.once('timeout', () => req.destroy(new Error('Google Drive request timed out.')));
    req.once('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function parseJsonError(body: string, fallback: string): string {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.error_description === 'string') return parsed.error_description;
    if (typeof parsed?.error?.message === 'string') return parsed.error.message;
    if (typeof parsed?.error === 'string') return parsed.error;
  } catch {}
  return fallback;
}

export async function refreshAccessToken(
  config: Pick<DriveConfig, 'desktopClientId' | 'desktopClientSecret' | 'refreshToken'>,
  endpoints?: DriveEndpoints,
  timeoutMs = 15_000,
): Promise<string> {
  if (!config.desktopClientId || !config.refreshToken) {
    throw new Error('Google Drive CLI upload is not signed in. Run agentprof-drive login.');
  }
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.desktopClientId,
    refresh_token: config.refreshToken,
  });
  if (config.desktopClientSecret) params.set('client_secret', config.desktopClientSecret);
  const res = await sendHttpRequest(endpoints?.tokenUrl ?? DEFAULT_ENDPOINTS.tokenUrl, {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: params.toString(),
    timeoutMs,
  });
  if (res.status < 200 || res.status >= 300) {
    const reason = parseJsonError(res.body, `HTTP ${res.status}`);
    if (res.body.includes('invalid_grant')) {
      throw new Error(`Google Drive sign-in expired (${reason}). Run agentprof-drive login again.`);
    }
    throw new Error(`Google Drive token refresh failed: ${reason}`);
  }
  const parsed = JSON.parse(res.body) as {access_token?: string};
  if (!parsed.access_token) throw new Error('Google Drive token endpoint returned no access token.');
  return parsed.access_token;
}

export async function uploadBytesToDrive(
  bytes: Buffer,
  options: {
    readonly name: string;
    readonly mimeType: string;
    readonly folderId?: string;
    readonly accessToken: string;
    readonly endpoints?: DriveEndpoints;
    readonly timeoutMs?: number;
  },
): Promise<UploadedDriveFile> {
  const boundary = `agentprof_${randomBytes(16).toString('hex')}`;
  const metadata: Record<string, unknown> = {name: options.name};
  if (options.folderId) metadata.parents = [options.folderId];
  const preamble = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${options.mimeType}\r\n\r\n`,
    'utf8',
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const body = Buffer.concat([preamble, bytes, epilogue]);
  const uploadBase = options.endpoints?.uploadUrl ?? DEFAULT_ENDPOINTS.uploadUrl;
  const uploadUrl = `${uploadBase}${uploadBase.includes('?') ? '&' : '?'}uploadType=multipart&fields=id,name,resourceKey`;
  const res = await sendHttpRequest(uploadUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${options.accessToken}`,
      'content-type': `multipart/related; boundary=${boundary}`,
    },
    body,
    timeoutMs: options.timeoutMs ?? 60_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Google Drive upload failed (${res.status}): ${parseJsonError(res.body, res.body.slice(0, 200))}`);
  }
  const parsed = JSON.parse(res.body) as {id?: string; name?: string; resourceKey?: string};
  if (!parsed.id) throw new Error('Google Drive upload returned no file ID.');
  return {
    id: parsed.id,
    name: parsed.name ?? options.name,
    ...(parsed.resourceKey ? {resourceKey: parsed.resourceKey} : {}),
  };
}

export function inferDriveMimeType(name: string): string {
  if (/\.html?$/i.test(name)) return 'text/html';
  if (/\.json$/i.test(name)) return 'application/json';
  if (/\.(md|markdown)$/i.test(name)) return 'text/markdown';
  return 'application/octet-stream';
}

export async function uploadFileToDrive(
  filePath: string,
  options: {
    readonly name?: string;
    readonly mimeType?: string;
    readonly folderId?: string;
    readonly accessToken: string;
    readonly endpoints?: DriveEndpoints;
    readonly timeoutMs?: number;
  },
): Promise<UploadedDriveFile> {
  const bytes = readFileSync(filePath);
  const name = options.name ?? basename(filePath);
  const mimeType = options.mimeType ?? inferDriveMimeType(name);
  return uploadBytesToDrive(bytes, {
    name,
    mimeType,
    folderId: options.folderId,
    accessToken: options.accessToken,
    endpoints: options.endpoints,
    timeoutMs: options.timeoutMs,
  });
}

export async function autoUploadTrace(
  tracePath: string,
  options?: {
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
    readonly endpoints?: DriveEndpoints;
  },
): Promise<AutoUploadResult> {
  const env = options?.env ?? process.env;
  const config = readDriveConfig(env);
  if (!isAutoUploadEnabled(config, env)) {
    return {skipped: true, uploaded: false};
  }
  if (!existsSync(tracePath)) {
    return {uploaded: false, warning: `Google Drive upload skipped: file not found (${tracePath}).`};
  }
  try {
    const timeoutMs = options?.timeoutMs ?? 30_000;
    const accessToken = await refreshAccessToken(config, options?.endpoints, Math.min(timeoutMs, 15_000));
    const uploaded = await uploadFileToDrive(tracePath, {
      folderId: config.folderId,
      accessToken,
      endpoints: options?.endpoints,
      timeoutMs,
    });
    const link = formatDriveLink({
      traceId: uploaded.id,
      traceResourceKey: uploaded.resourceKey,
      webClientId: config.webClientId,
      apiKey: config.apiKey,
      uiOrigin: config.uiOrigin,
    });
    return {
      uploaded: true,
      fileId: uploaded.id,
      resourceKey: uploaded.resourceKey,
      link,
    };
  } catch (error) {
    return {
      uploaded: false,
      warning: `Google Drive upload failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface LoopbackLoginOptions {
  readonly desktopClientId: string;
  readonly desktopClientSecret?: string;
  readonly onAuthUrl: (url: string, redirectUri: string) => void;
  /** Optional race source for remote/SSH sessions where the user pastes the redirected callback URL. */
  readonly manualCallbackPromise?: Promise<string | undefined>;
  readonly timeoutMs?: number;
  readonly endpoints?: DriveEndpoints;
}

export function extractOAuthCallbackCode(callbackUrl: string, expectedState: string): string {
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl.trim());
  } catch {
    throw new Error('Pasted value is not a valid callback URL.');
  }
  const error = parsed.searchParams.get('error');
  if (error) throw new Error(`Google OAuth returned error: ${error}`);
  const code = parsed.searchParams.get('code');
  const returnedState = parsed.searchParams.get('state');
  if (!code || returnedState !== expectedState) {
    throw new Error('Google OAuth callback state mismatch or missing code.');
  }
  return code;
}

export async function loginWithLoopbackOAuth(
  options: LoopbackLoginOptions,
): Promise<{readonly refreshToken: string; readonly accessToken: string}> {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());
  const state = base64Url(randomBytes(16));

  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });

  const server = createServer((req, res) => {
    try {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname !== '/callback') {
        res.writeHead(404, {'content-type': 'text/plain; charset=utf-8'});
        res.end('Not found');
        return;
      }
      const error = parsed.searchParams.get('error');
      const returnedState = parsed.searchParams.get('state');
      const code = parsed.searchParams.get('code');
      if (error) {
        res.writeHead(400, {'content-type': 'text/html; charset=utf-8'});
        res.end('<h2>Sign-in cancelled</h2><p>You can close this tab and return to your terminal.</p>');
        rejectCode(new Error(`Google OAuth returned error: ${error}`));
        return;
      }
      if (!code || returnedState !== state) {
        res.writeHead(400, {'content-type': 'text/html; charset=utf-8'});
        res.end('<h2>Invalid sign-in callback</h2><p>State mismatch. Please retry from your terminal.</p>');
        rejectCode(new Error('Google OAuth callback state mismatch or missing code.'));
        return;
      }
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      res.end('<h2>Agent Profiler connected to Google Drive</h2><p>You can close this tab and return to your terminal.</p>');
      resolveCode(code);
    } catch (err) {
      res.writeHead(500);
      res.end('Error');
      rejectCode(err instanceof Error ? err : new Error(String(err)));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind local OAuth callback server.');
  }
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;
  const authUrl = new URL(options.endpoints?.authUrl ?? DEFAULT_ENDPOINTS.authUrl);
  authUrl.searchParams.set('client_id', options.desktopClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', DRIVE_FILE_SCOPE);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  const timer = setTimeout(() => {
    rejectCode(new Error('Timed out waiting for Google sign-in callback.'));
  }, options.timeoutMs ?? 180_000);

  if (options.manualCallbackPromise) {
    options.manualCallbackPromise.then(
      (pasted) => {
        if (!pasted?.trim()) return;
        try {
          resolveCode(extractOAuthCallbackCode(pasted, state));
        } catch (err) {
          rejectCode(err instanceof Error ? err : new Error(String(err)));
        }
      },
      () => {},
    );
  }

  try {
    options.onAuthUrl(authUrl.toString(), redirectUri);
    const code = await codePromise;
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: options.desktopClientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    if (options.desktopClientSecret) params.set('client_secret', options.desktopClientSecret);
    const res = await sendHttpRequest(options.endpoints?.tokenUrl ?? DEFAULT_ENDPOINTS.tokenUrl, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: params.toString(),
      timeoutMs: 20_000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Token exchange failed (${res.status}): ${parseJsonError(res.body, res.body.slice(0, 200))}`);
    }
    const parsed = JSON.parse(res.body) as {access_token?: string; refresh_token?: string};
    if (!parsed.access_token || !parsed.refresh_token) {
      throw new Error('Google did not return a refresh token. Re-run login and approve access.');
    }
    return {accessToken: parsed.access_token, refreshToken: parsed.refresh_token};
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

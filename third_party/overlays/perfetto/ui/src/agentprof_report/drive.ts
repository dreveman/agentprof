// SPDX-License-Identifier: Apache-2.0
// Puts the recording of an evidence report in Google Drive, using the shared
// ~/.config/agentprof/drive.json setup, so that readers don't need the file. The
// saved views stay in the report.
import {randomBytes} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {homedir} from 'node:os';
import path from 'node:path';
import {ReportError} from './document';

export interface SavedDriveConfig {
  readonly webClientId?: string;
  readonly apiKey?: string;
  readonly uiOrigin?: string;
  readonly desktopClientId?: string;
  readonly desktopClientSecret?: string;
  readonly refreshToken?: string;
  readonly folderId?: string;
}

export interface DriveEndpoints {
  readonly tokenUrl?: string;
  readonly uploadUrl?: string;
}

export interface UploadedFile {
  readonly id: string;
  readonly name: string;
  readonly resourceKey?: string;
}

const DEFAULT_UI_ORIGIN = 'https://ui.agentprof.dev';
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';

export function driveConfigPath(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (explicit?.trim()) return explicit.trim();
  if (env.AGENTPROF_DRIVE_CONFIG?.trim()) return env.AGENTPROF_DRIVE_CONFIG.trim();
  if (env.XDG_CONFIG_HOME?.trim()) return path.join(env.XDG_CONFIG_HOME.trim(), 'agentprof', 'drive.json');
  return path.join(env.HOME?.trim() || homedir(), '.config', 'agentprof', 'drive.json');
}

export function readSavedDriveConfig(explicit?: string, env: NodeJS.ProcessEnv = process.env): SavedDriveConfig {
  const file = driveConfigPath(explicit, env);
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const str = (key: string) => (typeof parsed[key] === 'string' && parsed[key].trim() ? parsed[key].trim() : undefined);
  return {
    webClientId: str('webClientId'),
    apiKey: str('apiKey'),
    uiOrigin: str('uiOrigin'),
    desktopClientId: str('desktopClientId'),
    desktopClientSecret: str('desktopClientSecret'),
    refreshToken: str('refreshToken'),
    folderId: str('folderId'),
  };
}

/** The link that opens a recording in Drive. The UI reads it. */
export function formatUiDriveLink(trace: UploadedFile, config: SavedDriveConfig): string {
  const {id, resourceKey} = trace;
  const url = new URL(`${(config.uiOrigin ?? DEFAULT_UI_ORIGIN).replace(/\/+$/, '')}/`);
  url.searchParams.set('state', JSON.stringify({ids: [id], ...(resourceKey ? {resourceKeys: {[id]: resourceKey}} : {})}));
  if (config.webClientId && config.apiKey) {
    url.searchParams.set('drive_client', config.webClientId);
    url.searchParams.set('drive_key', config.apiKey);
  }
  return url.toString();
}

function send(urlString: string, method: string, headers: Record<string, string>, body: Buffer, timeoutMs: number): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === 'http:' ? httpRequest : httpsRequest;
    const req = transport(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {...headers, 'content-length': String(body.length)},
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.once('end', () => resolve({status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8')}));
        res.once('error', reject);
      },
    );
    req.once('timeout', () => req.destroy(new Error('Google Drive request timed out.')));
    req.once('error', reject);
    req.write(body);
    req.end();
  });
}

async function fetchAccessToken(config: SavedDriveConfig, endpoints?: DriveEndpoints): Promise<string> {
  if (!config.desktopClientId || !config.refreshToken) {
    throw new ReportError([
      'Google Drive upload is not signed in. Run `node "$SKILL_ROOT/bin/agentprof-drive.mjs" login` (see Set up Google Drive).',
    ]);
  }
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.desktopClientId,
    refresh_token: config.refreshToken,
  });
  if (config.desktopClientSecret) params.set('client_secret', config.desktopClientSecret);
  const res = await send(
    endpoints?.tokenUrl ?? DEFAULT_TOKEN_URL,
    'POST',
    {'content-type': 'application/x-www-form-urlencoded'},
    Buffer.from(params.toString(), 'utf8'),
    20_000,
  );
  if (res.status < 200 || res.status >= 300) {
    throw new ReportError([`Google Drive sign-in failed (${res.status}): ${res.body.slice(0, 200)}`]);
  }
  const parsed = JSON.parse(res.body) as {access_token?: string};
  if (!parsed.access_token) throw new ReportError(['Google Drive token endpoint returned no access token.']);
  return parsed.access_token;
}

async function uploadFile(
  filePath: string,
  mimeType: string,
  accessToken: string,
  folderId?: string,
  endpoints?: DriveEndpoints,
): Promise<UploadedFile> {
  const bytes = readFileSync(filePath);
  const name = path.basename(filePath);
  const boundary = `agentprof_${randomBytes(16).toString('hex')}`;
  const metadata: Record<string, unknown> = {name};
  if (folderId) metadata.parents = [folderId];
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      'utf8',
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  const base = endpoints?.uploadUrl ?? DEFAULT_UPLOAD_URL;
  const url = `${base}${base.includes('?') ? '&' : '?'}uploadType=multipart&fields=id,name,resourceKey`;
  const res = await send(
    url,
    'POST',
    {authorization: `Bearer ${accessToken}`, 'content-type': `multipart/related; boundary=${boundary}`},
    body,
    60_000,
  );
  if (res.status < 200 || res.status >= 300) {
    throw new ReportError([`Google Drive upload failed for ${name} (${res.status}): ${res.body.slice(0, 200)}`]);
  }
  const parsed = JSON.parse(res.body) as {id?: string; name?: string; resourceKey?: string};
  if (!parsed.id) throw new ReportError([`Google Drive upload for ${name} returned no file ID.`]);
  return {id: parsed.id, name: parsed.name ?? name, ...(parsed.resourceKey ? {resourceKey: parsed.resourceKey} : {})};
}

export interface ReportRecording {
  /** The ID of its file in Drive. */
  readonly id: string;
  /** The address of the UI, and what comes after it to open the recording. */
  readonly ui: string;
  readonly drive: string;
}

/** Finds the recording of a report in Drive. Uploads it, unless its ID is given. */
export async function recordingInDrive(options: {
  readonly tracePath: string;
  readonly traceId?: string;
  /** Instead of the address in the settings. */
  readonly ui?: string;
  readonly configPath?: string;
  readonly endpoints?: DriveEndpoints;
}): Promise<ReportRecording> {
  const {tracePath, traceId, ui, configPath, endpoints} = options;
  const config = readSavedDriveConfig(configPath);
  const trace: UploadedFile = traceId !== undefined
    ? {id: traceId, name: path.basename(tracePath)}
    : await uploadFile(tracePath, 'application/octet-stream', await fetchAccessToken(config, endpoints), config.folderId, endpoints);
  const link = new URL(formatUiDriveLink(trace, {...config, uiOrigin: ui ?? config.uiOrigin}));
  return {id: trace.id, ui: `${link.origin}${link.pathname}`, drive: link.search};
}

/** Uploads an HTML evidence report to Google Drive and returns its UI link. */
export async function uploadReportToDrive(options: {
  readonly reportPath: string;
  /** Instead of the address in the settings. */
  readonly ui?: string;
  readonly configPath?: string;
  readonly endpoints?: DriveEndpoints;
}): Promise<{readonly file: UploadedFile; readonly link: string}> {
  const {reportPath, ui, configPath, endpoints} = options;
  const config = readSavedDriveConfig(configPath);
  const file = await uploadFile(
    reportPath,
    'text/html',
    await fetchAccessToken(config, endpoints),
    config.folderId,
    endpoints,
  );
  const link = formatUiDriveLink(file, {...config, uiOrigin: ui ?? config.uiOrigin});
  return {file, link};
}

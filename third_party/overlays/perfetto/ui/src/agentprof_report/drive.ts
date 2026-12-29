// SPDX-License-Identifier: Apache-2.0
// Connects evidence reports to Google Drive using the shared ~/.config/agentprof/drive.json
// setup so report.html and report.md can include clickable ui.agentprof.dev deep links.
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

export function formatUiDriveLink(options: {
  readonly trace: UploadedFile;
  readonly state?: UploadedFile;
  readonly config: SavedDriveConfig;
}): string {
  const ids = options.state ? [options.trace.id, options.state.id] : [options.trace.id];
  const resourceKeys: Record<string, string> = {};
  if (options.trace.resourceKey) resourceKeys[options.trace.id] = options.trace.resourceKey;
  if (options.state?.resourceKey) resourceKeys[options.state.id] = options.state.resourceKey;
  const payload: Record<string, unknown> = {ids};
  if (Object.keys(resourceKeys).length > 0) payload.resourceKeys = resourceKeys;
  const origin = (options.config.uiOrigin ?? DEFAULT_UI_ORIGIN).replace(/\/+$/, '');
  const url = new URL(`${origin}/`);
  url.searchParams.set('state', JSON.stringify(payload));
  if (options.config.webClientId && options.config.apiKey) {
    url.searchParams.set('drive_client', options.config.webClientId);
    url.searchParams.set('drive_key', options.config.apiKey);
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

export interface ReportDriveSession {
  readonly traceLink: string;
  resolveLink(stateFile?: string): Promise<string>;
}

/** Prepares a Google Drive session for one report build (uploading the trace once if needed). */
export async function createReportDriveSession(options: {
  readonly tracePath: string;
  readonly pageDir: string;
  readonly traceId?: string;
  readonly configPath?: string;
  readonly endpoints?: DriveEndpoints;
}): Promise<ReportDriveSession> {
  const config = readSavedDriveConfig(options.configPath);
  let tokenPromise: Promise<string> | undefined;
  const getToken = () => (tokenPromise ??= fetchAccessToken(config, options.endpoints));

  const trace: UploadedFile = options.traceId
    ? {id: options.traceId, name: path.basename(options.tracePath)}
    : await uploadFile(options.tracePath, 'application/octet-stream', await getToken(), config.folderId, options.endpoints);

  const traceLink = formatUiDriveLink({trace, config});
  const stateCache = new Map<string, Promise<UploadedFile>>();

  return {
    traceLink,
    async resolveLink(stateFile?: string): Promise<string> {
      if (!stateFile) return traceLink;
      const resolved = path.resolve(options.pageDir, stateFile);
      if (!existsSync(resolved)) {
        throw new Error(`UI state file not found: ${stateFile}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(resolved, 'utf8'));
      } catch {
        throw new Error(`UI state file is not valid JSON: ${stateFile}`);
      }
      if (!parsed || typeof parsed !== 'object' || (parsed as Record<string, unknown>).format !== 'agentprof-ui-state') {
        throw new Error(`File is not an Agent Profiler UI state ("format": "agentprof-ui-state"): ${stateFile}`);
      }
      let uploaded = stateCache.get(resolved);
      if (uploaded === undefined) {
        uploaded = getToken().then((token) =>
          uploadFile(resolved, 'application/json', token, config.folderId, options.endpoints),
        );
        stateCache.set(resolved, uploaded);
      }
      return formatUiDriveLink({trace, state: await uploaded, config});
    },
  };
}

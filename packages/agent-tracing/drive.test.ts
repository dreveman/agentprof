// SPDX-License-Identifier: Apache-2.0
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  autoUploadTrace,
  dismissDriveSetup,
  driveConfigPath,
  driveSetupHint,
  formatDriveLink,
  inferDriveMimeType,
  loginWithLoopbackOAuth,
  readDriveConfig,
  uploadFileToDrive,
  validateApiKey,
  writeDriveConfig,
} from './drive.ts';

const CLIENT_ID = ['123456789012', 'abc123.apps.googleusercontent.com'].join('-');
const DESKTOP_ID = ['123456789012', 'desk99.apps.googleusercontent.com'].join('-');
const API_KEY = ['AIza', 'test-api-key-0123456789abcdef'].join('-');

const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agentprof-drive-test-'));
  dirs.push(dir);
  return dir;
}

async function startMockGoogle(): Promise<{
  readonly tokenUrl: string;
  readonly uploadUrl: string;
  readonly requests: Array<{url: string; body: string; auth?: string; contentType?: string}>;
}> {
  const requests: Array<{url: string; body: string; auth?: string; contentType?: string}> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.once('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        url: req.url ?? '',
        body,
        auth: req.headers.authorization,
        contentType: req.headers['content-type'],
      });
      if ((req.url ?? '').startsWith('/token')) {
        const params = new URLSearchParams(body);
        if (params.get('grant_type') === 'authorization_code') {
          res.writeHead(200, {'content-type': 'application/json'});
          res.end(JSON.stringify({access_token: 'tok-init', refresh_token: 'ref-123'}));
          return;
        }
        if (params.get('refresh_token') === 'expired') {
          res.writeHead(400, {'content-type': 'application/json'});
          res.end(JSON.stringify({error: 'invalid_grant', error_description: 'Token has been expired or revoked.'}));
          return;
        }
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({access_token: 'tok-fresh'}));
        return;
      }
      if ((req.url ?? '').startsWith('/upload')) {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({id: 'drive-file-42', name: 'run.pftrace', resourceKey: 'rk-9'}));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const addr = server.address() as {port: number};
  return {
    tokenUrl: `http://127.0.0.1:${addr.port}/token`,
    uploadUrl: `http://127.0.0.1:${addr.port}/upload`,
    requests,
  };
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

describe('agent-tracing Google Drive helper', () => {
  test('stores config privately under XDG_CONFIG_HOME and suppresses startup hint once dismissed or configured', () => {
    const dir = tempDir();
    const env = {XDG_CONFIG_HOME: dir};
    expect(driveConfigPath(env)).toBe(join(dir, 'agentprof', 'drive.json'));
    expect(driveSetupHint(env)).toContain('set up Google Drive for Agent Profiler');

    const file = dismissDriveSetup(env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(driveSetupHint(env)).toBeUndefined();

    writeDriveConfig({version: 1, webClientId: CLIENT_ID, apiKey: API_KEY, dismissed: false}, env);
    expect(driveSetupHint(env)).toBeUndefined();
    expect(readDriveConfig(env).webClientId).toBe(CLIENT_ID);
  });

  test('formats single-file and trace+state deep links matching ui.agentprof.dev', () => {
    const link = formatDriveLink({
      traceId: 'trace-1',
      traceResourceKey: 'rk1',
      stateId: 'state-2',
      webClientId: CLIENT_ID,
      apiKey: API_KEY,
    });
    const parsed = new URL(link);
    expect(parsed.origin).toBe('https://ui.agentprof.dev');
    expect(JSON.parse(parsed.searchParams.get('state')!)).toEqual({
      ids: ['trace-1', 'state-2'],
      resourceKeys: {'trace-1': 'rk1'},
    });
    expect(parsed.searchParams.get('drive_client')).toBe(CLIENT_ID);
    expect(parsed.searchParams.get('drive_key')).toBe(API_KEY);
  });

  test('autoUploadTrace uploads privately and returns deep link when enabled, or warns cleanly on failure', async () => {
    const dir = tempDir();
    const trace = join(dir, 'run.pftrace');
    writeFileSync(trace, Buffer.from([1, 2, 3, 4]));
    const env = {AGENTPROF_DRIVE_CONFIG: join(dir, 'drive.json')};
    const mock = await startMockGoogle();

    // Off by default when unconfigured
    expect((await autoUploadTrace(trace, {env, endpoints: mock})).skipped).toBe(true);

    writeDriveConfig({
      version: 1,
      webClientId: CLIENT_ID,
      apiKey: API_KEY,
      desktopClientId: DESKTOP_ID,
      desktopClientSecret: 'sec-1',
      refreshToken: 'ref-ok',
      autoUpload: true,
    }, env);

    const res = await autoUploadTrace(trace, {env, endpoints: mock});
    expect(res.uploaded).toBe(true);
    expect(res.fileId).toBe('drive-file-42');
    expect(res.link).toContain('https://ui.agentprof.dev/?state=');
    expect(res.link).toContain('drive-file-42');
    expect(mock.requests[1]?.auth).toBe('Bearer tok-fresh');

    // AGENTPROF_AUTO_UPLOAD=0 overrides config
    const disabled = await autoUploadTrace(trace, {env: {...env, AGENTPROF_AUTO_UPLOAD: '0'}, endpoints: mock});
    expect(disabled.skipped).toBe(true);

    // Expired refresh token produces a non-fatal warning
    writeDriveConfig({...readDriveConfig(env), refreshToken: 'expired'}, env);
    const expired = await autoUploadTrace(trace, {env, endpoints: mock});
    expect(expired.uploaded).toBe(false);
    expect(expired.warning).toContain('expired');
  });

  test('loginWithLoopbackOAuth completes PKCE loopback exchange', async () => {
    const mock = await startMockGoogle();
    const tokens = await loginWithLoopbackOAuth({
      desktopClientId: DESKTOP_ID,
      desktopClientSecret: 'sec-1',
      endpoints: {authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: mock.tokenUrl},
      onAuthUrl(url, redirectUri) {
        const parsed = new URL(url);
        expect(parsed.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
        expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
        const state = parsed.searchParams.get('state')!;
        void fetch(`${redirectUri}?code=auth-code-9&state=${encodeURIComponent(state)}`);
      },
    });
    expect(tokens).toEqual({accessToken: 'tok-init', refreshToken: 'ref-123'});
  });

  test('loginWithLoopbackOAuth accepts a manually pasted redirect URL for remote SSH hosts', async () => {
    const mock = await startMockGoogle();
    let resolvePaste!: (url: string) => void;
    const manualCallbackPromise = new Promise<string>((resolve) => {resolvePaste = resolve;});
    const tokens = await loginWithLoopbackOAuth({
      desktopClientId: DESKTOP_ID,
      desktopClientSecret: 'sec-1',
      manualCallbackPromise,
      endpoints: {authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: mock.tokenUrl},
      onAuthUrl(url, redirectUri) {
        const state = new URL(url).searchParams.get('state')!;
        resolvePaste(`${redirectUri}?code=pasted-code-7&state=${encodeURIComponent(state)}`);
      },
    });
    expect(tokens).toEqual({accessToken: 'tok-init', refreshToken: 'ref-123'});
  });

  test('validateApiKey catches OAuth client secrets pasted by mistake', () => {
    const fakeSecret = ['GOCSPX', 'not', 'a', 'real', 'secret', '012345'].join('-');
    expect(validateApiKey(fakeSecret)).toContain('OAuth client secret');
    expect(validateApiKey(API_KEY)).toBeUndefined();
  });

  test('uploadFileToDrive infers text/html for HTML evidence reports', async () => {
    expect(inferDriveMimeType('report.html')).toBe('text/html');
    expect(inferDriveMimeType('report.md')).toBe('text/markdown');
    expect(inferDriveMimeType('state.ui-state.json')).toBe('application/json');
    expect(inferDriveMimeType('run.pftrace')).toBe('application/octet-stream');

    const dir = tempDir();
    const reportPath = join(dir, 'evidence.html');
    writeFileSync(reportPath, '<!doctype html><html><title>Report</title></html>');
    const mock = await startMockGoogle();
    await uploadFileToDrive(reportPath, {accessToken: 'tok-1', endpoints: mock});
    expect(mock.requests[0]?.body).toContain('Content-Type: text/html');
    expect(mock.requests[0]?.body).toContain('"name":"evidence.html"');
  });
});

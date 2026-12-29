// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, test} from 'vitest';
import {parseDriveLink} from '../plugins/dev.agentprof.Agentprof/drive_project';
import {recordingInDrive, uploadReportToDrive} from './drive';

const PROJECT = {
  clientId: ['123456789012', 'abc.apps.googleusercontent.com'].join('-'),
  apiKey: ['AIza', 'made-up-key-for-tests-0123456789ab'].join('-'),
};
let folder: string;
let google: Server;
let requests: {url: string; authorization?: string; body: string}[];
let config: Record<string, string>;

beforeEach(async () => {
  folder = mkdtempSync(path.join(tmpdir(), 'agentprof-drive-'));
  writeFileSync(path.join(folder, 'run.pftrace'), 'the recording');
  writeFileSync(path.join(folder, 'report.html'), '<!doctype html><html><title>Report</title></html>');
  config = {webClientId: PROJECT.clientId, apiKey: PROJECT.apiKey, desktopClientId: 'desktop', refreshToken: 'refresh', folderId: 'folder'};
  requests = [];
  google = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    requests.push({url: request.url!, authorization: request.headers.authorization, body});
    const isHtml = body.includes('Content-Type: text/html');
    response.end(JSON.stringify(
      request.url === '/token'
        ? {access_token: 'token'}
        : {id: isHtml ? 'report-1' : 'file-1', name: isHtml ? 'report.html' : 'run.pftrace', resourceKey: 'key-1'},
    ));
  });
  await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve));
});

afterEach(() => {
  google.close();
  rmSync(folder, {recursive: true});
});

function endpoints() {
  const address = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  return {tokenUrl: `${address}/token`, uploadUrl: `${address}/upload`};
}

function writeConfig(): string {
  const configPath = path.join(folder, 'drive.json');
  writeFileSync(configPath, JSON.stringify(config));
  return configPath;
}

function find(options: {traceId?: string; ui?: string} = {}) {
  return recordingInDrive({
    tracePath: path.join(folder, 'run.pftrace'),
    configPath: writeConfig(),
    endpoints: endpoints(),
    ...options,
  });
}

test('uploads the recording, and the UI can read the link to it', async () => {
  const {id, ui, drive} = await find();
  expect([id, ui]).toEqual(['file-1', 'https://ui.agentprof.dev/']);
  expect(parseDriveLink(drive)).toEqual({trace: {id: 'file-1', resourceKey: 'key-1'}, project: PROJECT});
  expect(requests.map(({url}) => url.split('?')[0])).toEqual(['/token', '/upload']);
  expect(requests[1]!.authorization).toBe('Bearer token');
  expect(requests[1]!.body).toContain('{"name":"run.pftrace","parents":["folder"]}');
  expect(requests[1]!.body).toContain('the recording');
});

test('a recording that is in Drive already is not uploaded', async () => {
  config.uiOrigin = 'https://profiler.example/';
  const {id, ui, drive} = await find({traceId: 'mine'});
  expect([id, ui]).toEqual(['mine', 'https://profiler.example/']);
  expect(parseDriveLink(drive)?.trace.id).toBe('mine');
  expect((await find({traceId: 'mine', ui: 'http://localhost:10000'})).ui).toBe('http://localhost:10000/');
  expect(requests).toEqual([]);
});

test('uploads an HTML evidence report with text/html and returns a UI link', async () => {
  const {file, link} = await uploadReportToDrive({
    reportPath: path.join(folder, 'report.html'),
    configPath: writeConfig(),
    endpoints: endpoints(),
  });
  expect(file).toEqual({id: 'report-1', name: 'report.html', resourceKey: 'key-1'});
  expect(requests.map(({url}) => url.split('?')[0])).toEqual(['/token', '/upload']);
  expect(requests[1]!.body).toContain('Content-Type: text/html');
  expect(requests[1]!.body).toContain('{"name":"report.html","parents":["folder"]}');
  const parsed = new URL(link);
  expect(`${parsed.origin}${parsed.pathname}`).toBe('https://ui.agentprof.dev/');
  expect(parseDriveLink(parsed.search)).toEqual({
    trace: {id: 'report-1', resourceKey: 'key-1'},
    project: PROJECT,
  });
});

test('says how to sign in', async () => {
  delete config.refreshToken;
  await expect(find()).rejects.toThrow('not signed in');
});

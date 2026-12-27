// SPDX-License-Identifier: Apache-2.0
// Every kind of bad setup, with a simulated Google.
import {afterEach, expect, test, vi} from 'vitest';
import {errResult, okResult} from '../../base/result';
import type {AuthError} from '../dev.perfetto.GoogleDrive/google/oauth_client';
import {testConnection} from './drive_connection_test';
import type {GoogleDrive} from './drive_google';
import {parseProject, projectNumber} from './drive_project';

const project = {
  clientId: '123456789012-abc123.apps.googleusercontent.com',
  apiKey: 'AIza-made-up-key-for-tests-0123456789ab',
};
const signedIn = {signIn: async () => okResult('token')} as unknown as GoogleDrive;
const failing = (error: AuthError) =>
  ({signIn: async () => errResult(error)}) as unknown as GoogleDrive;

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Answers the request with a token first, then the one with the API key. */
function google(api: [number, string?], key: [number, string?] = [404, 'notFound']) {
  const fetched = vi.fn(async (url: URL, init: RequestInit) => {
    const withKey = url.searchParams.has('key');
    expect(new Headers(init.headers).has('Authorization')).toBe(!withKey);
    const [status, reason] = withKey ? key : api;
    return new Response(
      JSON.stringify(status === 200 ? {files: []} : {error: {message: 'From Google', details: [{reason}]}}),
      {status},
    );
  });
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

const last = async (drive: GoogleDrive | undefined, values = project) =>
  (await testConnection(values, drive, 'https://example.com')).at(-1)!;

test('a finished setup passes every step', async () => {
  google([200]);
  const steps = await testConnection(project, signedIn, 'https://example.com');
  expect(steps.map(({name, problem}) => [name, problem])).toEqual([
    ['Values', undefined], ['Google sign-in', undefined], ['Google Drive API', undefined], ['API key', undefined],
  ]);
});

test('wrong values are found without asking Google', async () => {
  const fetched = google([200]);
  expect((await last(signedIn, {...project, clientId: 'abc'})).problem).toContain('client ID');
  expect((await last(signedIn, {...project, apiKey: 'short'})).problem).toContain('API key');
  expect(fetched).not.toHaveBeenCalled();
});

test('sign-in problems say what to change', async () => {
  google([200]);
  expect(await last(undefined)).toMatchObject({name: 'Google sign-in', problem: expect.stringContaining('content blocker')});
  expect((await last(failing({type: 'popup_blocked'}))).problem).toContain('Allow pop-ups');
  const closed = (await last(failing({type: 'popup_closed'}))).problem;
  expect(closed).toContain('add https://example.com to the authorized JavaScript origins');
  expect(closed).toContain('test user');
  expect((await last(failing({type: 'missing_scopes'}))).problem).toContain('not allowed');
});

test('API and key problems name the project, the page or the API', async () => {
  google([403, 'SERVICE_DISABLED']);
  expect(await last(signedIn)).toMatchObject({name: 'Google Drive API', problem: expect.stringContaining('off in project 123456789012')});
  google([500]);
  expect((await last(signedIn)).problem).toBe('From Google');
  const key = async (reason: string) => {
    google([200], [reason === 'API_KEY_INVALID' ? 400 : 403, reason]);
    const step = await last(signedIn);
    expect(step.name).toBe('API key');
    return step.problem;
  };
  expect(await key('API_KEY_INVALID')).toContain('Copy it again');
  expect(await key('API_KEY_HTTP_REFERRER_BLOCKED')).toContain('https://example.com/*');
  expect(await key('API_KEY_SERVICE_BLOCKED')).toContain('APIs of the key');
  expect(await key('SERVICE_DISABLED')).toContain('should belong to project 123456789012');
});

test('projects are checked, also from the file of a self-hosted UI', () => {
  expect(projectNumber(project)).toBe('123456789012');
  expect(parseProject({...project, clientId: ` ${project.clientId} `})).toEqual(project);
  for (const value of [undefined, null, 'x', {}, {...project, apiKey: 1}, {...project, clientId: 'https://evil.example'}]) {
    expect(parseProject(value)).toBeUndefined();
  }
});

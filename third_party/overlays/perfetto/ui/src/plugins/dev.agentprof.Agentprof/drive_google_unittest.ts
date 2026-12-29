// SPDX-License-Identifier: Apache-2.0
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {
  clearCachedToken,
  driveRequest,
  evictCachedToken,
  readCachedToken,
  saveCachedToken,
} from './drive_google';

const CLIENT_A = ['123456789012', 'aaa.apps.googleusercontent.com'].join('-');
const CLIENT_B = ['123456789012', 'bbb.apps.googleusercontent.com'].join('-');

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

test('caches tokens per client ID and drops expired entries', () => {
  expect(readCachedToken(CLIENT_A)).toBeUndefined();

  saveCachedToken(CLIENT_A, 'tok-a', 60_000);
  saveCachedToken(CLIENT_B, 'tok-b', 60_000);
  expect(readCachedToken(CLIENT_A)).toBe('tok-a');
  expect(readCachedToken(CLIENT_B)).toBe('tok-b');

  clearCachedToken(CLIENT_A);
  expect(readCachedToken(CLIENT_A)).toBeUndefined();
  expect(readCachedToken(CLIENT_B)).toBe('tok-b');

  // Expired entry is ignored and cleaned up.
  saveCachedToken(CLIENT_A, 'tok-expired', -1000);
  expect(readCachedToken(CLIENT_A)).toBeUndefined();
  expect(localStorage.getItem(`agentprof-drive-token:${CLIENT_A}`)).toBeNull();
});

test('evictCachedToken removes matching tokens across clients', () => {
  saveCachedToken(CLIENT_A, 'tok-stale', 60_000);
  saveCachedToken(CLIENT_B, 'tok-keep', 60_000);
  evictCachedToken('tok-stale');
  expect(readCachedToken(CLIENT_A)).toBeUndefined();
  expect(readCachedToken(CLIENT_B)).toBe('tok-keep');
});

test('driveRequest automatically evicts a cached Bearer token on HTTP 401', async () => {
  saveCachedToken(CLIENT_A, 'tok-revoked', 60_000);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({error: {message: 'Invalid Credentials'}}),
      {status: 401, headers: {'content-type': 'application/json'}},
    ),
  );

  const res = await driveRequest({token: 'tok-revoked'}, '/file-1');
  expect(res.ok).toBe(false);
  expect(readCachedToken(CLIENT_A)).toBeUndefined();
});

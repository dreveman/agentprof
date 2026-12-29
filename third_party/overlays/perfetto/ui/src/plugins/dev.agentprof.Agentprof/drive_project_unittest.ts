// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'vitest';
import {driveLink, parseDriveLink, projectProblem, withoutDriveLink} from './drive_project';

const project = {
  clientId: ['123456789012', 'abc123.apps.googleusercontent.com'].join('-'),
  apiKey: ['AIza', 'made-up-key-for-tests-0123456789ab'].join('-'),
};

test('a link names the files and the project, and reads back the same', () => {
  const link = {trace: {id: 'trace_1', resourceKey: '0-key'}, state: {id: 'state-2', resourceKey: undefined}, project};
  const url = driveLink(link, 'https://ui.example.com/path/');
  expect(url).toMatch(/^https:\/\/ui\.example\.com\/path\/\?state=/);
  expect(parseDriveLink(new URL(url).search)).toEqual(link);
  expect(withoutDriveLink(url + '&channel=stable#!/viewer')).toBe('https://ui.example.com/path/?channel=stable#!/viewer');
});

test('links from Google Drive itself name one file and no project', () => {
  const state = JSON.stringify({ids: ['abc'], action: 'open', userId: '1', resourceKeys: {}});
  expect(parseDriveLink(`?state=${encodeURIComponent(state)}`)).toEqual({
    trace: {id: 'abc', resourceKey: undefined}, state: undefined, project: undefined,
  });
});

test('damaged and hostile links are ignored', () => {
  const parse = (state: unknown) => parseDriveLink(`?state=${encodeURIComponent(JSON.stringify(state))}`);
  expect(parseDriveLink('')).toBeUndefined();
  expect(parseDriveLink('?state=running')).toBeUndefined();
  for (const state of [null, 1, {}, {ids: []}, {ids: ['../x']}, {ids: ['a', 'b', 'c']}, {ids: ['a'], resourceKeys: {a: 'x\ny'}}]) {
    expect(parse(state)).toBeUndefined();
  }
  // A project with odd values counts as missing.
  expect(parseDriveLink(`?state=${encodeURIComponent('{"ids":["a"]}')}&drive_client=evil.example&drive_key=x`)?.project).toBeUndefined();
});

test('projectProblem catches OAuth client secrets pasted into the API key field', () => {
  const fakeSecret = ['GOCSPX', 'not', 'a', 'real', 'secret', '012345'].join('-');
  expect(projectProblem({
    clientId: project.clientId,
    apiKey: fakeSecret,
  })).toContain('OAuth client secret');
  expect(projectProblem(project)).toBeUndefined();
});

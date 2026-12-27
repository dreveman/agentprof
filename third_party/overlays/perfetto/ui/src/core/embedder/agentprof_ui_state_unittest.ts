// SPDX-License-Identifier: Apache-2.0
import {parseUiState} from './agentprof_ui_state';

const FILE = {
  format: 'agentprof-ui-state',
  version: 1,
  trace: {id: 'uuid-1', title: 'example'},
  page: '/agentprof/turns',
  selectedEvent: {track: '/slice_1', id: 7, ts: '9007199254740993'},
  perfetto: {
    version: 1,
    viewport: {start: '9007199254740993', end: '9007199254740999'},
    expandedTrackGroups: [['0:name:GPU']],
  },
};

function errorOf(input: unknown): string {
  const result = parseUiState(input);
  return result.ok ? '' : result.error;
}

test('reads a state file without losing precision', () => {
  const result = parseUiState(JSON.stringify(FILE));
  if (!result.ok) throw new Error(result.error);
  expect(result.value.page).toBe('/agentprof/turns');
  expect(result.value.selectedEvent?.ts).toBe('9007199254740993');
  expect(result.value.perfetto.viewport?.start).toBe(9007199254740993n);
  expect(result.value.perfetto.expandedTrackGroups).toEqual([['0:name:GPU']]);
});

test('fields that a later version adds are ignored', () => {
  expect(parseUiState({...FILE, added: 1}).ok).toBe(true);
});

test('says why a file cannot be read', () => {
  for (const input of ['', '{"format":', '[]', 'null', {...FILE, format: 'x'}]) {
    expect(errorOf(input)).toContain('not a UI state file');
  }
  expect(errorOf({...FILE, version: 2})).toContain('newer version');
  expect(errorOf('x'.repeat(17 * 1024 * 1024))).toContain('too large');
  for (const change of [
    {trace: undefined},
    {perfetto: undefined},
    {perfetto: {version: 99}},
    {perfetto: {version: 1, viewport: {start: 'a', end: 'b'}}},
    {page: 'https://example.com'},
    {page: '/viewer?x=1'},
    {page: '/<img>'},
    {selectedEvent: {...FILE.selectedEvent, ts: 'now'}},
    {selectedEvent: {...FILE.selectedEvent, id: '7'}},
  ]) {
    expect(errorOf({...FILE, ...change})).toContain('damaged');
  }
});

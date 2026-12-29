// SPDX-License-Identifier: Apache-2.0
import {parseReportMessage} from './agentprof_report_message';

const SHOW = {
  type: 'show',
  version: 1,
  id: 'click-1',
  recording: {id: 'uuid-1', file: 'run.pftrace'},
};
const wrap = (agentprof: unknown) => ({perfettoIgnore: true, agentprof});

function errorOf(change: object): string | undefined {
  const message = parseReportMessage(wrap({...SHOW, ...change}));
  expect(message?.id).toBe('click-1');
  return message?.request.ok === false ? message.request.error : undefined;
}

test('reads what a link shows without losing precision', () => {
  const message = parseReportMessage(
    wrap({
      ...SHOW,
      event: {id: 7, ts: '9007199254740993', dur: '1'},
      range: {start: '-5', end: '9007199254740995'},
    }),
  );
  if (!message?.request.ok) throw new Error('not read');
  expect(message.request.value.event).toEqual({
    table: 'slice',
    id: 7,
    ts: 9007199254740993n,
    dur: 1n,
  });
  expect(message.request.value.range).toEqual({
    start: -5n,
    end: 9007199254740995n,
  });
});

test('other messages are left alone', () => {
  for (const data of [
    undefined,
    null,
    'PING',
    new ArrayBuffer(8),
    {perfetto: {buffer: new ArrayBuffer(8), title: 'x'}},
    {agentprof: SHOW},
    wrap(undefined),
    wrap({...SHOW, type: 'received'}),
    wrap({...SHOW, id: ''}),
  ]) {
    expect(parseReportMessage(data)).toBeUndefined();
  }
});

test('says why a link cannot be followed', () => {
  expect(errorOf({})).toBeUndefined();
  expect(errorOf({version: 2, recording: 'new'})).toContain('newer version');
  for (const change of [
    {recording: undefined},
    {recording: {id: '', file: 'x'}},
    {recording: {id: 'x', file: 'x'.repeat(501)}},
    {event: {id: 7}},
    {event: {id: '7', ts: '1'}},
    {event: {id: 7, ts: 1}},
    {range: {start: '1', end: '1; SELECT 1'}},
    {state: {format: 'agentprof-ui-state'}},
  ]) {
    expect(errorOf(change)).toContain('damaged');
  }
});

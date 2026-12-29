// SPDX-License-Identifier: Apache-2.0
import {packTimes, possibleEventIds, unpackTimes} from './links';

test('finds the IDs of events wherever a report keeps them', () => {
  const ids = possibleEventIds({
    rows: [{id: 1n, prompt_id: 2, name: 'id', dur: 900}],
    details: new Map([[901, {rows: [{tool_id: 3, sliceId: 4, launchId: undefined}]}]]),
    text: '5',
    invalid: [{id: -1}, {id: 1.5}, {id: null}, {grid: 902, valid: 903, idle: 904}],
    bytes: new Uint8Array([905]),
  });
  expect([...ids].sort()).toEqual([1, 2, 3, 4]);
});

test('times of events are short and exact', () => {
  const start = 1792831194412253590n;
  const times = new Map([[42410, start + 41364075420n], [7, start], [8, start - 5n], [90000, -3n]]);
  const text = packTimes(times);
  expect(text.length).toBeLessThan(60);
  expect(unpackTimes(text)).toEqual(times);
  expect(unpackTimes(packTimes(new Map()))).toEqual(new Map());
});

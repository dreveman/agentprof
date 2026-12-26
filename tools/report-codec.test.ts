// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {decode, encode} from '../third_party/overlays/perfetto/ui/src/agentprof_report/codec.ts';

test('report data keeps the types that JSON loses', () => {
  const value = {
    big: 9007199254740993n, negative: -5n, none: null, text: 'a', list: [1, 'b', null, 2.5], empty: [],
    map: new Map<unknown, unknown>([[1, 'one'], ['two', 2n]]), set: new Set(['x']),
    bytes: new Uint8Array([0, 255]), infinite: Infinity, nested: {deep: [{a: 1n}]},
  };
  expect(decode(encode(value))).toEqual(value);
});

test('rows are stored by column and come back in order', () => {
  const rows = Array.from({length: 50}, (_, i) => ({id: BigInt(i), stage: i % 2 ? 'DECODE' : 'EXTEND', fixed: null, ms: i / 3}));
  const text = encode(rows);
  expect(decode(text)).toEqual(rows);
  expect(text.match(/"stage"/g)).toHaveLength(1);
  expect(text.match(/DECODE/g)).toHaveLength(1);
  // Rows of different shapes are kept as they are.
  const mixed = [{a: 1}, {a: 2, b: 3}, {b: 1}, {a: 4}];
  expect(decode(encode(mixed))).toEqual(mixed);
});

test('data may use any key', () => {
  for (const key of ['$int', '$num', '$shared', '$map', '$set', '$bytes', '$rows', '$object', '$', '__proto__', 'constructor']) {
    // Few rows are stored as they are, many by column.
    for (const length of [1, 5]) {
      const rows = Array.from({length}, (_, i) => Object.fromEntries([[key, `literal ${i}`], ['other', 1n]]));
      const back = decode(encode(rows)) as Record<string, unknown>[];
      expect(back.map(row => Object.entries(row))).toEqual(rows.map(row => Object.entries(row)));
    }
  }
});

test('a value used by several elements is stored once', () => {
  const inner = [{name: 'inner'}];
  const span = {name: 'only once', inner};
  const text = encode({a: {data: span}, b: {data: span}, c: inner}, new Set<object>([span, inner]));
  expect(text.match(/only once/g)).toHaveLength(1);
  const back = decode(text) as {a: {data: typeof span}; b: {data: typeof span}; c: typeof inner};
  expect(back.a.data).toEqual(span);
  expect(back.a.data).toBe(back.b.data);
  expect(back.c).toBe(back.a.data.inner);
});

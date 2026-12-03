// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {isTarArchive, packTar, unpackTar} from './tar.ts';

test('packing is deterministic and round-trips through unpackTar', () => {
  const members = [
    {name: 'pi-codemode.pftrace', bytes: new Uint8Array([1, 2, 3])},
    {name: 'claude-code.pftrace', bytes: new Uint8Array(600).fill(7)},
    {name: 'empty.pftrace', bytes: new Uint8Array(0)},
  ];
  const packed = packTar(members);
  expect(packTar(members)).toEqual(packed);
  expect(isTarArchive(packed)).toBe(true);
  const unpacked = unpackTar(packed);
  expect(unpacked.map((m) => m.name)).toEqual(members.map((m) => m.name));
  expect(unpacked.map((m) => [...m.bytes])).toEqual(members.map((m) => [...m.bytes]));
  expect(packed.length % 512).toBe(0);
});

test('packing rejects duplicate names and overlong names', () => {
  const bytes = new Uint8Array([0]);
  expect(() => packTar([
    {name: 'a.pftrace', bytes},
    {name: 'a.pftrace', bytes},
  ])).toThrow('Duplicate TAR member name');
  expect(() => packTar([{name: `${'a'.repeat(101)}.pftrace`, bytes}])).toThrow('too long');
});

test('unpackTar rejects non-archives and truncated members', () => {
  expect(isTarArchive(new Uint8Array([1, 2, 3]))).toBe(false);
  expect(() => unpackTar(new Uint8Array([1, 2, 3]))).toThrow('Not a TAR archive');
  const packed = packTar([{name: 'a.pftrace', bytes: new Uint8Array([1, 2, 3, 4])}]);
  expect(() => unpackTar(packed.subarray(0, 512 + 2))).toThrow('Truncated TAR member');
});

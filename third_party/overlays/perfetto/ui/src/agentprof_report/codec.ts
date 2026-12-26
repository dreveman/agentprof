// SPDX-License-Identifier: Apache-2.0
// Text form of the data saved in a report: JSON that keeps bigints, maps and
// sets, stores rows by column, and stores a value used by several elements once.

export type SqlCell = string | number | bigint | null | Uint8Array;

/** A saved query result. */
export interface SavedTable {
  readonly columns: string[];
  readonly rows: Record<string, SqlCell>[];
}

type Column = [name: string, values: unknown[], picks?: number[]];

// Most columns repeat a few values, such as stage names. Store those once.
function packColumn(name: string, values: unknown[]): Column {
  const unique = new Map<unknown, number>();
  for (const value of values) {
    if (!unique.has(value)) unique.set(value, unique.size);
  }
  if (unique.size === 1) return [name, [values[0]]];
  if (unique.size * 3 > values.length) return [name, values];
  return [name, [...unique.keys()], values.map((value) => unique.get(value)!)];
}

function packRows(rows: ReadonlyArray<Record<string, unknown>>) {
  const first = rows[0]!;
  const names = Object.keys(first);
  const signature = names.join('\n');
  const uniform = rows.every(
    (row) =>
      row !== null &&
      typeof row === 'object' &&
      Object.getPrototypeOf(row) === Object.prototype &&
      Object.keys(row).join('\n') === signature,
  );
  if (!uniform || names.length === 0) return undefined;
  return {
    $rows: rows.length,
    of: names.map((name) => packColumn(name, rows.map((row) => row[name]))),
  };
}

// A column may have any name, and assigning to `__proto__` would not store it.
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {value, enumerable: true, configurable: true, writable: true});
  } else {
    target[key] = value;
  }
}

function unpackRows(length: number, columns: Column[]) {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < length; i++) {
    const row: Record<string, unknown> = {};
    for (const [name, values, picks] of columns) {
      setOwn(row, name, picks !== undefined
        ? values[picks[i]!]
        : values.length === 1 ? values[0] : values[i]);
    }
    rows.push(row);
  }
  return rows;
}

/** Encodes `value`. Objects in `shared` are stored once, however often used. */
export function encode(value: unknown, shared: ReadonlySet<object> = new Set()): string {
  const indexes = new Map<object, number>();
  const stored: string[] = [];
  const write = (root: unknown): string =>
    JSON.stringify(root, function (this: Record<string, unknown>, key: string, json: unknown) {
      const raw = this[key];
      if (typeof raw === 'bigint') return {$int: String(raw)};
      if (typeof raw === 'number' && !Number.isFinite(raw)) return {$num: String(raw)};
      if (raw === null || typeof raw !== 'object') return json;
      if (raw !== root && shared.has(raw)) {
        let index = indexes.get(raw);
        if (index === undefined) {
          index = indexes.size;
          indexes.set(raw, index);
          stored[index] = write(raw);
        }
        return {$shared: index};
      }
      if (raw instanceof Map) return {$map: [...raw]};
      if (raw instanceof Set) return {$set: [...raw]};
      if (raw instanceof Uint8Array) return {$bytes: [...raw]};
      if (Array.isArray(raw) && raw.length > 3 && raw[0] !== null &&
          typeof raw[0] === 'object' && !Array.isArray(raw[0])) {
        return packRows(raw) ?? raw;
      }
      // Every tag starts with "$", so data with such a key is stored as pairs.
      if (!Array.isArray(raw) && Object.keys(raw).some((name) => name.startsWith('$'))) {
        return {$object: Object.entries(raw)};
      }
      return json;
    });
  const text = write(value);
  // Not one JSON document to parse at once: shared values come first.
  return `{"shared":[${stored.join(',')}],"value":${text}}`;
}

export function decode(text: string): unknown {
  const revive = (node: unknown, shared: unknown[]): unknown => {
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item) => revive(item, shared));
    const tagged = node as Record<string, unknown>;
    if ('$int' in tagged) return BigInt(tagged.$int as string);
    if ('$num' in tagged) return Number(tagged.$num);
    if ('$shared' in tagged) return resolve(tagged.$shared as number);
    if ('$map' in tagged) return new Map(revive(tagged.$map, shared) as [unknown, unknown][]);
    if ('$set' in tagged) return new Set(revive(tagged.$set, shared) as unknown[]);
    if ('$bytes' in tagged) return new Uint8Array(tagged.$bytes as number[]);
    if ('$rows' in tagged) {
      return unpackRows(tagged.$rows as number, revive(tagged.of, shared) as Column[]);
    }
    const pairs = '$object' in tagged ? tagged.$object as [string, unknown][] : Object.entries(tagged);
    const out: Record<string, unknown> = {};
    for (const [key, item] of pairs) setOwn(out, key, revive(item, shared));
    return out;
  };
  const {shared, value} = JSON.parse(text) as {shared: unknown[]; value: unknown};
  const resolved = new Map<number, unknown>();
  const resolve = (index: number): unknown => {
    if (!resolved.has(index)) resolved.set(index, revive(shared[index], shared));
    return resolved.get(index);
  };
  return revive(value, shared);
}

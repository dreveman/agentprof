// SPDX-License-Identifier: Apache-2.0
// Query engines of a report: one that asks a trace processor while the report
// is made, one that remembers what was asked, and one that answers from that.
import protobuf from 'protobufjs/minimal';
import type {QueryEngine} from '../core/embedder/agentprof_view_host';
import {
  createQueryResult,
  NUM,
  NUM_NULL,
  type QueryResult,
  type SpecType,
  type SqlValue,
} from '../trace_processor/query_result';
import type {SavedTable, SqlCell} from './codec';

// Fields of TraceProcessorRpc in trace_processor.proto. Encoding this one
// request by hand avoids bundling all of Perfetto's protos.
const SEQ = 1;
const REQUEST = 2;
const FATAL_ERROR = 5;
const QUERY_ARGS = 103;
const QUERY_RESULT = 203;
const TPM_QUERY_STREAMING = 3;

export function encodeQuery(sql: string, seq: number): Uint8Array {
  const rpc = protobuf.Writer.create()
    .uint32((SEQ << 3) | 0)
    .int64(seq)
    .uint32((REQUEST << 3) | 0)
    .int32(TPM_QUERY_STREAMING)
    .uint32((QUERY_ARGS << 3) | 2)
    .fork()
    .uint32((1 << 3) | 2)
    .string(sql)
    .ldelim()
    .finish();
  return protobuf.Writer.create().uint32((1 << 3) | 2).bytes(rpc).finish();
}

/** Talks to `trace_processor server stdio` through the given transport. */
export class RpcEngine implements QueryEngine {
  private seq = 0;
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array();
  private failure?: string;
  private readonly pending: ReturnType<typeof createQueryResult>[] = [];

  constructor(private readonly send: (data: Uint8Array) => void) {}

  query(sql: string): Promise<QueryResult> {
    const result = createQueryResult({query: sql});
    if (this.failure !== undefined) {
      result.setError(this.failure);
    } else {
      this.pending.push(result);
      this.send(encodeQuery(sql, this.seq++));
    }
    return result;
  }

  /** Fails all queries, for example when the trace processor exits. */
  fail(reason: string): void {
    this.failure = reason;
    for (const result of this.pending.splice(0)) result.setError(reason);
  }

  receive(data: Uint8Array): void {
    const joined = new Uint8Array(this.buffer.length + data.length);
    joined.set(this.buffer);
    joined.set(data, this.buffer.length);
    let start = 0;
    for (;;) {
      const end = this.message(joined, start);
      if (end === undefined) break;
      start = end;
    }
    this.buffer = joined.slice(start);
  }

  // Handles the message at `start` and returns where it ends, or undefined
  // when some of it hasn't arrived.
  private message(bytes: Uint8Array<ArrayBuffer>, start: number): number | undefined {
    if (start >= bytes.length) return undefined;
    let length = 0;
    let at = start + 1;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++];
      if (byte === undefined) return undefined;
      length += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) break;
    }
    const end = at + length;
    if (end > bytes.length) return undefined;
    // Results keep a view of the bytes they were read from.
    const reader = protobuf.Reader.create(bytes.slice(at, end));
    while (reader.pos < reader.len) {
      const tag = reader.uint32();
      if (tag >>> 3 === FATAL_ERROR) this.fail(reader.string());
      else if (tag >>> 3 === QUERY_RESULT) {
        const result = this.pending[0];
        result?.appendResultBatch(reader.bytes().slice());
        if (result?.isComplete()) this.pending.shift();
      } else reader.skipType(tag & 7);
    }
    return end;
  }
}

class SavedResult {
  constructor(private readonly table: SavedTable) {}

  columns(): string[] {
    return this.table.columns;
  }

  numRows(): number {
    return this.table.rows.length;
  }

  iter<T extends SpecType>(spec: T) {
    const {columns, rows} = this.table;
    const row = Object.create(null) as Record<string, unknown>;
    let index = 0;
    const load = () => {
      const cells = rows[index];
      if (cells === undefined) return;
      for (const name of columns) {
        const cell = cells[name]!;
        const type = (spec as Record<string, unknown>)[name];
        // Integers arrive as bigint unless the caller asked for numbers.
        row[name] =
          typeof cell === 'bigint' && (type === NUM || type === NUM_NULL)
            ? Number(cell)
            : cell;
      }
    };
    load();
    const get = (name: string) => row[name] as SqlValue;
    return new Proxy(row, {
      get: (_, name) =>
        name === 'valid'
          ? () => index < rows.length
          : name === 'next'
            ? () => {
                index++;
                load();
              }
            : name === 'get'
              ? get
              : row[name as string],
    });
  }

  maybeFirstRow<T extends SpecType>(spec: T) {
    return this.table.rows.length > 0 ? this.iter(spec) : undefined;
  }

  firstRow<T extends SpecType>(spec: T) {
    if (this.table.rows.length === 0) throw new Error('The query returned no rows.');
    return this.iter(spec);
  }
}

function toResult(table: SavedTable): QueryResult {
  return new SavedResult(table) as unknown as QueryResult;
}

/** Answers from queries that ran while the report was made. */
export class SavedEngine implements QueryEngine {
  constructor(private readonly tables: ReadonlyMap<string, SavedTable>) {}

  async query(sql: string): Promise<QueryResult> {
    const table = this.tables.get(sql);
    if (table === undefined) throw new Error('This detail is not included in the report.');
    return toResult(table);
  }
}

/** Runs each query once and keeps its result. */
export class RecordingEngine implements QueryEngine {
  readonly tables = new Map<string, SavedTable>();

  constructor(private readonly engine: QueryEngine) {}

  async query(sql: string): Promise<QueryResult> {
    let table = this.tables.get(sql);
    if (table === undefined) {
      const result = await this.engine.query(sql);
      const columns = result.columns();
      const rows: Record<string, SqlCell>[] = [];
      for (const it = result.iter({}); it.valid(); it.next()) {
        rows.push(Object.fromEntries(columns.map((name) => [name, it.get(name)])));
      }
      table = {columns, rows};
      this.tables.set(sql, table);
    }
    return toResult(table);
  }
}

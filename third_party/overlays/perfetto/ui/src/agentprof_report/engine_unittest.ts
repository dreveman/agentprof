// SPDX-License-Identifier: Apache-2.0
import protobuf from 'protobufjs/minimal';
import {expect, test, vi} from 'vitest';
import protos from '../protos';
import {LONG, NUM, STR_NULL} from '../trace_processor/query_result';
import {encodeQuery, RecordingEngine, RpcEngine, SavedEngine} from './engine';

/** A response of the trace processor with one row: an integer, a float, a text and a NULL. */
function response(columns: string[], value: number, last = true): Uint8Array {
  const batch = protobuf.Writer.create()
    .uint32((1 << 3) | 2).fork().int32(2).int32(3).int32(4).int32(1).ldelim()
    .uint32((2 << 3) | 2).fork().int64(value).ldelim()
    .uint32((3 << 3) | 2).fork().double(1.5).ldelim()
    .uint32((5 << 3) | 2).string('text\0')
    .uint32((6 << 3) | 0).bool(last)
    .finish();
  const result = protobuf.Writer.create();
  for (const name of columns) result.uint32((1 << 3) | 2).string(name);
  result.uint32((3 << 3) | 2).bytes(batch);
  const rpc = protobuf.Writer.create()
    .uint32((1 << 3) | 0).int64(1).uint32((3 << 3) | 0).int32(3)
    .uint32((203 << 3) | 2).bytes(result.finish()).finish();
  return protobuf.Writer.create().uint32((1 << 3) | 2).bytes(rpc).finish();
}
const COLUMNS = ['i', 'f', 's', 'n'];

test('requests are what the trace processor expects', () => {
  const [message] = protos.TraceProcessorRpcStream.decode(encodeQuery('SELECT 1', 300)).msg;
  expect(message!.request).toBe(protos.TraceProcessorRpc.TraceProcessorMethod.TPM_QUERY_STREAMING);
  expect(message!.queryArgs?.sqlQuery).toBe('SELECT 1');
  expect(Number(message!.seq)).toBe(300);
});

test('responses may arrive in pieces, and several at once', async () => {
  const send = vi.fn();
  const engine = new RpcEngine(send);
  const results = [engine.query('a'), engine.query('b')];
  expect(send).toHaveBeenCalledTimes(2);
  // The first result has two batches. Only the first one names the columns.
  const bytes = [response(COLUMNS, 7, false), response([], 8), response(COLUMNS, 9)].flatMap((part) => [...part]);
  for (let i = 0; i < bytes.length; i += 5) engine.receive(new Uint8Array(bytes.slice(i, i + 5)));
  const [a, b] = await Promise.all(results);
  const it = a!.iter({i: NUM, f: NUM, n: STR_NULL});
  expect([it.i, it.f, it.n, it.get('s')]).toEqual([7, 1.5, null, 'text']);
  it.next();
  expect(it.i).toBe(8);
  it.next();
  expect(it.valid()).toBe(false);
  expect(b!.iter({i: LONG}).i).toBe(9n);
});

test('when the trace processor stops, waiting and later queries fail', async () => {
  const engine = new RpcEngine(() => {});
  const waiting = engine.query('SELECT 1');
  engine.fail('It stopped.');
  await expect(waiting).rejects.toThrow('It stopped.');
  await expect(engine.query('SELECT 2')).rejects.toThrow('It stopped.');
});

test('a report answers the queries that ran while it was made, and no others', async () => {
  const live = new RpcEngine(() => live.receive(response(COLUMNS, 7)));
  const query = vi.spyOn(live, 'query');
  const recording = new RecordingEngine(live);
  await recording.query('SELECT a');
  await recording.query('SELECT a');
  expect(query).toHaveBeenCalledTimes(1);

  const saved = await new SavedEngine(recording.tables).query('SELECT a');
  expect(saved.columns()).toEqual(COLUMNS);
  expect(saved.numRows()).toBe(1);
  // As with the real engine, integers are bigint unless a number is asked for.
  expect(saved.iter({}).get('i')).toBe(7n);
  expect(saved.iter({i: NUM}).i).toBe(7);
  expect(saved.firstRow({f: NUM}).f).toBe(1.5);
  await expect(new SavedEngine(recording.tables).query('SELECT b')).rejects.toThrow('not included');
});

// SPDX-License-Identifier: Apache-2.0
// Made-up traces for browser tests of what no example has: more turns than one
// page shows, and several ranks.
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {agentTrace, trainingTrace} from './bench-sql-traces.ts';

const directory = resolve(import.meta.dir, '../artifacts/examples');
await mkdir(directory, {recursive: true});
for (const [name, trace] of [['many-turns', agentTrace(4)], ['four-ranks', trainingTrace(1)]] as const) {
  const path = resolve(directory, `${name}.pftrace`);
  await writeFile(path, trace);
  console.log(path);
}

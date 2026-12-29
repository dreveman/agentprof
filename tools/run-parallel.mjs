// SPDX-License-Identifier: Apache-2.0
import {availableParallelism} from 'node:os';

/** Runs independent checks side by side, and prints how long each took. A check
 * needs its own browser context. Leaves room for the browser and for the other checks. */
export async function runParallel(checks, workers = Math.min(8, Math.max(1, availableParallelism() - 2))) {
  const waiting = Object.entries(checks);
  const work = async () => {
    for (let next; (next = waiting.shift());) {
      const [name, check] = next;
      const started = performance.now();
      try {
        const detail = await check();
        console.log(`  ${name}: ${detail ? `${detail}, ` : ''}${Math.round((performance.now() - started) / 1000)} s`);
      } catch (error) {
        waiting.length = 0;
        error.message = `${name}: ${error.message}`;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({length: workers}, work));
}

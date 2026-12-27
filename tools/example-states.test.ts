// SPDX-License-Identifier: Apache-2.0
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {exampleStatesModule, STATES_MODULE} from './example-states.ts';

test('the bundled example states are current', () => {
  // Run npm run trace:example after changing a file in examples/*/states/.
  expect(readFileSync(STATES_MODULE, 'utf8')).toBe(exampleStatesModule());
});

// SPDX-License-Identifier: Apache-2.0
import {z} from 'zod';
import {SettingsManagerImpl} from '../settings_manager';
import {enableSplitViewByDefault} from './agentprof_split_view';

// Starts the UI's settings from what the browser stored on the last visit.
function start(stored: Record<string, unknown>) {
  const settings = new SettingsManagerImpl({
    load: () => stored,
    save: (values) => {
      stored = {...values};
    },
  });
  settings.register({
    id: 'splitSecondaryPages',
    name: 'Split view',
    description: '',
    schema: z.boolean(),
    defaultValue: false,
  });
  enableSplitViewByDefault(settings);
  const setting = settings.get<boolean>('splitSecondaryPages')!;
  return {setting, reload: () => start(stored)};
}

test('the split view is on until the user turns it off', () => {
  const first = start({});
  expect(first.setting.get()).toBe(true);
  expect(first.reload().setting.get()).toBe(true);

  first.setting.set(false);
  const second = first.reload();
  expect(second.setting.get()).toBe(false);

  second.setting.set(true);
  expect(second.reload().setting.get()).toBe(true);

  // Resetting settings brings back our default on the next visit.
  second.setting.reset();
  expect(second.reload().setting.get()).toBe(true);
});

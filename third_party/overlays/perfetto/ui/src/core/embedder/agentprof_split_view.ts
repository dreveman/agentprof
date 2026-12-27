// SPDX-License-Identifier: Apache-2.0
import type {SettingsManagerImpl} from '../settings_manager';

const SPLIT_VIEW_SETTING = 'splitSecondaryPages';

/**
 * Turn on the split view, which Perfetto leaves off, unless the user chose a
 * value. isDefault can't tell: it is also true when the user turned it off.
 */
export function enableSplitViewByDefault(
  settings: Pick<SettingsManagerImpl, 'get' | 'getStore'>,
): void {
  if (settings.getStore()[SPLIT_VIEW_SETTING] !== undefined) return;
  settings.get<boolean>(SPLIT_VIEW_SETTING)?.set(true);
}

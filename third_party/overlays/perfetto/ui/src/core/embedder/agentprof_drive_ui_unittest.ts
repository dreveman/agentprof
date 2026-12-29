// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {z} from 'zod';
import type {App} from '../../public/app';
import {SettingsManagerImpl} from '../settings_manager';
import {
  isDriveEnabled,
  OPEN_FROM_DRIVE_COMMAND,
  SHARE_COMMAND,
} from '../../plugins/dev.agentprof.Agentprof/drive';
import {AgentprofHomePage} from './agentprof_home_page';
import {AgentprofActions} from './agentprof_topbar';

const CLIENT_ID = ['123456789012', 'abc123.apps.googleusercontent.com'].join('-');
const API_KEY = ['AIza', 'made-up-key-for-tests-0123456789ab'].join('-');

function makeApp(options: {
  readonly driveConfigured?: boolean;
  readonly trace?: {readonly downloadable: boolean};
} = {}) {
  let stored: Record<string, unknown> = {};
  const settings = new SettingsManagerImpl({
    load: () => stored,
    save: (values) => {
      stored = {...values};
    },
  });
  settings.register({
    id: 'dev.agentprof.Agentprof#DriveClientId',
    name: 'Client ID',
    description: '',
    schema: z.string(),
    defaultValue: options.driveConfigured ? CLIENT_ID : '',
  });
  settings.register({
    id: 'dev.agentprof.Agentprof#DriveApiKey',
    name: 'API key',
    description: '',
    schema: z.string(),
    defaultValue: options.driveConfigured ? API_KEY : '',
  });
  settings.register({
    id: 'theme',
    name: 'Theme',
    description: '',
    schema: z.string(),
    defaultValue: 'light',
  });
  const ran: string[] = [];
  const commandIds = new Set([OPEN_FROM_DRIVE_COMMAND, SHARE_COMMAND]);
  const trace = options.trace
    ? ({
        traceInfo: {
          uuid: 'trace-1',
          downloadable: options.trace.downloadable,
        },
        commands: {hasCommand: () => false},
        settings,
      } as unknown as App['trace'])
    : undefined;
  const app = {
    settings,
    trace,
    commands: {
      hasCommand: (id: string) => commandIds.has(id),
      runCommand: (id: string) => {
        ran.push(id);
      },
    },
    getCurrentRoute: () => ({page: trace ? '/viewer' : '/', subpage: ''}),
    raf: {scheduleFullRedraw: () => {}},
    navigate: () => {},
    closeCurrentTrace: () => {},
  } as unknown as App;
  return {app, settings, ran};
}

test('home page shows Open from Google Drive button only when Google Drive is configured', () => {
  const {app, settings, ran} = makeApp({driveConfigured: false});
  const root = document.createElement('div');
  const recentProvider = {
    getRecentTraces: () => [],
    openRecentTrace: () => {},
  };

  expect(isDriveEnabled(app)).toBe(false);
  m.render(root, m(AgentprofHomePage, {app, recentProvider}));
  expect(root.querySelector('.ap-home__open')).not.toBeNull();
  expect(root.querySelector('.ap-home__open-drive')).toBeNull();

  settings.get<string>('dev.agentprof.Agentprof#DriveClientId')!.set(CLIENT_ID);
  settings.get<string>('dev.agentprof.Agentprof#DriveApiKey')!.set(API_KEY);
  expect(isDriveEnabled(app)).toBe(true);
  m.render(root, m(AgentprofHomePage, {app, recentProvider}));
  const driveBtn = root.querySelector<HTMLButtonElement>('.ap-home__open-drive');
  expect(driveBtn).not.toBeNull();
  expect(driveBtn?.textContent).toContain('Open from Google Drive');
  driveBtn?.click();
  expect(ran).toEqual([OPEN_FROM_DRIVE_COMMAND]);
});

test('top bar shows a direct Share button when a downloadable trace is loaded', () => {
  // jsdom lacks ResizeObserver; stub it for AgentprofActions.
  const prevResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  try {
    const empty = makeApp({trace: undefined});
    const root = document.createElement('div');
    m.render(root, m(AgentprofActions, {app: empty.app}));
    expect(
      root.querySelector(
        '.ap-navigation-actions > button[aria-label="Share with Google Drive"]',
      ),
    ).toBeNull();

    const loaded = makeApp({trace: {downloadable: true}});
    m.render(root, m(AgentprofActions, {app: loaded.app}));
    const shareBtn = root.querySelector<HTMLButtonElement>(
      '.ap-navigation-actions > button[aria-label="Share with Google Drive"]',
    );
    expect(shareBtn).not.toBeNull();
    shareBtn?.click();
    expect(loaded.ran).toEqual([SHARE_COMMAND]);

    const nonDownloadable = makeApp({trace: {downloadable: false}});
    m.render(root, m(AgentprofActions, {app: nonDownloadable.app}));
    expect(
      root.querySelector(
        '.ap-navigation-actions > button[aria-label="Share with Google Drive"]',
      ),
    ).toBeNull();
  } finally {
    globalThis.ResizeObserver = prevResizeObserver;
  }
});

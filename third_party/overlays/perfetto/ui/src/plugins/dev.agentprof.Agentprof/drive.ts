// SPDX-License-Identifier: Apache-2.0
// Shares traces and UI states with Google Drive, using the user's own Google
// Cloud project. Nothing from Google is loaded until someone uses this.
import m from 'mithril';
import {AppImpl} from '../../core/app_impl';
import type {App} from '../../public/app';
import {promptModal, showModal} from '../../widgets/modal';
import {GoogleDrive} from './drive_google';
import {browseDrive, openDriveLink} from './drive_open';
import {
  DriveSettings,
  parseDriveLink,
  parseProject,
  withoutDriveLink,
} from './drive_project';
import {showSetup} from './drive_setup';
import {showShare} from './drive_share';
import {registerReportViewer} from './report_viewer';
import './drive.scss';

export const OPEN_FROM_DRIVE_COMMAND = 'dev.agentprof.OpenFromGoogleDrive';
export const SHARE_COMMAND = 'dev.agentprof.ShareWithGoogleDrive';

/** Whether Google Drive is configured in the user's UI settings. */
export function isDriveEnabled(app: App): boolean {
  if (!app.commands.hasCommand(OPEN_FROM_DRIVE_COMMAND)) return false;
  const clientId =
    app.settings.get<string>('dev.agentprof.Agentprof#DriveClientId')?.get() ??
    '';
  const apiKey =
    app.settings.get<string>('dev.agentprof.Agentprof#DriveApiKey')?.get() ??
    '';
  return parseProject({clientId, apiKey}) !== undefined;
}

export function registerDrive(app: App): DriveSettings {
  const settings = new DriveSettings(app);
  registerReportViewer(app, OPEN_FROM_DRIVE_COMMAND);
  app.commands.registerCommand({
    id: 'dev.agentprof.SetUpGoogleDrive',
    name: 'Agent Profiler: Set up Google Drive',
    callback: () => showSetup(settings),
  });
  app.commands.registerCommand({
    id: OPEN_FROM_DRIVE_COMMAND,
    name: 'Agent Profiler: Open from Google Drive',
    callback: () => openFromDrive(settings),
  });
  app.commands.registerCommand({
    id: SHARE_COMMAND,
    name: 'Agent Profiler: Share with Google Drive',
    callback: async () => {
      if (AppImpl.instance.trace === undefined) return;
      const drive = await loadDrive(settings);
      if (drive !== undefined) showShare(drive);
    },
  });
  const link = parseDriveLink(window.location.search);
  if (link !== undefined) {
    void openDriveLink(link, settings).then(() => {
      // Keep the link for another try if the recording didn't open.
      if (AppImpl.instance.trace === undefined) return;
      window.history.replaceState(
        null,
        '',
        withoutDriveLink(window.location.href),
      );
    });
  }
  return settings;
}

/** Loads Google's scripts for the user's project, or asks to set one up. */
export async function loadDrive(
  settings: DriveSettings,
): Promise<GoogleDrive | undefined> {
  const project = await settings.project();
  if (project === undefined) {
    void showSetup(settings);
    return undefined;
  }
  return GoogleDrive.load(project).catch(() => {
    void showModal({
      key: 'AgentprofDriveScripts',
      title: 'Google Drive is not available',
      content: m(
        'p',
        'Google’s scripts could not be loaded. A content blocker or the network may stop them.',
      ),
      buttons: [{text: 'OK', primary: true}],
    });
    return undefined;
  });
}

async function openFromDrive(settings: DriveSettings): Promise<void> {
  const drive = await loadDrive(settings);
  if (drive === undefined) return;
  const answer = await promptModal({
    key: 'AgentprofDriveBrowse',
    title: 'Open from Google Drive',
    content: m(
      'p',
      'Select a recording or an evidence report. To see a recording as someone saved it, select its .ui-state.json file too.',
    ),
    buttons: [
      {text: 'Select files', value: 'select', primary: true},
      {text: 'Cancel', value: 'cancel'},
    ],
  });
  if (answer === 'select') await browseDrive(drive);
}

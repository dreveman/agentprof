// SPDX-License-Identifier: Apache-2.0
// Shares traces and UI states with Google Drive, using the user's own Google
// Cloud project. Nothing from Google is loaded until someone uses this.
import type {App} from '../../public/app';
import {DriveSettings} from './drive_project';
import {showSetup} from './drive_setup';
import './drive.scss';

export function registerDrive(app: App): void {
  const settings = new DriveSettings(app);
  app.commands.registerCommand({
    id: 'dev.agentprof.SetUpGoogleDrive',
    name: 'Agent Profiler: Set up Google Drive',
    callback: () => showSetup(settings),
  });
}

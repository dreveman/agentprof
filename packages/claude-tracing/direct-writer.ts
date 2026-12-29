// SPDX-License-Identifier: Apache-2.0
import {initializeDirectCapture, finishDirectCapture} from './direct-journal.ts';
import {
  autoUploadTrace,
  dismissDriveSetup,
  driveConfigPath,
  formatDriveStatus,
  readDriveConfig,
} from '../agent-tracing/drive.ts';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const [command, path] = process.argv.slice(2);
try {
  if (!['init', 'finish', 'finalize', 'worker', 'drive-status', 'drive-dismiss'].includes(command ?? '') ||
      (['finish', 'finalize', 'worker'].includes(command ?? '') && !path))
    throw new Error('Usage: direct-writer.mjs init [OUTPUT] | finish CAPTURE_DIRECTORY | drive-status | drive-dismiss');
  if (command === 'drive-status') {
    console.log(JSON.stringify({text: formatDriveStatus(readDriveConfig(), driveConfigPath())}));
  } else if (command === 'drive-dismiss') {
    const file = dismissDriveSetup();
    console.log(JSON.stringify({dismissed: true, text: `Google Drive startup hint hidden (${file}).`}));
  } else if (command === 'finalize' || command === 'finish') {
    // A one-shot converter can finish after Claude's short session.end deadline.
    // No collector or long-lived service is needed.
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'worker', path!], {detached: true, windowsHide: true, stdio: 'ignore'});
    await new Promise<void>((resolve, reject) => {child.once('spawn', resolve); child.once('error', reject);});
    if (command === 'finalize') {
      child.unref();
      console.log(JSON.stringify({saving: true}));
    } else {
      // The manual control waits, but its converter also survives interruption.
      const code = await new Promise<number | null>(resolve => child.once('exit', resolve));
      if (code !== 0) throw new Error(readFileSync(join(path!, 'error.txt'), 'utf8').trim());
      console.log(readFileSync(join(path!, 'summary.json'), 'utf8'));
    }
  } else if (command === 'init') {
    console.log(JSON.stringify(initializeDirectCapture(path)));
  } else {
    const summary = finishDirectCapture(path!);
    const upload = await autoUploadTrace(summary.output);
    const finalSummary = {
      ...summary,
      ...(upload.uploaded && upload.link ? {driveLink: upload.link, driveFileId: upload.fileId} : {}),
      ...(upload.warning ? {driveWarning: upload.warning} : {}),
    };
    if (upload.uploaded || upload.warning) {
      writeFileSync(join(path!, 'summary.json'), JSON.stringify(finalSummary, null, 2) + '\n', {mode: 0o600});
    }
    console.log(JSON.stringify(finalSummary));
  }
} catch (error) {
  if (command === 'worker' && path) {
    try {writeFileSync(join(path, 'error.txt'), String(error) + '\n', {mode: 0o600});} catch {}
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

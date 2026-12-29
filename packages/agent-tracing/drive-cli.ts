// SPDX-License-Identifier: Apache-2.0
// Standalone CLI for configuring Google Drive, authenticating a Desktop OAuth
// client for local auto-uploads, and uploading traces or UI state files.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {
  canUploadToDrive,
  DEFAULT_UI_ORIGIN,
  dismissDriveSetup,
  driveConfigPath,
  driveProjectNumber,
  formatDriveLink,
  formatDriveStatus,
  loginWithLoopbackOAuth,
  normalizeUiOrigin,
  readDriveConfig,
  refreshAccessToken,
  uploadFileToDrive,
  validateApiKey,
  validateWebClientId,
  writeDriveConfig,
} from './drive.ts';

const USAGE = `Configure Google Drive sharing and optional automatic trace uploads for Agent Profiler.

Usage:
  agentprof-drive setup [--no-browser]
  agentprof-drive status [--json]
  agentprof-drive configure [--web-client ID] [--api-key KEY] [--ui-origin URL]
                            [--desktop-client ID] [--desktop-secret SECRET]
                            [--folder-id ID] [--auto-upload | --no-auto-upload]
  agentprof-drive login [--no-browser] [--timeout SECONDS]
  agentprof-drive upload <trace.pftrace|report.html> [--state <ui-state.json>] [--json]
  agentprof-drive dismiss
`;

function promptLine(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({input: process.stdin, output: process.stdout});
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function waitForPastedUrl(): {readonly promise: Promise<string | undefined>; readonly cancel: () => void} {
  if (!process.stdin.isTTY) {
    return {promise: new Promise(() => {}), cancel: () => {}};
  }
  const rl = createInterface({input: process.stdin, output: process.stdout});
  let settled = false;
  const promise = new Promise<string | undefined>((resolve) => {
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || settled) return;
      settled = true;
      rl.close();
      resolve(trimmed);
    });
    rl.once('close', () => {
      if (!settled) {
        settled = true;
        resolve(undefined);
      }
    });
  });
  return {
    promise,
    cancel() {
      if (!settled) {
        settled = true;
        rl.close();
      }
    },
  };
}

function openInBrowser(url: string): void {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(opener, args, {detached: true, stdio: 'ignore'});
    child.once('error', () => {});
    child.unref();
  } catch {}
}

function readFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0) return undefined;
  const val = args[idx + 1];
  if (val === undefined || val.startsWith('--')) throw new Error(`Missing value for ${name}`);
  args.splice(idx, 2);
  return val;
}

function takeFlag(args: string[], name: string): boolean {
  const idx = args.indexOf(name);
  if (idx < 0) return false;
  args.splice(idx, 1);
  return true;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args.shift();
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    return;
  }

  if (command === 'status') {
    const asJson = takeFlag(args, '--json');
    const file = driveConfigPath();
    const config = readDriveConfig();
    if (asJson) {
      console.log(JSON.stringify({
        configPath: file,
        configured: Boolean(config.webClientId && config.apiKey),
        webClientId: config.webClientId ?? null,
        apiKeySet: Boolean(config.apiKey),
        uiOrigin: config.uiOrigin ?? DEFAULT_UI_ORIGIN,
        desktopClientId: config.desktopClientId ?? null,
        signedIn: canUploadToDrive(config),
        autoUpload: config.autoUpload === true,
        folderId: config.folderId ?? null,
        dismissed: config.dismissed === true,
      }, null, 2));
    } else {
      console.log(formatDriveStatus(config, file));
    }
    return;
  }

  if (command === 'dismiss') {
    const file = dismissDriveSetup();
    console.log(`Startup Google Drive hint dismissed (${file}).`);
    return;
  }

  if (command === 'configure') {
    const current = readDriveConfig();
    const webClientId = readFlag(args, '--web-client');
    const apiKey = readFlag(args, '--api-key');
    const uiOrigin = readFlag(args, '--ui-origin');
    const desktopClientId = readFlag(args, '--desktop-client');
    const desktopClientSecret = readFlag(args, '--desktop-secret');
    const folderId = readFlag(args, '--folder-id');
    const enableAuto = takeFlag(args, '--auto-upload');
    const disableAuto = takeFlag(args, '--no-auto-upload');
    if (enableAuto && disableAuto) throw new Error('Pass only one of --auto-upload or --no-auto-upload.');
    if (args.length > 0) throw new Error(`Unknown arguments: ${args.join(' ')}`);

    if (webClientId !== undefined) {
      const problem = validateWebClientId(webClientId);
      if (problem) throw new Error(`Invalid --web-client: ${problem}`);
    }
    if (apiKey !== undefined) {
      const problem = validateApiKey(apiKey);
      if (problem) throw new Error(`Invalid --api-key: ${problem}`);
    }
    if (desktopClientId !== undefined) {
      const problem = validateWebClientId(desktopClientId);
      if (problem) throw new Error(`Invalid --desktop-client: ${problem}`);
    }

    const next = {
      ...current,
      ...(webClientId !== undefined ? {webClientId: webClientId.trim()} : {}),
      ...(apiKey !== undefined ? {apiKey: apiKey.trim()} : {}),
      ...(uiOrigin !== undefined ? {uiOrigin: normalizeUiOrigin(uiOrigin)} : {}),
      ...(desktopClientId !== undefined ? {desktopClientId: desktopClientId.trim()} : {}),
      ...(desktopClientSecret !== undefined ? {desktopClientSecret: desktopClientSecret.trim()} : {}),
      ...(folderId !== undefined ? {folderId: folderId.trim() || undefined} : {}),
      ...(enableAuto ? {autoUpload: true} : disableAuto ? {autoUpload: false} : {}),
      dismissed: false,
    };
    const webProj = driveProjectNumber(next.webClientId);
    const deskProj = driveProjectNumber(next.desktopClientId);
    if (webProj && deskProj && webProj !== deskProj) {
      console.error(
        `Warning: web client project (${webProj}) and desktop client project (${deskProj}) differ. ` +
          'Put both OAuth clients in the same Google Cloud project so ui.agentprof.dev can open uploaded traces.',
      );
    }
    const file = writeDriveConfig(next);
    console.log(`Saved Google Drive configuration: ${formatDriveStatus(next, file)}`);
    return;
  }

  if (command === 'setup') {
    const noBrowser = takeFlag(args, '--no-browser');
    const current = readDriveConfig();
    console.log('Agent Profiler Google Drive setup (credentials are saved locally with 0600 permissions).\n');
    const webClientInput = await promptLine(`Web client ID${current.webClientId ? ` [${current.webClientId}]` : ''}: `);
    const webClientId = webClientInput || current.webClientId;
    if (!webClientId) throw new Error('Web client ID is required.');
    const webErr = validateWebClientId(webClientId);
    if (webErr) throw new Error(`Invalid Web client ID: ${webErr}`);

    const apiKeyInput = await promptLine(`Restricted API key${current.apiKey ? ' [keep existing]' : ''}: `);
    const apiKey = apiKeyInput || current.apiKey;
    if (!apiKey) throw new Error('API key is required.');
    const keyErr = validateApiKey(apiKey);
    if (keyErr) throw new Error(`Invalid API key: ${keyErr}`);

    const originInput = await promptLine(`Agent Profiler UI origin [${current.uiOrigin ?? DEFAULT_UI_ORIGIN}]: `);
    const uiOrigin = normalizeUiOrigin(originInput || current.uiOrigin || DEFAULT_UI_ORIGIN);

    const autoAnswer = (await promptLine('Enable automatic private uploads of recorded traces to Google Drive? [Y/n]: ')).toLowerCase();
    const wantAuto = autoAnswer === '' || autoAnswer === 'y' || autoAnswer === 'yes';

    let desktopClientId = current.desktopClientId;
    let desktopClientSecret = current.desktopClientSecret;
    let refreshToken = current.refreshToken;
    if (wantAuto) {
      const deskInput = await promptLine(`Desktop client ID${current.desktopClientId ? ` [${current.desktopClientId}]` : ''}: `);
      desktopClientId = deskInput || current.desktopClientId;
      if (!desktopClientId) throw new Error('Desktop client ID is required for automatic uploads.');
      const deskErr = validateWebClientId(desktopClientId);
      if (deskErr) throw new Error(`Invalid Desktop client ID: ${deskErr}`);

      const secInput = await promptLine(`Desktop client secret${current.desktopClientSecret ? ' [keep existing]' : ''}: `);
      desktopClientSecret = secInput || current.desktopClientSecret;
      const webProj = driveProjectNumber(webClientId);
      const deskProj = driveProjectNumber(desktopClientId);
      if (webProj && deskProj && webProj !== deskProj) {
        console.error(
          `Warning: web client project (${webProj}) and desktop client project (${deskProj}) differ. ` +
            'Keep both clients in the same project so ui.agentprof.dev can open uploaded traces.',
        );
      }
      const manual = waitForPastedUrl();
      try {
        const tokens = await loginWithLoopbackOAuth({
          desktopClientId,
          desktopClientSecret,
          manualCallbackPromise: manual.promise,
          onAuthUrl(url) {
            console.log('\nOpen this URL in your browser to authorize Google Drive uploads (drive.file scope only):');
            console.log(`\n  ${url}\n`);
            console.log('If you are on a remote SSH host and your browser redirects to an unreachable http://127.0.0.1:... page,');
            console.log('copy that full redirected URL from your browser address bar and paste it here, then press Enter:\n');
            if (!noBrowser) openInBrowser(url);
          },
        });
        refreshToken = tokens.refreshToken;
      } finally {
        manual.cancel();
      }
    }
    const next = {
      ...current,
      webClientId: webClientId.trim(),
      apiKey: apiKey.trim(),
      uiOrigin,
      ...(desktopClientId ? {desktopClientId: desktopClientId.trim()} : {}),
      ...(desktopClientSecret ? {desktopClientSecret: desktopClientSecret.trim()} : {}),
      ...(refreshToken ? {refreshToken} : {}),
      autoUpload: wantAuto,
      dismissed: false,
    };
    const file = writeDriveConfig(next);
    console.log(`\nSaved Google Drive configuration: ${formatDriveStatus(next, file)}`);
    return;
  }

  if (command === 'login') {
    const noBrowser = takeFlag(args, '--no-browser');
    const timeoutRaw = readFlag(args, '--timeout');
    const timeoutMs = timeoutRaw ? Number(timeoutRaw) * 1000 : 180_000;
    if (!(timeoutMs > 0)) throw new Error('--timeout must be a positive number of seconds.');
    const config = readDriveConfig();
    if (!config.desktopClientId) {
      throw new Error('Set --desktop-client (and --desktop-secret) first with `agentprof-drive configure`.');
    }
    const manual = waitForPastedUrl();
    try {
      const {refreshToken} = await loginWithLoopbackOAuth({
        desktopClientId: config.desktopClientId,
        desktopClientSecret: config.desktopClientSecret,
        manualCallbackPromise: manual.promise,
        timeoutMs,
        onAuthUrl(url) {
          console.log('Open this URL in your browser to authorize Google Drive uploads (drive.file scope only):');
          console.log(`\n  ${url}\n`);
          console.log('If you are on a remote SSH host and your browser redirects to an unreachable http://127.0.0.1:... page,');
          console.log('copy that full redirected URL from your browser address bar and paste it here, then press Enter:\n');
          if (!noBrowser) openInBrowser(url);
        },
      });
      const updated = {...config, refreshToken, dismissed: false};
      const file = writeDriveConfig(updated);
      console.log(`Signed in to Google Drive: ${formatDriveStatus(updated, file)}`);
    } finally {
      manual.cancel();
    }
    return;
  }

  if (command === 'upload') {
    const stateFile = readFlag(args, '--state');
    const asJson = takeFlag(args, '--json');
    const targetFile = args.shift();
    if (!targetFile || args.length > 0) throw new Error('Usage: agentprof-drive upload <trace.pftrace|report.html> [--state <ui-state.json>] [--json]');
    if (!existsSync(targetFile)) throw new Error(`File not found: ${targetFile}`);
    if (stateFile && /\.html?$/i.test(targetFile)) {
      throw new Error('--state is only supported for trace recordings, not HTML reports.');
    }
    if (stateFile && !existsSync(stateFile)) throw new Error(`UI state file not found: ${stateFile}`);
    const config = readDriveConfig();
    const accessToken = await refreshAccessToken(config);
    const trace = await uploadFileToDrive(targetFile, {folderId: config.folderId, accessToken});
    const state = stateFile
      ? await uploadFileToDrive(stateFile, {folderId: config.folderId, mimeType: 'application/json', accessToken})
      : undefined;
    const link = formatDriveLink({
      traceId: trace.id,
      traceResourceKey: trace.resourceKey,
      stateId: state?.id,
      stateResourceKey: state?.resourceKey,
      webClientId: config.webClientId,
      apiKey: config.apiKey,
      uiOrigin: config.uiOrigin,
    });
    if (asJson) {
      console.log(JSON.stringify({trace, ...(state ? {state} : {}), link}, null, 2));
    } else {
      console.log(`Uploaded ${trace.name} (${trace.id})${state ? ` + ${state.name} (${state.id})` : ''}`);
      console.log(link);
    }
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

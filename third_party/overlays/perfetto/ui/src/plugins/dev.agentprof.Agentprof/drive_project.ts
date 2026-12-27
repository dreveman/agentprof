// SPDX-License-Identifier: Apache-2.0
// The Google Cloud project that Google Drive support uses. Agent Profiler has
// none of its own: people who share traces bring theirs. Its two values are not
// secret. Every website that uses Google sign-in shows them to its visitors, and
// Google accepts them only from the web addresses that the project allows.
import {z} from 'zod';
import type {App} from '../../public/app';
import type {Setting} from '../../public/settings';

export interface DriveProject {
  readonly clientId: string;
  readonly apiKey: string;
}

const CLIENT_ID = /^(\d{6,20})(-[a-z0-9]+)?\.apps\.googleusercontent\.com$/;
const API_KEY = /^[\w-]{20,100}$/;

/** A file at the root of the UI, for people who host it themselves. */
export const CONFIG_FILE = 'agentprof-drive.json';

/** The project's number. It is the first part of the client ID. */
export function projectNumber({clientId}: DriveProject): string {
  return CLIENT_ID.exec(clientId)?.[1] ?? '';
}

/** What is wrong with the values, or undefined if they look right. */
export function projectProblem({
  clientId,
  apiKey,
}: DriveProject): string | undefined {
  if (!CLIENT_ID.test(clientId)) {
    return 'The client ID should look like 123456789012-abc123.apps.googleusercontent.com.';
  }
  if (!API_KEY.test(apiKey)) {
    return 'The API key should be about 39 letters, digits, dashes and underscores.';
  }
  return undefined;
}

export function parseProject(value: unknown): DriveProject | undefined {
  const parsed = z
    .object({clientId: z.string().trim(), apiKey: z.string().trim()})
    .safeParse(value);
  return parsed.success && projectProblem(parsed.data) === undefined
    ? parsed.data
    : undefined;
}

export class DriveSettings {
  readonly clientId: Setting<string>;
  readonly apiKey: Setting<string>;
  private hosted?: Promise<DriveProject | undefined>;

  constructor(app: App) {
    const register = (name: string, id: string, description: string) =>
      app.settings.register({
        id: `dev.agentprof.Agentprof#Drive${id}`,
        name: `Google Drive: ${name}`,
        description,
        schema: z.string(),
        defaultValue: '',
      });
    this.clientId = register(
      'Client ID',
      'ClientId',
      'The OAuth client ID of your Google Cloud project, for sharing traces ' +
        'with Google Drive. Ends with .apps.googleusercontent.com.',
    );
    this.apiKey = register(
      'API key',
      'ApiKey',
      'An API key of the same project that allows the Google Drive API and the ' +
        'Google Picker API, and only the web address of this page.',
    );
  }

  /** The values as they were entered, which can be wrong. */
  entered(): DriveProject {
    return {
      clientId: this.clientId.get().trim(),
      apiKey: this.apiKey.get().trim(),
    };
  }

  /** The user's project, or else the one of whoever hosts the UI. */
  async project(): Promise<DriveProject | undefined> {
    return parseProject(this.entered()) ?? (this.hosted ??= readHosted());
  }
}

async function readHosted(): Promise<DriveProject | undefined> {
  try {
    const response = await fetch(new URL(CONFIG_FILE, document.baseURI));
    return response.ok ? parseProject(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

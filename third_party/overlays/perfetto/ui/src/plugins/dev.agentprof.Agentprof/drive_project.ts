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
  if (/^GOCSPX-/i.test(apiKey)) {
    return 'That looks like an OAuth client secret (GOCSPX-...), not an API key (AIza...). Copy the API key from APIs & Services → Credentials.';
  }
  if (!API_KEY.test(apiKey)) {
    return 'The API key should start with AIza... (about 39 letters, digits, dashes and underscores).';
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
  private readonly accepted: Setting<string[]>;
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
    this.accepted = app.settings.register({
      id: 'dev.agentprof.Agentprof#DriveAcceptedProjects',
      name: 'Google Drive: Accepted projects',
      description: 'Projects from links that the user agreed to use.',
      schema: z.array(z.string()),
      defaultValue: [],
      headless: true,
    });
  }

  /** The values as they were entered, which can be wrong. */
  entered(): DriveProject {
    return {
      clientId: this.clientId.get().trim(),
      apiKey: this.apiKey.get().trim(),
    };
  }

  /** Whether the user set up this project, or agreed to use it before. */
  async isAccepted({clientId}: DriveProject): Promise<boolean> {
    return (
      this.accepted.get().includes(clientId) ||
      (await this.project())?.clientId === clientId
    );
  }

  accept({clientId}: DriveProject): void {
    this.accepted.set([...new Set([...this.accepted.get(), clientId])]);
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

/** What a link to Google Drive opens. */
export interface DriveLink {
  readonly trace: DriveFile;
  /** The saved UI state, a file next to the trace. */
  readonly state?: DriveFile;
  /** The project of whoever made the link. Without one, the user's own. */
  readonly project?: DriveProject;
}

export interface DriveFile {
  readonly id: string;
  /** Some files need it when they are opened with a link. */
  readonly resourceKey?: string;
}

const zDriveId = z.string().regex(/^[\w-]{1,200}$/);
// Google Drive's own "Open with" links have the same format.
const zLinkState = z.object({
  ids: z.array(zDriveId).min(1).max(2),
  resourceKeys: z.record(z.string(), zDriveId).optional(),
});

/** Reads the part of a link after the question mark. */
export function parseDriveLink(search: string): DriveLink | undefined {
  const params = new URLSearchParams(search);
  let state: unknown;
  try {
    state = JSON.parse(params.get('state') ?? '');
  } catch {
    return undefined;
  }
  const parsed = zLinkState.safeParse(state);
  if (!parsed.success) return undefined;
  const {ids, resourceKeys} = parsed.data;
  const [trace, uiState] = ids.map((id) => ({
    id,
    resourceKey: resourceKeys?.[id],
  }));
  return {
    trace: trace!,
    state: uiState,
    project: parseProject({
      clientId: params.get('drive_client'),
      apiKey: params.get('drive_key'),
    }),
  };
}

export function driveLink(
  {trace, state, project}: DriveLink,
  page = window.location.origin + window.location.pathname,
): string {
  const files = state === undefined ? [trace] : [trace, state];
  const keys = files.filter(({resourceKey}) => resourceKey !== undefined);
  const url = new URL(page);
  url.search = '';
  url.hash = '';
  url.searchParams.set(
    'state',
    JSON.stringify({
      ids: files.map(({id}) => id),
      ...(keys.length > 0 && {
        resourceKeys: Object.fromEntries(
          keys.map(({id, resourceKey}) => [id, resourceKey]),
        ),
      }),
    }),
  );
  if (project !== undefined) {
    url.searchParams.set('drive_client', project.clientId);
    url.searchParams.set('drive_key', project.apiKey);
  }
  return url.toString();
}

/** The page's address without its link to Google Drive. */
export function withoutDriveLink(address: string): string {
  const url = new URL(address);
  for (const name of ['state', 'drive_client', 'drive_key']) {
    url.searchParams.delete(name);
  }
  return url.toString();
}

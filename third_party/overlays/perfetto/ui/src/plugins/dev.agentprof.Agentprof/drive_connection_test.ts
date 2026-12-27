// SPDX-License-Identifier: Apache-2.0
// Finds out which part of a Google Cloud project is not set up yet.
import {driveRequest, GoogleDrive, type GoogleError, signInProblem} from './drive_google';
import {type DriveProject, projectNumber, projectProblem} from './drive_project';

export interface TestStep {
  readonly name: string;
  readonly problem?: string;
}

const STEPS = ['Values', 'Google sign-in', 'Google Drive API', 'API key'];

/** Runs the steps in order, and stops at the first problem. `drive` must be
 * loaded already if the values are right, so that sign-in can open a window. */
export async function testConnection(
  project: DriveProject,
  drive: GoogleDrive | undefined,
  origin = window.location.origin,
): Promise<TestStep[]> {
  const steps: TestStep[] = [];
  const check = (problem: string | undefined) => {
    steps.push({name: STEPS[steps.length]!, problem});
    return problem === undefined;
  };
  if (!check(projectProblem(project))) return steps;

  const signedIn = drive && (await drive.signIn());
  if (signedIn === undefined) {
    check('Google’s sign-in script could not be loaded. A content blocker or the network may stop it.');
    return steps;
  }
  if (!signedIn.ok) {
    const {type} = signedIn.error;
    check(
      signInProblem(signedIn.error) +
        (type === 'popup_closed' || type === 'error'
          ? ` If Google showed “origin_mismatch”, add ${origin} to the authorized JavaScript origins of the OAuth client.` +
            ' If it showed “invalid_client”, check the client ID.' +
            ' If it said that access is blocked, add your account as a test user on the consent screen.'
          : ''),
    );
    return steps;
  }
  check(undefined);

  const number = projectNumber(project);
  const listed = await driveRequest({token: signedIn.value}, '', {
    pageSize: '1',
    fields: 'files(id)',
  });
  if (!check(listed.ok ? undefined : apiProblem(listed.error, number))) {
    return steps;
  }

  // Asks for a file that doesn't exist. A working key gives "not found".
  const answer = await driveRequest({apiKey: project.apiKey}, '/none', {
    fields: 'id',
  });
  check(
    answer.ok || answer.error.status === 404
      ? undefined
      : keyProblem(answer.error, number, origin),
  );
  return steps;
}

function apiProblem({reason, message}: GoogleError, number: string): string {
  return reason === 'SERVICE_DISABLED' || reason === 'accessNotConfigured'
    ? `The Google Drive API is off in project ${number}. Turn it on, and wait a few minutes.`
    : message;
}

function keyProblem(
  {reason, message}: GoogleError,
  number: string,
  origin: string,
): string {
  switch (reason) {
    case 'API_KEY_INVALID':
      return 'Google doesn’t know this API key. Copy it again.';
    case 'API_KEY_HTTP_REFERRER_BLOCKED':
      return `The API key doesn’t allow this page. Add ${origin}/* to its websites.`;
    case 'API_KEY_SERVICE_BLOCKED':
      return 'The API key doesn’t allow the Google Drive API. Add it to the APIs of the key.';
    case 'SERVICE_DISABLED':
    case 'accessNotConfigured':
      return `The API key belongs to a project where the Google Drive API is off. It should belong to project ${number}.`;
    default:
      return message;
  }
}

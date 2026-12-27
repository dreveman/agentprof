// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {Button, ButtonVariant} from '../../widgets/button';
import {Icon} from '../../widgets/icon';
import {showModal} from '../../widgets/modal';
import {TextInput} from '../../widgets/text_input';
import {testConnection, type TestStep} from './drive_connection_test';
import {GoogleDrive} from './drive_google';
import {type DriveSettings, projectProblem} from './drive_project';

const GUIDE =
  'https://github.com/dreveman/agentprof/blob/main/docs/google-drive.md';

/** Asks for the user's Google Cloud project, and tests it. */
export function showSetup(settings: DriveSettings): Promise<void> {
  return showModal({
    key: 'AgentprofDriveSetup',
    title: 'Set up Google Drive',
    icon: 'add_to_drive',
    content: () => m(Setup, {settings}),
    buttons: [{text: 'Done', primary: true}],
  });
}

class Setup implements m.ClassComponent<{settings: DriveSettings}> {
  private drive?: GoogleDrive;
  private loading?: string;
  private testing = false;
  private steps: TestStep[] = [];

  // Google's scripts must be there before the click on "Test connection".
  private prepare(settings: DriveSettings) {
    const project = settings.entered();
    const key = `${project.clientId} ${project.apiKey}`;
    if (this.loading === key || projectProblem(project)) return;
    this.loading = key;
    this.drive = undefined;
    void GoogleDrive.load(project)
      .then((drive) => {
        if (this.loading === key) this.drive = drive;
      })
      .catch(() => {})
      .finally(() => m.redraw());
  }

  private async test(settings: DriveSettings) {
    this.testing = true;
    this.steps = [];
    this.steps = await testConnection(settings.entered(), this.drive);
    this.testing = false;
    m.redraw();
  }

  view({attrs: {settings}}: m.CVnode<{settings: DriveSettings}>) {
    this.prepare(settings);
    const field = (setting: DriveSettings['clientId'], label: string) =>
      m(
        'label.ap-drive__field',
        m('span', label),
        m(TextInput, {
          value: setting.get(),
          onInput: (value: string) => {
            setting.set(value.trim());
            this.steps = [];
          },
        }),
      );
    const passed =
      this.steps.length > 0 && this.steps.every(({problem}) => !problem);
    return m(
      '.ap-drive',
      m(
        'p',
        'Sharing uses your own Google Cloud project, so your files stay between you, Google and the people you share with. Setting it up takes some steps in Google’s console. ',
        m(
          'a',
          {href: GUIDE, target: '_blank', rel: 'noopener'},
          'Read the guide',
        ),
        ', or ask a coding agent with the ',
        m('code', 'agentprof'),
        ' skill to “set up Google Drive for Agent Profiler”.',
      ),
      field(settings.clientId, 'Client ID'),
      field(settings.apiKey, 'API key'),
      m(Button, {
        label: this.testing ? 'Testing…' : 'Test connection',
        icon: 'network_check',
        variant: ButtonVariant.Outlined,
        disabled: this.testing,
        onclick: () => void this.test(settings),
      }),
      this.steps.length > 0 &&
        m(
          'ul.ap-drive__steps',
          {role: 'status'},
          this.steps.map(({name, problem}) =>
            m(
              'li',
              m(Icon, {icon: problem ? 'error' : 'check_circle'}),
              m('span', m('strong', name), problem && `: ${problem}`),
            ),
          ),
        ),
      passed &&
        m(
          'p',
          'This works. The Google Picker API can’t be tested here. If the file picker shows an error later, turn that API on too.',
        ),
    );
  }
}

// SPDX-License-Identifier: Apache-2.0
import m from 'mithril';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {buildReport} from '../../agentprof_report/document';
import {ReportSource} from '../../agentprof_report/elements';
import {SavedEngine} from '../../agentprof_report/engine';
import type {SavedTable} from '../../agentprof_report/codec';
import type {App} from '../../public/app';
import {
  clearOpenReport,
  extractReportDriveLink,
  extractReportTitle,
  getOpenReport,
  isEvidenceReportHtml,
  openEvidenceReport,
  ReportViewerPage,
} from './report_viewer';

const DRIVE_TRACE_URL =
  'https://ui.agentprof.dev/?state=%7B%22ids%22%3A%5B%22trace1%22%5D%7D&drive_client=123';

async function makeSampleReportHtml(): Promise<string> {
  const tables = new Map<string, SavedTable>([
    ['SELECT n', {columns: ['n'], rows: [{n: 42.5}]}],
    ['SELECT a, b', {columns: ['a', 'b'], rows: [{a: 'Bash', b: 120}]}],
  ]);
  const source = new ReportSource(
    new SavedEngine(tables),
    false,
    async () => ({state: '{}'}),
  );
  const {html} = await buildReport(
    source,
    `<h1>Latency &amp; speed</h1>
<p>Total time was <ap-value digits="1" unit=" s">SELECT n</ap-value>.</p>
<p><ap-link label="Inspect trace"></ap-link></p>
<ap-table title="Tools" columns="a:Tool,b:Calls:number">SELECT a, b</ap-table>
<script>window.__reportXss = true;</script>
<img src="https://evil.example/pixel.png" onerror="window.__reportXss = true">
<a href="javascript:alert(1)">bad-link</a>`,
    {script: 'window.__inlineBundleRan = true;', style: ''},
    {trace: 'run.pftrace', sha256: 'abc123', created: '2026-12-29'},
    async () => ({
      ui: 'https://ui.agentprof.dev/',
      recording: {
        id: 'rec-1',
        file: 'run.pftrace',
        drive: '?state=%7B%22ids%22%3A%5B%22trace1%22%5D%7D&drive_client=123',
      },
    }),
  );
  return html;
}

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
  clearOpenReport();
});

afterEach(() => {
  m.render(root, []);
  root.remove();
  clearOpenReport();
  vi.restoreAllMocks();
});

test('isEvidenceReportHtml accepts generated reports and rejects arbitrary HTML', async () => {
  const html = await makeSampleReportHtml();
  expect(isEvidenceReportHtml(html)).toBe(true);
  expect(isEvidenceReportHtml('\uFEFF\n' + html)).toBe(true);
  expect(isEvidenceReportHtml('<!doctype html><html><body><h1>Random page</h1></body></html>')).toBe(false);
  expect(isEvidenceReportHtml('<html><script id="report-data"></script></html>')).toBe(false);
  expect(isEvidenceReportHtml('not html at all')).toBe(false);
});

test('extractReportTitle and extractReportDriveLink parse metadata safely', async () => {
  const html = await makeSampleReportHtml();
  expect(extractReportTitle(html, 'fallback.html')).toBe('Latency & speed');
  expect(extractReportTitle('<!doctype html><html><head></head></html>', 'fallback.html')).toBe('fallback.html');
  expect(extractReportDriveLink(html)).toBe(DRIVE_TRACE_URL);

  const evil = html.replace(/class="report-(?:drive-)?link" href="[^"]+"/, 'class="report-link" href="javascript:alert(1)"');
  expect(extractReportDriveLink(evil)).toBeUndefined();
});

test('ReportViewerPage renders empty state, then trusted elements with stripped scripts and toolbar controls', async () => {
  const html = await makeSampleReportHtml();
  const navigate = vi.fn();
  const closeCurrentTrace = vi.fn();
  const scheduleFullRedraw = vi.fn();
  const runCommand = vi.fn();
  const app = {
    trace: {traceInfo: {uuid: 'prev'}},
    navigate,
    closeCurrentTrace,
    raf: {scheduleFullRedraw},
    commands: {
      hasCommand: (id: string) => id === 'dev.agentprof.OpenFromGoogleDrive',
      runCommand,
    },
  } as unknown as App;

  m.render(
    root,
    m(ReportViewerPage, {
      app,
      openFromDriveCommandId: 'dev.agentprof.OpenFromGoogleDrive',
    }),
  );
  expect(root.textContent).toContain('No evidence report is open');

  openEvidenceReport(app, {
    title: 'Latency & speed',
    fileName: 'latency-report.html',
    html,
    driveFile: {id: 'report-1'},
    driveLink: DRIVE_TRACE_URL,
    reportUrl: 'https://ui.agentprof.dev/?state=%7B%22ids%22%3A%5B%22report-1%22%5D%7D',
  });
  expect(closeCurrentTrace).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith('#!/report');
  expect(getOpenReport()?.fileName).toBe('latency-report.html');

  m.render(
    root,
    m(ReportViewerPage, {
      app,
      openFromDriveCommandId: 'dev.agentprof.OpenFromGoogleDrive',
    }),
  );

  // Trusted report elements mounted cleanly without executing any script from the HTML.
  expect(root.querySelector('.report-value')?.textContent).toBe('42.5 s');
  expect(root.querySelector('.ap-custom-table')?.textContent).toContain('Bash');
  expect(root.querySelector('.ap-report-viewer__body script')).toBeNull();
  expect(root.querySelector('.ap-report-viewer__body img')).toBeNull();
  expect(root.querySelector('#report-needs-script')).toBeNull();
  const badLink = [...root.querySelectorAll('.ap-report-viewer__body a')].find(
    (a) => a.textContent === 'bad-link',
  );
  expect(badLink?.getAttribute('href')).toBeNull();

  // Header & controls.
  expect(root.querySelector('.ap-report-viewer__title')?.textContent).toBe('Latency & speed');
  expect(root.querySelector('.ap-report-viewer__badge')?.textContent).toBe('latency-report.html');
  const buttons = [...root.querySelectorAll('button')];
  expect(buttons.some((b) => b.textContent?.includes('Open recording'))).toBe(true);
  expect(buttons.some((b) => b.textContent?.includes('Copy link'))).toBe(true);
  expect(buttons.some((b) => b.textContent?.includes('Download HTML'))).toBe(true);

  const closeBtn = buttons.find((b) => b.textContent?.includes('Close'));
  expect(closeBtn).toBeDefined();
  closeBtn?.click();
  expect(getOpenReport()).toBeUndefined();
  expect(navigate).toHaveBeenLastCalledWith('#!/');
});

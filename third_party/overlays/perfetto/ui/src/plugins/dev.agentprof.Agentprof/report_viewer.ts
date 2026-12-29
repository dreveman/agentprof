// SPDX-License-Identifier: Apache-2.0
// Displays an Agent Profiler evidence report fetched from Google Drive
// directly in ui.agentprof.dev using the UI's own trusted element renderers
// (no untrusted script from the file is ever executed).
import m from 'mithril';
import {decode} from '../../agentprof_report/codec';
import type {ReportData} from '../../agentprof_report/document';
import {ELEMENTS, type ReportPage} from '../../agentprof_report/elements';
import {SavedEngine} from '../../agentprof_report/engine';
import {type LinkTarget, UiTab} from '../../agentprof_report/links';
import {download} from '../../base/download_utils';
import type {ViewHost} from '../../core/embedder/agentprof_view_host';
import type {App} from '../../public/app';
import {Button, ButtonVariant} from '../../widgets/button';
import {CopyToClipboardButton} from '../../widgets/copy_to_clipboard_button';
import {Icon} from '../../widgets/icon';
import type {ProfilerSpanData} from '../org.pytorch.PyTorchProfiler/overview_data';
import {SpanViews} from '../org.pytorch.PyTorchProfiler/profile_views';
import type {DriveFile} from './drive_project';
import {navigateHome} from './navigation';
import './report_viewer.scss';

export const REPORT_ROUTE = '/report';
export const MAX_REPORT_BYTES = 64 * 1024 * 1024;

export interface OpenReport {
  readonly key: string;
  readonly title: string;
  readonly fileName: string;
  readonly html: string;
  readonly driveFile?: DriveFile;
  readonly driveLink?: string;
  readonly reportUrl?: string;
}

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'article', 'b', 'blockquote', 'br', 'caption', 'code', 'dd',
  'details', 'div', 'dl', 'dt', 'em', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'header', 'hr', 'i', 'li', 'main', 'mark', 'ol', 'p', 'pre', 's',
  'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul',
]);

// Elements that stand in for standalone profiler pages inside a report.
const REPORT_PAGES: Readonly<Record<string, readonly string[]>> = {
  '/pytorch/accelerator': ['kernels', 'accelerators'],
  '/pytorch/functions': ['functions'],
  '/pytorch/operators': ['operators'],
};

const EVENT_TABLES = new Set(['slice', 'gpu_slice', 'thread_slice']);

let currentReport: OpenReport | undefined;
let reportCounter = 0;

function decodeBasicEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
    ({amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'"})[name]!,
  );
}

/** Whether `html` looks like an Agent Profiler evidence report produced by buildReport(). */
export function isEvidenceReportHtml(html: string): boolean {
  const trimmed = html.replace(/^\uFEFF/, '').trimStart();
  return (
    /^<!doctype\s+html>/i.test(trimmed) &&
    trimmed.includes('<script type="application/json" id="report-data">') &&
    trimmed.includes('<script type="text/markdown" id="agent-report">')
  );
}

/** Reads the `<title>` of an evidence report, falling back to the filename. */
export function extractReportTitle(html: string, fallback: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = match
    ? decodeBasicEntities(match[1]!.replace(/<[^>]+>/g, '')).trim()
    : '';
  return title || fallback;
}

/** Reads the recording deep link embedded by buildReport() when built with Drive. */
export function extractReportDriveLink(html: string): string | undefined {
  const match =
    /<a\b[^>]*class="report-(?:drive-)?link"[^>]*href="([^"]+)"/i.exec(html) ??
    /<a\b[^>]*href="([^"]+)"[^>]*class="report-(?:drive-)?link"/i.exec(html);
  if (!match) return undefined;
  const href = decodeBasicEntities(match[1]!).trim();
  return safeHref(href, false);
}

function safeHref(raw: string, allowHash = true): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (allowHash && trimmed.startsWith('#')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const source = node as Element;
  if (source.id === 'report-needs-script') return null;
  const tag = source.tagName.toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) return null;

  const clean = targetDoc.createElement(tag);
  const className = source.getAttribute('class');
  if (className) clean.setAttribute('class', className);
  const dataAp = source.getAttribute('data-ap');
  if (dataAp && /^e\d+$/.test(dataAp)) clean.setAttribute('data-ap', dataAp);
  const title = source.getAttribute('title');
  if (title) clean.setAttribute('title', title);
  const ariaLabel = source.getAttribute('aria-label');
  if (ariaLabel) clean.setAttribute('aria-label', ariaLabel);
  if (tag === 'td' || tag === 'th') {
    for (const attr of ['colspan', 'rowspan']) {
      const value = source.getAttribute(attr);
      if (value && /^\d{1,3}$/.test(value)) clean.setAttribute(attr, value);
    }
  }
  if (tag === 'details' && source.hasAttribute('open')) {
    clean.setAttribute('open', '');
  }
  if (tag === 'a') {
    const href = safeHref(source.getAttribute('href') ?? '');
    if (href !== undefined) {
      clean.setAttribute('href', href);
      if (!href.startsWith('#')) {
        clean.setAttribute('target', '_blank');
        clean.setAttribute('rel', 'noopener');
      }
    }
  }
  for (const child of Array.from(source.childNodes)) {
    const sanitized = sanitizeNode(child, targetDoc);
    if (sanitized !== null) clean.appendChild(sanitized);
  }
  return clean;
}

export function getOpenReport(): OpenReport | undefined {
  return currentReport;
}

export function clearOpenReport(): void {
  currentReport = undefined;
}

export function openEvidenceReport(
  app: App,
  report: Omit<OpenReport, 'key'>,
): void {
  if (app.trace !== undefined) {
    app.closeCurrentTrace();
  }
  currentReport = {
    ...report,
    key: `${report.driveFile?.id ?? report.fileName}:${++reportCounter}`,
  };
  app.navigate(`#!${REPORT_ROUTE}`);
  app.raf.scheduleFullRedraw();
}

export function registerReportViewer(
  app: App,
  openFromDriveCommandId: string,
): void {
  app.pages.registerPage({
    route: REPORT_ROUTE,
    render: () =>
      m(ReportViewerPage, {
        app,
        openFromDriveCommandId,
      }),
  });
}

interface ReportBodyAttrs {
  readonly html: string;
  readonly onMessage: (text: string, link?: {readonly label: string; readonly href: string}) => void;
}

class ReportBody implements m.ClassComponent<ReportBodyAttrs> {
  private mountedRoots: HTMLElement[] = [];
  private uiTab?: UiTab;

  private unmountAll(): void {
    this.uiTab?.dispose();
    this.uiTab = undefined;
    for (const root of this.mountedRoots) {
      m.mount(root, null);
    }
    this.mountedRoots = [];
  }

  private renderInto(container: HTMLElement, {html, onMessage}: ReportBodyAttrs): void {
    this.unmountAll();
    container.replaceChildren();
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const dataText = parsed.getElementById('report-data')?.textContent;
    const sourceMain = parsed.querySelector('main.report') ?? parsed.body;
    if (!dataText) {
      const note = document.createElement('p');
      note.className = 'report-note';
      note.textContent = 'This evidence report is missing its embedded data payload.';
      container.appendChild(note);
      return;
    }

    let data: ReportData;
    try {
      data = decode(dataText) as ReportData;
    } catch {
      const note = document.createElement('p');
      note.className = 'report-note';
      note.textContent = 'This evidence report data could not be decoded. Download the HTML file to inspect it.';
      container.appendChild(note);
      return;
    }

    const sanitized = sanitizeNode(sourceMain, document);
    if (sanitized === null) return;
    container.appendChild(sanitized);

    const recordingDriveHref =
      data.links?.recording.drive !== undefined
        ? safeHref(`${data.links.ui}${data.links.recording.drive}`, false)
        : undefined;
    const uiLink = recordingDriveHref
      ? {label: 'Open trace in UI ↗', href: recordingDriveHref}
      : undefined;
    const tab = data.links && safeHref(data.links.ui, false)
      ? new UiTab(data.links)
      : undefined;
    this.uiTab = tab;
    const host: ViewHost = {
      engine: new SavedEngine(data.tables ?? new Map()),
      live: false,
      linked: tab !== undefined,
      open({id, table = 'slice', start, end}) {
        const copy = (reason?: string) => {
          const show = (text: string) => onMessage(reason ? `${reason} ${text}` : text, uiLink);
          if (id === undefined) {
            show(
              start === undefined
                ? 'Open the recording to see this.'
                : `Timestamp in the trace: ${start}`,
            );
            return;
          }
          const reference = `${table} ${id}`;
          navigator.clipboard?.writeText(reference).then(
            () => show(`Copied event ID: ${reference}`),
            () => show(`Event ID: ${reference}`),
          ) ?? show(`Event ID: ${reference}`);
        };
        let target: LinkTarget | undefined;
        if (id !== undefined) {
          target = EVENT_TABLES.has(table) ? tab?.event(id) : undefined;
        } else if (start !== undefined && end !== undefined) {
          target = {range: {start: String(start), end: String(end)}};
        }
        if (tab === undefined || target === undefined) copy();
        else tab.show(target, copy);
      },
      openPage(route) {
        const names = REPORT_PAGES[route] ?? [];
        const id = Object.keys(data.items ?? {}).find((key) =>
          names.includes(data.items[key]!.name),
        );
        const element = id
          ? container.querySelector(`[data-ap="${id}"]`)
          : null;
        if (element === null) {
          onMessage('This detail is not included in the report.');
        } else {
          element.scrollIntoView({behavior: 'smooth'});
        }
      },
    };
    const views = new Map<ProfilerSpanData, SpanViews>();
    const page: ReportPage = {
      host,
      spanViews(span) {
        let view = views.get(span);
        if (view === undefined) views.set(span, (view = new SpanViews(host)));
        return view;
      },
      showInUi: (target) => tab?.show(target, (reason) => onMessage(reason, uiLink)),
    };

    for (const root of Array.from(container.querySelectorAll<HTMLElement>('[data-ap]'))) {
      const id = root.dataset.ap;
      const item = id ? data.items?.[id] : undefined;
      if (item === undefined) continue;
      const element = ELEMENTS[item.name];
      if (element === undefined) {
        root.textContent = `Element <ap-${item.name}> is not supported in this version of Agent Profiler. Use Download HTML to view it.`;
        continue;
      }
      m.mount(root, {
        view: () => element.view(item.data as never, page, item.request),
      });
      this.mountedRoots.push(root);
    }
  }

  oncreate({dom, attrs}: m.CVnodeDOM<ReportBodyAttrs>) {
    this.renderInto(dom as HTMLElement, attrs);
  }

  onremove() {
    this.unmountAll();
  }

  view() {
    return m('.ap-report-viewer__body');
  }
}

interface ReportViewerAttrs {
  readonly app: App;
  readonly openFromDriveCommandId: string;
}

export class ReportViewerPage implements m.ClassComponent<ReportViewerAttrs> {
  private statusMessage?: {
    readonly text: string;
    readonly link?: {readonly label: string; readonly href: string};
  };
  private hideTimer?: ReturnType<typeof setTimeout>;

  private showMessage = (
    text: string,
    link?: {readonly label: string; readonly href: string},
  ): void => {
    this.statusMessage = {text, link};
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.statusMessage = undefined;
      m.redraw();
    }, link ? 6000 : 3000);
    m.redraw();
  };

  onremove() {
    clearTimeout(this.hideTimer);
  }

  view({attrs: {app, openFromDriveCommandId}}: m.CVnode<ReportViewerAttrs>) {
    const report = currentReport;
    if (report === undefined) {
      return m(
        'main.ap-report-viewer.ap-report-viewer--empty',
        m(
          '.ap-report-viewer__empty-card',
          m(Icon, {icon: 'description', className: 'ap-report-viewer__empty-icon'}),
          m('h1', 'No evidence report is open'),
          m(
            'p',
            'Open a report link from Google Drive, or choose a report file from your Drive.',
          ),
          m(
            '.ap-report-viewer__empty-actions',
            app.commands.hasCommand(openFromDriveCommandId) &&
              m(Button, {
                label: 'Open from Google Drive',
                icon: 'add_to_drive',
                variant: ButtonVariant.Filled,
                onclick: () => app.commands.runCommand(openFromDriveCommandId),
              }),
            m(Button, {
              label: 'Back to home',
              icon: 'home',
              variant: ButtonVariant.Outlined,
              onclick: () => navigateHome(app),
            }),
          ),
        ),
      );
    }

    return m(
      'main.ap-report-viewer',
      {key: report.key},
      m(
        'header.ap-report-viewer__bar',
        m(
          '.ap-report-viewer__meta',
          m(Icon, {icon: 'description', className: 'ap-report-viewer__icon'}),
          m('h1.ap-report-viewer__title', report.title),
          m('span.ap-report-viewer__badge', report.fileName),
        ),
        m(
          '.ap-report-viewer__actions',
          report.driveLink &&
            m(Button, {
              'label': 'Open recording',
              'aria-label': 'Open recording',
              'icon': 'open_in_new',
              'variant': ButtonVariant.Filled,
              'onclick': () =>
                window.open(report.driveLink, '_blank', 'noopener'),
            }),
          report.reportUrl &&
            m(CopyToClipboardButton, {
              textToCopy: report.reportUrl,
              label: 'Copy link',
              variant: ButtonVariant.Outlined,
            }),
          m(Button, {
            'label': 'Download HTML',
            'aria-label': 'Download HTML',
            'icon': 'download',
            'variant': ButtonVariant.Outlined,
            'onclick': () =>
              download({
                content: report.html,
                fileName: report.fileName,
                mimeType: 'text/html;charset=utf-8',
              }),
          }),
          m(Button, {
            'label': 'Close',
            'aria-label': 'Close',
            'icon': 'close',
            'variant': ButtonVariant.Minimal,
            'onclick': () => {
              clearOpenReport();
              navigateHome(app);
            },
          }),
        ),
      ),
      m(
        '.ap-report-viewer__scroll',
        m(ReportBody, {
          html: report.html,
          onMessage: this.showMessage,
        }),
      ),
      this.statusMessage &&
        m(
          '.report-message',
          {role: 'status'},
          this.statusMessage.text,
          this.statusMessage.link && [
            ' · ',
            m(
              'a',
              {
                href: this.statusMessage.link.href,
                target: '_blank',
                rel: 'noopener',
              },
              this.statusMessage.link.label,
            ),
          ],
        ),
    );
  }
}

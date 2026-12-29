// SPDX-License-Identifier: Apache-2.0
// Draws the elements of a report in the browser, from the data saved in it.
import m from 'mithril';
import type {ViewHost} from '../core/embedder/agentprof_view_host';
import type {ProfilerSpanData} from '../plugins/org.pytorch.PyTorchProfiler/overview_data';
import {SpanViews} from '../plugins/org.pytorch.PyTorchProfiler/profile_views';
import {decode} from './codec';
import type {ReportData} from './document';
import {ELEMENTS, type ReportPage} from './elements';
import {SavedEngine} from './engine';
import {driveAddress, type LinkTarget, UiTab} from './links';
import '../frontend/theme_provider.scss';
import '../plugins/dev.agentprof.Agentprof/overview.scss';
import '../plugins/org.pytorch.PyTorchProfiler/overview.scss';
import './report.scss';

function followColorScheme(): void {
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    document.body.classList.toggle('pf-theme-provider--dark', dark.matches);
    document.body.classList.toggle('pf-theme-provider--light', !dark.matches);
  };
  dark.addEventListener('change', apply);
  apply();
}

let hideMessage: ReturnType<typeof setTimeout> | undefined;

function showMessage(text: string, link?: {readonly label: string; readonly href: string}): void {
  let message = document.querySelector<HTMLElement>('.report-message');
  if (message === null) {
    message = document.createElement('div');
    message.className = 'report-message';
    message.setAttribute('role', 'status');
    document.body.append(message);
  }
  message.textContent = text;
  if (link !== undefined) {
    message.append(' · ');
    const anchor = document.createElement('a');
    anchor.href = link.href;
    anchor.target = '_blank';
    anchor.rel = 'noopener';
    anchor.textContent = link.label;
    message.append(anchor);
  }
  message.hidden = false;
  clearTimeout(hideMessage);
  hideMessage = setTimeout(() => {
    message.hidden = true;
  }, link ? 6000 : 3000);
}

// The elements that stand in for the profiler's pages.
const PAGES: Readonly<Record<string, readonly string[]>> = {
  '/pytorch/accelerator': ['kernels', 'accelerators'],
  '/pytorch/functions': ['functions'],
  '/pytorch/operators': ['operators'],
};

// These are parts of the same table.
const EVENT_TABLES = new Set(['slice', 'gpu_slice', 'thread_slice']);

function createHost({items, tables, links}: ReportData, tab: UiTab | undefined): ViewHost {
  const driveLink = links && driveAddress(links);
  const uiLink = driveLink ? {label: 'Open trace in UI ↗', href: driveLink} : undefined;
  return {
    engine: new SavedEngine(tables),
    live: false,
    linked: tab !== undefined,
    open({id, table = 'slice', start, end}) {
      const copy = (reason?: string) => {
        const show = (text: string) => showMessage(reason ? `${reason} ${text}` : text, uiLink);
        if (id === undefined) {
          show(start === undefined ? 'Open the trace to see this.' : `Timestamp in the trace: ${start}`);
          return;
        }
        const reference = `${table} ${id}`;
        navigator.clipboard?.writeText(reference).then(
          () => show(`Copied event ID: ${reference}`),
          () => show(`Event ID: ${reference}`),
        ) ?? show(`Event ID: ${reference}`);
      };
      let target: LinkTarget | undefined;
      if (id !== undefined) target = EVENT_TABLES.has(table) ? tab?.event(id) : undefined;
      else if (start !== undefined && end !== undefined) target = {range: {start: String(start), end: String(end)}};
      if (tab === undefined || target === undefined) copy();
      else tab.show(target, copy);
    },
    openPage(route) {
      const names = PAGES[route] ?? [];
      const id = Object.keys(items).find((key) => names.includes(items[key]!.name));
      const element = document.querySelector(`[data-ap="${id}"]`);
      if (element === null) showMessage('This detail is not included in the report.');
      else element.scrollIntoView({behavior: 'smooth'});
    },
  };
}

function start(): void {
  followColorScheme();
  const data = decode(document.getElementById('report-data')!.textContent!) as ReportData;
  const tab = data.links && new UiTab(data.links);
  const host = createHost(data, tab);
  const views = new Map<ProfilerSpanData, SpanViews>();
  const page: ReportPage = {
    host,
    spanViews(span) {
      let view = views.get(span);
      if (view === undefined) views.set(span, (view = new SpanViews(host)));
      return view;
    },
    showInUi: (target) => tab?.show(target, showMessage),
  };
  for (const root of document.querySelectorAll<HTMLElement>('[data-ap]')) {
    const item = data.items[root.dataset.ap!]!;
    const element = ELEMENTS[item.name]!;
    m.mount(root, {view: () => element.view(item.data as never, page, item.request)});
  }
  document.getElementById('report-needs-script')?.remove();
  document.documentElement.dataset.report = 'ready';
}

start();

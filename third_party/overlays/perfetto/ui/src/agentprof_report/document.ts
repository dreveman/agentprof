// SPDX-License-Identifier: Apache-2.0
// Turns the page an agent wrote into a report: finds the `ap-` elements,
// collects their data, and puts page, data, styles and script in one file.
import {encode} from './codec';
import type {SavedTable} from './codec';
import {ELEMENTS, type ReportElement, type ReportSource, type Request} from './elements';
import {tableText} from './text';

/** What the browser reads back from a report. */
export interface ReportData {
  readonly items: Readonly<Record<string, {
    readonly name: string;
    readonly request: Request;
    readonly data: unknown;
  }>>;
  readonly tables: ReadonlyMap<string, SavedTable>;
}

export interface ReportAssets {
  readonly script: string;
  readonly style: string;
}

export interface Provenance {
  readonly trace: string;
  readonly sha256: string;
  readonly created: string;
}

interface Found {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly name: string;
  readonly request: Request;
}

/** All problems of a page, so that one run is enough to fix them. */
export class ReportError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join('\n'));
  }
}

const ATTRIBUTE = /\s+([a-zA-Z][\w-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/y;

function unescape(text: string): string {
  return text.replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) =>
    ({'lt': '<', 'gt': '>', 'quot': '"', '#39': "'", 'amp': '&'})[name]!);
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) =>
    ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[char]!);
}

/** Finds the `ap-` elements of a page. HTML comments are skipped. */
export function findElements(html: string): Found[] {
  const found: Found[] = [];
  const problems: string[] = [];
  const line = (at: number) => html.slice(0, at).split('\n').length;
  const next = /<!--[\s\S]*?(?:-->|$)|<(\/?)ap-([\w-]*)/g;
  for (let match; (match = next.exec(html)); ) {
    const [text, closing, name] = match;
    if (name === undefined) continue;
    const start = match.index;
    const fail = (problem: string) => problems.push(`Line ${line(start)}: ${problem}`);
    const closingTag = `</ap-${name}>`;
    // One mistake, one message: don't also complain about the closing tag.
    const skip = () => {
      const close = html.indexOf(closingTag, start);
      const own = close >= 0 && !html.slice(start + 1, close).includes('<ap-');
      if (own) next.lastIndex = close + closingTag.length;
    };
    if (closing) {
      fail(`</ap-${name}> has no opening tag.`);
      continue;
    }
    const element = ELEMENTS[name];
    if (element === undefined) {
      fail(`Unknown element <ap-${name}>. Known elements: ${Object.keys(ELEMENTS).join(', ')}.`);
      skip();
      continue;
    }
    const params: Record<string, string> = {};
    ATTRIBUTE.lastIndex = start + text.length;
    let at = ATTRIBUTE.lastIndex;
    for (let attribute; (attribute = ATTRIBUTE.exec(html)); at = ATTRIBUTE.lastIndex) {
      const key = attribute[1]!;
      if (element.params?.[key] === undefined) {
        fail(`<ap-${name}> has no attribute "${key}". It has ${Object.keys(element.params ?? {}).join(', ')}.`);
      }
      params[key] = unescape(attribute[2] ?? attribute[3] ?? '');
    }
    const tagEnd = /\s*(\/?)>/y;
    tagEnd.lastIndex = at;
    const tag = tagEnd.exec(html);
    const end = tag && !tag[1] ? html.indexOf(closingTag, tagEnd.lastIndex) : -1;
    if (tag === null) fail(`The tag of <ap-${name}> is not closed correctly. Quote all attribute values.`);
    else if (end < 0) fail(`<ap-${name}> needs a closing tag: </ap-${name}>.`);
    if (tag === null || end < 0) {
      skip();
      continue;
    }
    // The text is taken as written, so SQL may contain < and &.
    const body = html.slice(tagEnd.lastIndex, end).trim();
    if (body !== '' && element.body === undefined) fail(`<ap-${name}> must be empty.`);
    next.lastIndex = end + closingTag.length;
    found.push({start, end: next.lastIndex, line: line(start), name, request: {params, body}});
  }
  if (problems.length > 0) throw new ReportError(problems);
  return found;
}

function titleOf(html: string): string {
  const title = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]?.replace(/<[^>]+>/g, '').trim();
  if (!title) throw new ReportError(['The page needs a heading: <h1>…</h1>.']);
  return title;
}

function placeholder(id: string, element: ReportElement): string {
  return element.inline ? `<span data-ap="${id}"></span>` : `<div class="ap-page" data-ap="${id}"></div>`;
}

export interface BuiltReport {
  readonly html: string;
  /** What each element shows, as text. */
  readonly log: string[];
}

export async function buildReport(
  source: ReportSource,
  page: string,
  assets: ReportAssets,
  provenance: Provenance,
): Promise<BuiltReport> {
  if (/<(html|head|body)[\s>]/i.test(page)) {
    throw new ReportError(['Write only the content of the page, without <html>, <head> or <body>.']);
  }
  const title = titleOf(page);
  const items: Record<string, {name: string; request: Request; data: unknown}> = {};
  const problems: string[] = [];
  const log: string[] = [];
  let body = '';
  let last = 0;
  for (const {start, end, line, name, request} of findElements(page)) {
    const element = ELEMENTS[name]!;
    const id = `e${Object.keys(items).length + 1}`;
    try {
      const data = await element.load(source, request);
      items[id] = {name, request, data};
      const text = element.text(data as never, request);
      log.push(`Line ${line}: <ap-${name}>${typeof text === 'string' ? ` = ${text}`
        : text.map((table) => `\n${tableText(table)}`.replace(/\n/g, '\n  ')).join('')}`);
    } catch (error) {
      problems.push(`Line ${line}: <ap-${name}> ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    body += page.slice(last, start) + placeholder(id, element);
    last = end;
  }
  if (problems.length > 0) throw new ReportError(problems);
  body += page.slice(last);
  const data: ReportData = {items, tables: source.saving.tables};
  // "<" is escaped so that no recorded text can end the script element.
  const json = encode(data, source.shared).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>${escapeHtml(unescape(title))}</title>
<style>${assets.style}</style>
</head>
<body class="pf-theme-provider">
<main class="report">
<p class="report-note" id="report-needs-script">The numbers, charts and tables of this report need JavaScript. If this page is a preview, download the file and open it in a browser.</p>
${body}
<footer class="report-source">
Data from ${escapeHtml(provenance.trace)} (SHA-256 ${provenance.sha256}), collected ${escapeHtml(provenance.created)} with AgentProf.
${source.includeContent
    ? 'This report can contain recorded prompts, replies, arguments and outputs.'
    : 'Recorded prompts, replies, arguments and outputs were left out.'}
</footer>
</main>
<script type="application/json" id="report-data">${json}</script>
<script>${assets.script.replace(/<\/(script)/gi, '<\\/$1')}</script>
</body>
</html>
`;
  return {html, log};
}

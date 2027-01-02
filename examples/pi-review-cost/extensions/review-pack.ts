// SPDX-License-Identifier: Apache-2.0
// Pi extension: low-cost code review.
//
// When the prompt names a git range (A..B) or commit, inject one compact package with the
// whole change, so the model needs no exploration round-trips. Everything is decided by
// file pattern or content; nothing is specific to one commit.
//
//   --review-pack          inject the change package
//   --review-one-shot      no tools, one response; skip the prompt-cache write premium, which
//                          only pays off when a later request re-reads the prefix
//   --review-flex          use OpenAI's flex service tier (half price, slower, best effort)
import {execFileSync} from 'node:child_process';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

const MAX_LINE = 160; // longer lines are embedded data, such as SVG paths
const MAX_DOC_CHARS = 700; // per documentation file
const MAX_FILE_CHARS = 60_000;
const MAX_TOTAL_CHARS = 400_000;

const SKIP = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|LICENSE[^/]*|NOTICE)$|\.(svg|png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip|gz|wasm|map|snap|pftrace)$|\.min\.(js|css)$/i;
const TEST = /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]+\.py$|[._](test|spec)\.[a-z]+$/i;
const DOC = /\.(md|mdx|rst|txt)$/i;

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore']});
}

/** Bundler output: a generated marker, or the source-path comments that Bun and esbuild write. */
function generated(text: string): boolean {
  if (/@generated|DO NOT EDIT|auto-generated file/i.test(text.slice(0, 2000))) return true;
  return (text.match(/^\/\/ (?:\.\.?\/|[\w@.-]+\/)[^\s]*\.[cm]?[jt]sx?$/gm)?.length ?? 0) >= 3;
}

const clip = (line: string) => line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}… [${line.length} chars]` : line;

/** One space per indentation level, no blank lines, imports reduced to their modules, a line number every 10 lines. */
function compact(text: string): string {
  const out: string[] = [];
  let sinceNumber = 99;
  const importLines = new Set<number>();
  const modules: string[] = [];
  for (const m of text.matchAll(/^import (?:[^;'"]*? from )?['"]([^'"]+)['"];?$/gm)) {
    const first = text.slice(0, m.index).split('\n').length - 1;
    for (let i = 0; i < m[0].split('\n').length; i++) importLines.add(first + i);
    modules.push(m[1]!);
  }
  if (modules.length) out.push(`imports: ${modules.join(', ')}`);
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim() || importLines.has(i) || /^\s*(?:\/\/|#|\/\*|--)\s*SPDX-License-Identifier/.test(raw)) return;
    const indent = /^ */.exec(raw)![0].length;
    const line = clip(' '.repeat(indent >> 1) + raw.slice(indent));
    const numbered = (i + 1) % 10 === 0 || sinceNumber >= 10;
    sinceNumber = numbered ? 1 : sinceNumber + 1;
    out.push(numbered ? `${i + 1}|${line}` : line);
  });
  return out.join('\n');
}

/** Names of the cases in a new test file: enough to judge coverage. */
function testNames(text: string): string {
  const names: string[] = [];
  text.split('\n').forEach((line, i) => {
    if (/^\s*(?:(?:test|it|describe)(?:\.\w+)*\(|(?:async )?def test_)/.test(line)) names.push(`${i + 1}|${clip(line.trim())}`);
  });
  return names.join('\n');
}

/** Diff hunks: changed lines; context and markup are cut to what identifies them. */
const trimDiff = (diff: string) => diff.split('\n').slice(4).filter(l => l.trim()).map(l =>
  l.startsWith('@@') ? l.replace(/^(@@ .*? @@).*/, '$1') : (l.startsWith(' ') || /^[+-]\s*<[/a-z]/i.test(l)) && l.length > 80 ? `${l.slice(0, 80)}…` : clip(l)).join('\n');

function buildPack(cwd: string, base: string, head: string): string {
  const range = `${base}..${head}`;
  const rows = git(cwd, ['diff', '--no-renames', '--numstat', range]).trim().split('\n').filter(Boolean).map(r => r.split('\t'));
  const status = new Map(git(cwd, ['diff', '--no-renames', '--name-status', range]).trim().split('\n').map(r => r.split('\t') as [string, string]).map(([s, p]) => [p, s]));
  const listing: string[] = [];
  const source: string[] = [];
  const tests: string[] = [];
  const docs: string[] = [];
  let total = 0;
  for (const [added, deleted, path] of rows as [string, string, string][]) {
    const kind = status.get(path) ?? 'M';
    let note = '';
    let body = '';
    const target = TEST.test(path) ? tests : DOC.test(path) ? docs : source;
    if (added === '-' || SKIP.test(path)) note = 'not shown';
    else if (kind === 'D') note = 'deleted';
    else {
      const text = git(cwd, ['show', `${head}:${path}`]);
      if (generated(text)) note = 'generated bundle, not shown';
      else if (kind === 'A' && target === tests) body = testNames(text), note = 'test names only';
      else if (kind === 'A') body = compact(text);
      else body = trimDiff(git(cwd, ['diff', '--no-renames', target === docs ? '-U0' : '-U1', range, '--', path]));
      const limit = target === docs ? MAX_DOC_CHARS : MAX_FILE_CHARS;
      if (body.length > limit) body = body.slice(0, limit), note = 'truncated';
      if (total + body.length > MAX_TOTAL_CHARS) body = '', note = 'package full, not shown';
      total += body.length;
    }
    listing.push(`${kind} +${added} -${deleted} ${path}${note ? ` (${note})` : ''}`);
    if (body) target.push(`=== ${path} (${kind === 'A' ? 'new file' : 'diff'}${note ? `, ${note}` : ''})\n${body}`);
  }
  return [
    `Change package for ${range}: ${git(cwd, ['log', '-1', '--format=%s', head]).trim()}`,
    'New files are complete at the reviewed commit. "N|" gives the line number of that line; count on from it; blank lines are dropped but counted. Modified files are diffs; @@ gives line numbers.',
    `Files:\n${listing.join('\n')}`,
    ...source, ...tests, ...docs,
  ].join('\n\n');
}

function resolveRange(cwd: string, prompt: string): [string, string] | undefined {
  const verify = (ref: string) => {
    try {
      return git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim();
    } catch {
      return undefined;
    }
  };
  const range = /([\w./@^~-]*[\w@^~])\.\.\.?([\w@][\w./@^~-]*[\w^~]|[\w@])/.exec(prompt);
  if (range && verify(range[1]!) && verify(range[2]!)) return [range[1]!, range[2]!];
  for (const [sha] of prompt.matchAll(/\b[0-9a-f]{7,40}\b/g)) if (verify(sha) && verify(`${sha}^`)) return [`${sha}^`, sha];
  return undefined;
}

export default function (pi: ExtensionAPI) {
  for (const [name, description] of [
    ['review-pack', 'Inject a compact package of the git range named in the prompt'],
    ['review-one-shot', 'Answer from the package in one response without tools'],
    ['review-flex', 'Use the OpenAI flex service tier'],
  ] as const) pi.registerFlag(name, {description, type: 'boolean', default: false});

  let packed = false;
  pi.on('before_agent_start', (event, ctx) => {
    if (!pi.getFlag('review-pack') || packed || !event.prompt) return;
    const range = resolveRange(ctx.cwd, event.prompt);
    if (!range) return;
    const content = buildPack(ctx.cwd, ...range);
    packed = true;
    if (pi.getFlag('review-one-shot')) pi.setActiveTools([]);
    return {message: {customType: 'review-pack', content, display: false}};
  });

  pi.on('before_provider_request', event => {
    const payload = event.payload as Record<string, unknown>;
    const next = {...payload};
    if (packed && pi.getFlag('review-one-shot')) next.prompt_cache_options = {mode: 'explicit'};
    if (pi.getFlag('review-flex')) next.service_tier = 'flex';
    return next;
  });
}

export {buildPack, resolveRange, compact, generated, SKIP, TEST, DOC};

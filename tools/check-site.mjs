// SPDX-License-Identifier: Apache-2.0
// Builds agentprof.dev and verifies all generated pages, internal links, images,
// search index, sitemap, and HTML entity escaping before publishing.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSite } from '../infra/agentprof.dev/build.mjs';
import { CASE_STUDIES, DOC_SECTIONS, SITE_URL } from '../infra/agentprof.dev/pages.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function resolveSiteTarget(siteDir, urlPath) {
  const clean = urlPath.split('#')[0].split('?')[0];
  const rel = clean.replace(/^\/+/, '');
  const candidates = [
    path.join(siteDir, rel),
    path.join(siteDir, rel, 'index.html'),
    path.join(siteDir, `${rel}.html`),
  ];
  return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null;
}

function listHtmlFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listHtmlFiles(full));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out.sort();
}

function main() {
  const args = process.argv.slice(2);
  let outDir = path.join(REPO_ROOT, 'site');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
  }

  buildSite(outDir);

  const requiredFiles = [
    'index.html',
    '404.html',
    'robots.txt',
    'sitemap.xml',
    '_headers',
    'examples/index.html',
    'docs/index.html',
    'assets/style.css',
    'assets/site.js',
    'assets/search_index.json',
    'assets/agentprof-icon.svg',
    ...CASE_STUDIES.flatMap((s) => [
      `examples/${s.slug}/index.html`,
      ...(s.reportSource ? [`examples/${s.slug}/report.html`] : []),
    ]),
  ];
  for (const rel of requiredFiles) {
    const abs = path.join(outDir, rel);
    assert.ok(fs.existsSync(abs) && fs.statSync(abs).size > 0, `Missing or empty required site file: ${rel}`);
  }

  // Verify every internal href="/..." and src="/..." across all HTML files resolves.
  const htmlFiles = listHtmlFiles(outDir);
  assert.ok(htmlFiles.length >= 8, `Expected at least 8 HTML files, got ${htmlFiles.length}`);

  const deadRefs = [];
  const doubleEscaped = [];
  let checkedRefs = 0;

  for (const file of htmlFiles) {
    const relFile = path.relative(outDir, file);
    // Compiled self-contained Evidence Reports embed runtime JS/data snapshots rather than site HTML.
    if (relFile.endsWith('/report.html')) continue;
    const html = fs.readFileSync(file, 'utf8');

    for (const match of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
      const target = match[1];
      if (target.startsWith('//')) continue;
      checkedRefs++;
      if (!resolveSiteTarget(outDir, target)) {
        deadRefs.push(`${relFile} -> ${target}`);
      }
    }

    const escapedMatches = html.match(/&amp;[a-zA-Z0-9#]+;/g);
    if (escapedMatches) {
      doubleEscaped.push(`${relFile}: ${[...new Set(escapedMatches)].join(', ')}`);
    }

    // Verify inlined SVGs are not corrupted by markdown emphasis/code passes.
    for (const svgMatch of html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
      assert.ok(
        !/<(?:em|strong|del|code)\b/.test(svgMatch[0]),
        `Inline SVG in ${relFile} contains unexpected markdown HTML tags`,
      );
    }
  }

  assert.deepEqual(deadRefs, [], `Broken internal links/assets:\n  ${deadRefs.join('\n  ')}`);
  assert.deepEqual(doubleEscaped, [], `Double-escaped HTML entities found:\n  ${doubleEscaped.join('\n  ')}`);

  // Verify search index covers all docs pages + examples + case studies.
  const searchIndex = JSON.parse(fs.readFileSync(path.join(outDir, 'assets/search_index.json'), 'utf8'));
  const expectedDocCount = DOC_SECTIONS.reduce((n, sec) => n + sec.items.length, 0);
  assert.equal(
    searchIndex.length,
    expectedDocCount + 1 + CASE_STUDIES.length,
    'Search index should cover all docs pages, examples, and case studies',
  );
  for (const entry of searchIndex) {
    assert.ok(resolveSiteTarget(outDir, entry.url), `Search index URL does not resolve: ${entry.url}`);
  }

  // Verify sitemap.xml entries all resolve to built pages.
  const sitemap = fs.readFileSync(path.join(outDir, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(
    locs.length,
    expectedDocCount + 2 + CASE_STUDIES.length,
    'sitemap.xml should list home, examples, case studies, and every docs page',
  );
  for (const loc of locs) {
    assert.ok(loc.startsWith(SITE_URL), `Unexpected sitemap origin: ${loc}`);
    const urlPath = loc.slice(SITE_URL.length) || '/';
    assert.ok(resolveSiteTarget(outDir, urlPath), `Sitemap URL does not resolve: ${loc}`);
  }

  console.log(
    `PASS agentprof.dev site check: ${htmlFiles.length} HTML files, ${checkedRefs} internal refs, ${searchIndex.length} indexed docs, ${locs.length} sitemap URLs`,
  );
}

main();

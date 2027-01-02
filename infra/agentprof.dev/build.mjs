// SPDX-License-Identifier: Apache-2.0
// Static site generator and dev server for agentprof.dev.
// Zero external dependencies: uses Node.js built-ins only.
//
// Usage:
//   node infra/agentprof.dev/build.mjs                 # Build into ./site
//   node infra/agentprof.dev/build.mjs --serve         # Build and serve on :8088
//   node infra/agentprof.dev/build.mjs --out dir       # Custom output dir

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderMarkdown } from './markdown.mjs';
import {
  BUNDLED_EXAMPLES,
  CASE_STUDIES,
  DOC_SECTIONS,
  REPO_URL,
  SITE_URL,
  UI_URL,
  buildDocLinkMap,
  scanStdlibModules,
} from './pages.mjs';
import {
  renderCaseStudyPage,
  renderDocsPage,
  renderExamplesPage,
  renderHomePage,
  renderNotFoundPage,
} from './templates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const ASSETS_SRC = path.join(HERE, 'assets');

// Load official Agent Profiler icon and SVG wordmark straight from the UI overlay.
function loadBrandAssets() {
  const iconPath = path.join(
    REPO_ROOT,
    'third_party/overlays/perfetto/ui/src/assets/agentprof-icon.svg',
  );
  const wordmarkPath = path.join(
    REPO_ROOT,
    'third_party/overlays/perfetto/ui/src/core/embedder/agentprof_wordmark.ts',
  );
  const iconRaw = fs
    .readFileSync(iconPath, 'utf8')
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .trim();
  const wordmarkTs = fs.readFileSync(wordmarkPath, 'utf8');
  const match = wordmarkTs.match(/AGENTPROF_WORDMARK\s*=\s*'(<svg[\s\S]*?<\/svg>)'/);
  if (!match) {
    throw new Error('Could not parse AGENTPROF_WORDMARK SVG from overlay');
  }
  const wordmarkSvg = match[1].replace('fill="white"', 'fill="currentColor"');
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="174" height="36" viewBox="0 0 174 36" class="ap-brand-svg" aria-hidden="true">${iconRaw.replace(
    '<svg ',
    '<svg x="0" y="3" width="30" height="30" ',
  )}${wordmarkSvg.replace('<svg ', '<svg x="34" ')}</svg>`;

  const diagrams = {
    architecture: loadInlineSvg(path.join(REPO_ROOT, 'docs/images/architecture.svg')),
    comparison: loadInlineSvg(path.join(REPO_ROOT, 'docs/images/comparison.svg')),
  };

  return { iconPath, iconRaw, logoSvg, diagrams };
}

function loadInlineSvg(svgPath) {
  return fs
    .readFileSync(svgPath, 'utf8')
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace('<svg ', '<svg data-inline="true" ')
    .trim();
}

// Compact PerfettoSQL module index generated directly from stdlib/ headers.
function generateSqlModulesMd(packages) {
  const tables = packages
    .map((pkg) => {
      const rows = pkg.modules
        .map((mod) => {
          const desc = (mod.description || 'PerfettoSQL module.').replace(/\|/g, '\\|');
          const count = mod.symbols.length;
          return `| [\`${mod.moduleName}\`](${REPO_URL}/blob/main/${mod.file}) | ${desc} | ${count} |`;
        })
        .join('\n');
      return `## \`${pkg.packageName}.*\`\n\n| Module | Description | Public symbols |\n| --- | --- | ---: |\n${rows}`;
    })
    .join('\n\n');

  return `# PerfettoSQL Modules

Agent Profiler ships two shared PerfettoSQL packages—\`dev.agentprof.*\` and \`org.pytorch.*\`—used identically by [ui.agentprof.dev](${UI_URL}/), the [AI analysis skills](/docs/ai-skills), and [Evidence Reports](/docs/evidence-reports).

## Example query

Follow matched model responses into SGLang steps and GPU kernels:

\`\`\`sql
INCLUDE PERFETTO MODULE dev.agentprof.inference;

SELECT s.forward_id, s.stage, s.batch_size, k.kernel_name, k.dur / 1e6 AS dur_ms
FROM dev_agentprof_inference_calls c
JOIN dev_agentprof_inference_steps s USING (file_id, rid)
LEFT JOIN dev_agentprof_inference_kernels k USING (step_id)
ORDER BY s.forward_id, k.ts
LIMIT 50;
\`\`\`

${tables}
`;
}

function buildLinkResolver(sourceFile, docLinkMap) {
  const sourceDir = sourceFile ? path.dirname(sourceFile) : '';
  return (href) => {
    if (!href || href.startsWith('#') || /^(?:https?:|mailto:)/.test(href)) {
      return href;
    }
    if (href.startsWith('/docs/') || href.startsWith('/examples/') || href === '/') {
      return href;
    }
    const [rawPath, hash] = href.split('#');
    const normalized = path.posix.normalize(
      sourceDir ? path.posix.join(sourceDir, rawPath) : rawPath,
    );
    const mapped = docLinkMap.get(normalized);
    if (mapped) {
      return hash ? `${mapped}#${hash}` : mapped;
    }
    // Fall back to GitHub repo blob for source files, examples, scripts, etc.
    const cleanRel = normalized.replace(/^\.?\//, '');
    return `${REPO_URL}/blob/main/${cleanRel}${hash ? `#${hash}` : ''}`;
  };
}

function buildImageResolver(sourceFile, copiedImages) {
  const sourceDir = sourceFile ? path.dirname(sourceFile) : '';
  return (src) => {
    if (/^(?:https?:|\/)/.test(src)) return src;
    const rel = path.posix.normalize(
      sourceDir ? path.posix.join(sourceDir, src) : src,
    );
    const abs = path.join(REPO_ROOT, rel);
    if (fs.existsSync(abs)) {
      const name = path.basename(abs);
      copiedImages.set(`assets/images/${name}`, abs);
      if (name.endsWith('.svg')) {
        return { inlineSvg: loadInlineSvg(abs) };
      }
      const darkAbs = abs.replace(/(\.[a-z]+)$/i, '-dark$1');
      if (darkAbs !== abs && fs.existsSync(darkAbs)) {
        const darkName = path.basename(darkAbs);
        copiedImages.set(`assets/images/${darkName}`, darkAbs);
        return { light: `/assets/images/${name}`, dark: `/assets/images/${darkName}` };
      }
      return `/assets/images/${name}`;
    }
    return src;
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeOut(outDir, relPath, content) {
  const dest = path.join(outDir, relPath);
  ensureDir(path.dirname(dest));
  fs.writeFileSync(dest, content);
}

function copyOut(outDir, relPath, srcAbs) {
  const dest = path.join(outDir, relPath);
  ensureDir(path.dirname(dest));
  fs.copyFileSync(srcAbs, dest);
}

export function buildSite(outDir) {
  const start = Date.now();
  fs.rmSync(outDir, { recursive: true, force: true });
  ensureDir(outDir);

  const brand = loadBrandAssets();
  const docLinkMap = buildDocLinkMap();
  const copiedImages = new Map();

  // Always bundle docs/images/* for landing page, examples, and docs.
  const docsImgDir = path.join(REPO_ROOT, 'docs/images');
  if (fs.existsSync(docsImgDir)) {
    for (const file of fs.readdirSync(docsImgDir)) {
      if (/\.(png|jpg|jpeg|webp|svg)$/i.test(file)) {
        copiedImages.set(`assets/images/${file}`, path.join(docsImgDir, file));
      }
    }
  }

  // 1. Landing page, examples gallery, case studies, and branded 404 page
  writeOut(outDir, 'index.html', renderHomePage({ brand }));
  writeOut(outDir, 'examples/index.html', renderExamplesPage({ brand }));
  writeOut(outDir, '404.html', renderNotFoundPage({ brand }));

  const sitemapPaths = ['/', '/examples/'];
  for (const study of CASE_STUDIES) {
    writeOut(outDir, `examples/${study.slug}/index.html`, renderCaseStudyPage({ brand, study }));
    sitemapPaths.push(study.url);
    if (study.reportSource) {
      copyOut(outDir, `examples/${study.slug}/report.html`, path.join(REPO_ROOT, study.reportSource));
    }
  }

  // 2. Docs pages + client-side search index
  const flatItems = [];
  for (const sec of DOC_SECTIONS) {
    for (const item of sec.items) {
      flatItems.push({ ...item, section: sec.title });
    }
  }

  const stdlibPackages = scanStdlibModules(REPO_ROOT);
  const searchDocs = [];

  for (let idx = 0; idx < flatItems.length; idx++) {
    const item = flatItems[idx];
    let rawMd = '';
    if (item.synthetic === 'sql-modules') {
      rawMd = generateSqlModulesMd(stdlibPackages);
    } else if (item.source) {
      rawMd = fs.readFileSync(path.join(REPO_ROOT, item.source), 'utf8');
    }

    const rendered = renderMarkdown(rawMd, {
      resolveLink: buildLinkResolver(item.source || '', docLinkMap),
      resolveImage: buildImageResolver(item.source || '', copiedImages),
    });

    const canonicalPath = item.slug ? `/docs/${item.slug}` : '/docs/';
    // Emit leaf docs as docs/<slug>.html so Cloudflare Pages serves /docs/<slug>
    // directly with HTTP 200 (no trailing-slash redirect, matching canonical URLs).
    const outFile = item.slug ? `docs/${item.slug}.html` : 'docs/index.html';
    sitemapPaths.push(canonicalPath);
    const prev = idx > 0
      ? {
          title: flatItems[idx - 1].title,
          href: flatItems[idx - 1].slug ? `/docs/${flatItems[idx - 1].slug}` : '/docs/',
        }
      : null;
    const next = idx + 1 < flatItems.length
      ? {
          title: flatItems[idx + 1].title,
          href: flatItems[idx + 1].slug ? `/docs/${flatItems[idx + 1].slug}` : '/docs/',
        }
      : null;

    const pageHtml = renderDocsPage({
      brand,
      title: rendered.title || item.title,
      description: rendered.plainText.slice(0, 160),
      canonicalPath,
      currentSlug: item.slug,
      html: rendered.html,
      headings: rendered.headings,
      prevPage: prev,
      nextPage: next,
      sourceFile: item.source || null,
    });

    writeOut(outDir, outFile, pageHtml);

    searchDocs.push({
      url: canonicalPath,
      title: rendered.title || item.title,
      section: item.section,
      headings: rendered.headings.map((h) => ({ id: h.id, text: h.text })),
      body: rendered.plainText.slice(0, 6000),
    });
  }

  // Add examples and case studies to search index too
  searchDocs.push({
    url: '/examples/',
    title: 'Bundled Examples',
    section: 'Examples',
    headings: BUNDLED_EXAMPLES.map((e) => ({ id: '', text: e.title })),
    body: BUNDLED_EXAMPLES.map((e) => `${e.title} ${e.description} ${e.metadata}`).join(' '),
  });
  for (const study of CASE_STUDIES) {
    searchDocs.push({
      url: study.url,
      title: study.title,
      section: 'Case Studies',
      headings: [
        { id: 'setup', text: 'Setup and autonomous loop' },
        { id: 'baseline', text: 'What the baseline trace revealed' },
        { id: 'iterations', text: 'Iteration-by-iteration cost trajectory' },
        { id: 'winning-setup', text: 'The winning Pi extension and prompt' },
        { id: 'quality', text: 'Quality verification and limits' },
      ],
      body: `${study.title} ${study.subtitle} ${study.metadata} ${study.iterations.map((i) => `${i.run} ${i.label} ${i.decision}`).join(' ')}`,
    });
  }

  writeOut(outDir, 'assets/search_index.json', JSON.stringify(searchDocs));

  // 3. SEO metadata (robots.txt & sitemap.xml)
  writeOut(outDir, 'robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  const sitemapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapPaths.map((p) => `  <url><loc>${SITE_URL}${p}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
  writeOut(outDir, 'sitemap.xml', sitemapXml);

  // 4. Static assets (CSS, JS, icon, images, Cloudflare Pages headers)
  for (const file of fs.readdirSync(ASSETS_SRC)) {
    copyOut(outDir, `assets/${file}`, path.join(ASSETS_SRC, file));
  }
  copyOut(outDir, 'assets/agentprof-icon.svg', brand.iconPath);
  for (const [sitePath, srcAbs] of copiedImages.entries()) {
    copyOut(outDir, sitePath, srcAbs);
  }
  const headersPath = path.join(HERE, '_headers');
  if (fs.existsSync(headersPath)) {
    copyOut(outDir, '_headers', headersPath);
  }

  const ms = Date.now() - start;
  console.log(
    `Built agentprof.dev → ${path.relative(REPO_ROOT, outDir) || outDir} (${flatItems.length + 2 + CASE_STUDIES.length} pages, ${copiedImages.size} images, ${ms} ms)`,
  );
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function startServer(outDir, port, host) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    let pathname = decodeURIComponent(reqUrl.pathname);
    if (pathname.includes('..')) {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }

    const candidates = [
      path.join(outDir, pathname),
      path.join(outDir, pathname, 'index.html'),
      path.join(outDir, `${pathname}.html`),
    ];
    let filePath = null;
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        filePath = c;
        break;
      }
    }
    if (!filePath) {
      const notFound = path.join(outDir, '404.html');
      if (fs.existsSync(notFound)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(notFound).pipe(res);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
      }
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  server.listen(port, host, () => {
    console.log(`Serving agentprof.dev at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/`);
  });
  return server;
}

function main() {
  const args = process.argv.slice(2);
  let outDir = path.join(REPO_ROOT, 'site');
  let serve = false;
  let port = 8088;
  let host = '127.0.0.1';

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outDir = path.resolve(args[++i]);
    } else if (args[i] === '--serve') {
      serve = true;
    } else if (args[i] === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (args[i] === '--host' && args[i + 1]) {
      host = args[++i];
    }
  }

  buildSite(outDir);
  if (serve) {
    startServer(outDir, port, host);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

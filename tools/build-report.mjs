#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Builds the report tool into one file. Run it with `python3 tools/perfetto build-report`.
//
// First the part of a report that runs in the browser, then the command line
// tool, which carries that part with it.
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECKOUT = path.join(ROOT, 'third_party/src/perfetto');
const UI = path.join(CHECKOUT, 'ui');
const SOURCE = path.join(UI, 'src/agentprof_report');
const DRIVE_CLI = path.join(ROOT, 'packages/agent-tracing/drive-cli.ts');
const UI_CLI = path.join(ROOT, 'packages/agent-ui/cli.ts');
const OUT = path.join(ROOT, 'artifacts/report/agentprof-report.mjs');
const DRIVE_OUT = path.join(ROOT, 'artifacts/report/agentprof-drive.mjs');
const UI_OUT = path.join(ROOT, 'artifacts/report/agentprof-ui.mjs');

// The UI's configuration resolves the linked sources; only the output differs.
Object.assign(process.env, {BUNDLE: 'engine', NO_SOURCE_MAPS: 'true', MINIFY_JS: 'preserve_comments'});
const {build} = await import(pathToFileURL(path.join(UI, 'node_modules/vite/dist/node/index.js')).href);
const {default: uiConfig} = await import(pathToFileURL(path.join(UI, 'vite.config.mjs')).href);

function fontFace(family, file, weight) {
  const data = readFileSync(file).toString('base64');
  return `@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2")}`;
}

async function bundle(entry, name, outDir, node, plugins = []) {
  const config = uiConfig({command: 'build'});
  config.configFile = false;
  config.logLevel = 'warn';
  config.plugins = [...plugins, ...config.plugins];
  config.build = {
    ...config.build,
    outDir,
    ...(node && {ssr: true, commonjsOptions: undefined}),
    rolldownOptions: {
      input: {[name]: path.isAbsolute(entry) ? entry : path.join(SOURCE, entry)},
      output: {
        format: node ? 'es' : 'iife',
        ...(!node && {name}),
        entryFileNames: `${name}.js`,
        assetFileNames: `${name}[extname]`,
        codeSplitting: false,
        comments: {legal: true},
      },
      checks: {pluginTimings: false},
      onwarn(warning) {
        throw new Error(warning.message);
      },
    },
  };
  if (node) config.ssr = {noExternal: true, target: 'node'};
  await build(config);
}

const work = mkdtempSync(path.join(tmpdir(), 'agentprof-report-'));
try {
  await bundle('runtime.ts', 'report', work, false);
  const typefaces = path.join(CHECKOUT, 'buildtools/typefaces');
  const assets = {
    script: readFileSync(path.join(work, 'report.js'), 'utf8'),
    style: [
      fontFace('Roboto', path.join(typefaces, 'Roboto.woff2'), '100 900'),
      fontFace('Roboto Mono', path.join(typefaces, 'RobotoMono-Regular.woff2'), '400'),
      fontFace('Material Symbols Sharp', path.join(SOURCE, 'icons.woff2'), '100 700'),
      readFileSync(path.join(work, 'report.css'), 'utf8'),
    ].join('\n'),
  };
  await bundle('cli.ts', 'cli', work, true, [{
    name: 'report-assets',
    enforce: 'pre',
    resolveId: (id) => (id === './assets' ? '\0report-assets' : null),
    load: (id) => (id === '\0report-assets'
      ? Object.entries(assets).map(([key, text]) => `export const ${key} = ${JSON.stringify(text)};`).join('\n')
      : null),
  }]);
  mkdirSync(path.dirname(OUT), {recursive: true});
  writeFileSync(OUT, `#!/usr/bin/env node\n// SPDX-License-Identifier: Apache-2.0\n${readFileSync(path.join(work, 'cli.js'), 'utf8')}`, {mode: 0o755});
  console.log(`Report tool ready: ${OUT}`);
  await bundle(DRIVE_CLI, 'drive-cli', work, true);
  writeFileSync(DRIVE_OUT, `#!/usr/bin/env node\n// SPDX-License-Identifier: Apache-2.0\n${readFileSync(path.join(work, 'drive-cli.js'), 'utf8')}`, {mode: 0o755});
  console.log(`Drive CLI ready: ${DRIVE_OUT}`);
  await bundle(UI_CLI, 'ui-cli', work, true);
  writeFileSync(UI_OUT, `#!/usr/bin/env node\n// SPDX-License-Identifier: Apache-2.0\n${readFileSync(path.join(work, 'ui-cli.js'), 'utf8')}`, {mode: 0o755});
  console.log(`UI CLI ready: ${UI_OUT}`);
} finally {
  rmSync(work, {recursive: true, force: true});
}

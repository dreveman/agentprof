// SPDX-License-Identifier: Apache-2.0
// Site catalog: docs navigation, source markdown mappings, bundled examples, and SQL stdlib scanner.

import fs from 'node:fs';
import path from 'node:path';

export const REPO_URL = 'https://github.com/dreveman/agentprof';
export const UI_URL = 'https://ui.agentprof.dev';
export const SITE_URL = 'https://agentprof.dev';

// Real bundled examples matching third_party/overlays/perfetto/ui/src/plugins/dev.agentprof.Agentprof/examples.ts
export const BUNDLED_EXAMPLES = [
  {
    id: 'glimmer',
    route: '/agentprof',
    featured: true,
    category: 'End-to-End Inference',
    title: 'Pi → Muse Glimmer 1.5 → SGLang → NVIDIA H100',
    shortTitle: 'End-to-End Inference',
    description:
      'Coding task fixing three bugs in an LRU cache. Follow a user prompt through five model responses, six tool calls, SGLang prefill & decode steps, and individual H100 CUDA kernels alongside GPU power, temperature, and utilization.',
    metadata: 'Pi · Muse Glimmer 1.5 · SGLang · NVIDIA H100 · 1 turn · 15 linked steps',
    highlights: ['5 prefill + 10 decode steps', '76.2% Dense FFN share', 'Prompt + replies + GPU probes'],
    harnesses: ['pi'],
    accelerator: 'nvidia',
    screenshot: '/assets/images/inference-kernels.png',
    screenshotAlt: 'Model response expanded into SGLang Prefill #8898, Dense FFN stages, operations, and H100 CUDA kernels',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=glimmer`,
    sourcePath: 'examples/glimmer/README.md',
  },
  {
    id: 'comparison',
    route: '/agentprof',
    featured: true,
    category: 'Harness Comparison',
    title: 'Pi Codemode vs Claude Code',
    shortTitle: 'Pi vs Claude Code',
    description:
      'Head-to-head comparison on the exact same bounded coding prompt and Anthropic Haiku 5.5 model (thinking off), each with a companion Linux CPU & perf callstack trace. Inspect scripted tool calls, nested flows, USD cost splits, prompt cache reuse, and side-by-side session deltas.',
    metadata: 'Pi & Claude Code · Haiku 5.5 · 2 sessions · 6.4 s vs 13.9 s · $0.0012 vs $0.0033',
    highlights: ['$0.0012 vs $0.0033 (-63%)', '2 codemode scripts', 'Shared CPU & perf trace'],
    harnesses: ['pi', 'claude'],
    screenshot: '/assets/images/agent-overview.png',
    screenshotAlt: 'Agent activity split and context composition breakdown',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=comparison`,
    sourcePath: 'examples/harness-comparison/README.md',
  },
  {
    id: '1',
    route: '/agentprof',
    featured: true,
    category: 'Multi-Agent Workflow',
    title: 'Delegated Coding Workflow (Opus 5.6)',
    shortTitle: 'Multi-Agent Workflow',
    description:
      'Primary Pi session launching parallel implementation and test subagents followed by a reviewer, paired with a companion Linux CPU & perf callstack trace. Explore native cross-process delegation flows, overlapping model activity, OS scheduling, and per-session USD cost rollups across four sessions.',
    metadata: 'Pi · Anthropic Opus 5.6 · High effort · 4 concurrent sessions · $0.4095 total',
    highlights: ['Parent + 3 subagents', '$0.4095 total cost', '1,046 CPU perf stacks'],
    harnesses: ['pi'],
    screenshot: '/assets/images/recorded-turns.png',
    screenshotAlt: 'Expanded turn waterfall showing model responses and tool calls',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=1`,
    sourcePath: 'examples/pi-opus-5/README.md',
  },
  {
    id: 'sglang',
    route: '/pytorch',
    featured: true,
    category: 'Inference Serving',
    title: 'SGLang Scheduler & CUDA Graph Replays',
    shortTitle: 'SGLang Serving',
    description:
      'Standalone PyTorch Profiler recording of an SGLang server on an NVIDIA RTX 4070. Inspect scheduler.run_batch overlapping GPU execution for 69.70 ms of a 74.97 ms window across 3,240 kernel launches.',
    metadata: 'SGLang · NVIDIA GeForce RTX 4070 · 1 rank · 3,240 kernel launches',
    highlights: ['94.6% GPU busy', '69.70 ms CPU/GPU overlap', 'CUDA graph replay map'],
    harnesses: [],
    accelerator: 'nvidia',
    screenshot: '/assets/images/pytorch-overview.png',
    screenshotAlt: 'Profile timeline showing SGLang scheduler calls and CUDA graph replays alongside GPU activity',
    uiUrl: `${UI_URL}/#!/pytorch?agentprof_example=sglang`,
    sourcePath: 'examples/sglang/README.md',
  },
  {
    id: 'claude',
    route: '/agentprof',
    featured: false,
    category: 'Coding Harness',
    title: 'Claude Code Coding Run + System Trace',
    shortTitle: 'Claude Code',
    description:
      'Recorded coding task fixing interval calculations and adding regression tests with Claude Code 2.1.358 and Haiku 5.5, paired with a companion Linux system trace showing harness CPU, child processes, runnable delay, D-state I/O, and unwound perf callstacks.',
    metadata: 'Claude Code · Haiku 5.5 · 4 responses · 8 tools · $0.0033 · CPU & perf trace',
    highlights: ['$0.0033 recorded cost', '179 CPU perf stacks', 'Native context breakdown'],
    harnesses: ['claude'],
    screenshot: '/assets/images/recorded-turns.png',
    screenshotAlt: 'Expanded Claude Code turn with system activity, model responses, and tool calls',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=claude`,
    sourcePath: 'examples/claude-coding/README.md',
  },
  {
    id: 'codex',
    route: '/agentprof',
    featured: false,
    category: 'Coding Harness',
    title: 'Codex Coding Task with Scripted Tools',
    shortTitle: 'Codex',
    description:
      'Codex 0.180.0 coding task with OpenAI GPT-6.1-Sol using scripted code-mode tools, paired with a companion Linux CPU & perf callstack trace capturing OS scheduling, child processes, and nested tool spans.',
    metadata: 'Codex · OpenAI GPT-6.1-Sol · Low effort · 2 scripts · CPU & perf trace',
    highlights: ['174 CPU perf stacks', 'Scripted tool calls', 'Nested OTel spans'],
    harnesses: ['codex'],
    screenshot: '/assets/images/agent-overview.png',
    screenshotAlt: 'Agent activity summary view',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=codex`,
    sourcePath: 'examples/codex-coding/README.md',
  },
  {
    id: 'muse',
    route: '/agentprof',
    featured: false,
    category: 'Coding Harness',
    title: 'Muse Code Coding Run + System Trace',
    shortTitle: 'Muse Code',
    description:
      'Coding task recorded with the native Muse Code plugin and Meta Muse Ember 1.1, paired with a companion Linux CPU & perf callstack trace capturing native response durations, tool lifecycles, effort levels, and OS scheduling.',
    metadata: 'Muse Code · Meta Muse Ember 1.1 · Low effort · 5 responses · CPU & perf trace',
    highlights: ['232 CPU perf stacks', 'Native response durations', 'Request-lane context sizing'],
    harnesses: ['muse'],
    screenshot: '/assets/images/inference-stages.png',
    screenshotAlt: 'Agent profiler analysis breakdown',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=muse`,
    sourcePath: 'examples/muse-coding/README.md',
  },
  {
    id: 'antigravity',
    route: '/agentprof',
    featured: false,
    category: 'Coding Harness',
    title: 'Antigravity Coding Run + System Trace',
    shortTitle: 'Antigravity',
    description:
      'Coding task recorded with the native Antigravity plugin and Google Gemini 4 Neon (Low), paired with a companion Linux CPU & perf callstack trace capturing hook-timed responses, tool calls, prompt cache reuse, and OS scheduling.',
    metadata: 'Antigravity · Google Gemini 4 Neon · Low effort · 4 responses · CPU & perf trace',
    highlights: ['35 CPU perf stacks', 'Hook-timed responses & tools', 'Prompt cache reuse'],
    harnesses: ['antigravity'],
    screenshot: '/assets/images/agent-overview.png',
    screenshotAlt: 'Agent profiler overview for Antigravity coding run',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=antigravity`,
    sourcePath: 'examples/antigravity-coding/README.md',
  },
];

// Documentation sidebar & source mapping (single source of truth in docs/*.md).
export const DOC_SECTIONS = [
  {
    title: 'Get Started',
    items: [
      { slug: '', title: 'Quickstart', source: 'docs/getting-started.md' },
      { slug: 'ai-skills', title: 'AI Analysis Skills', source: 'docs/ai-skills.md' },
    ],
  },
  {
    title: 'Guides',
    items: [
      { slug: 'evidence-reports', title: 'Evidence Reports', source: 'docs/evidence-reports.md' },
      { slug: 'investigating-agents', title: 'Exploring & Investigating Traces', source: 'docs/investigating-agents.md' },
      { slug: 'recording', title: 'Recording Controls & Privacy', source: 'docs/recording.md' },
      { slug: 'google-drive', title: 'Google Drive Sharing', source: 'docs/google-drive.md' },
    ],
  },
  {
    title: 'Reference',
    items: [
      { slug: 'sql-modules', title: 'PerfettoSQL Modules', synthetic: 'sql-modules' },
    ],
  },
];

// Build reverse map from repo-relative markdown paths to site URLs.
export function buildDocLinkMap() {
  const map = new Map();
  for (const section of DOC_SECTIONS) {
    for (const item of section.items) {
      if (item.source) {
        map.set(item.source, item.slug ? `/docs/${item.slug}` : '/docs/');
      }
    }
  }
  map.set('README.md', '/');
  map.set('examples', '/examples/');
  map.set('examples/', '/examples/');
  return map;
}

// Scan stdlib/dev/agentprof/*.sql and stdlib/org/pytorch/*.sql to auto-generate SQL reference docs.
export function scanStdlibModules(repoRoot) {
  const packages = [
    { name: 'dev.agentprof', dir: path.join(repoRoot, 'stdlib/dev/agentprof') },
    { name: 'org.pytorch', dir: path.join(repoRoot, 'stdlib/org/pytorch') },
  ];

  return packages.map((pkg) => {
    const modules = [];
    if (fs.existsSync(pkg.dir)) {
      const files = fs.readdirSync(pkg.dir).filter((f) => f.endsWith('.sql')).sort();
      for (const file of files) {
        const raw = fs.readFileSync(path.join(pkg.dir, file), 'utf8');
        const lines = raw.split('\n');
        const descLines = [];
        let started = false;
        for (const line of lines) {
          if (line.startsWith('-- SPDX-License-Identifier')) continue;
          if (!started && line.trim() === '') continue;
          if (line.startsWith('--')) {
            started = true;
            descLines.push(line.replace(/^--\s?/, ''));
          } else {
            break;
          }
        }
        const symbols = [];
        const symRegex = /^CREATE\s+PERFETTO\s+(TABLE|VIEW|FUNCTION)\s+([a-zA-Z0-9_]+)/gm;
        let match;
        while ((match = symRegex.exec(raw)) !== null) {
          const name = match[2];
          if (!name.startsWith('_')) {
            symbols.push({ kind: match[1].toLowerCase(), name });
          }
        }
        modules.push({
          moduleName: `${pkg.name}.${file.replace(/\.sql$/, '')}`,
          file: `stdlib/${pkg.name.replace(/\./g, '/')}/${file}`,
          description: descLines.join(' ').trim(),
          symbols,
        });
      }
    }
    return { packageName: pkg.name, modules };
  });
}

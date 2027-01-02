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
  {
    id: 'review-cost',
    route: '/agentprof',
    featured: false,
    category: 'Cost Optimization',
    title: 'Pi Code-Review Cost Optimization (−75.3%)',
    shortTitle: 'Pi Code-Review Cost',
    description:
      'Real-world autonomous optimization of a Pi code review on OpenAI GPT-6-Sol (medium effort): vanilla Pi ($0.1553, 12 responses, 13 tools) vs. a custom one-shot review-pack extension + flex tier ($0.0383, 1 response, 0 tools) preserving 5/5 baseline findings.',
    metadata: 'Pi · OpenAI GPT-6-Sol · Medium effort · 2 sessions · $0.1553 → $0.0383',
    highlights: ['−75.3% cost (−50.7% std)', '12 → 1 response', '5/5 findings + 2 new'],
    harnesses: ['pi'],
    screenshot: '/assets/images/review-cost-comparison.png',
    screenshotAlt: 'Agent Profiler side-by-side summary comparing vanilla Pi against the winning one-shot review-pack configuration',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=review-cost`,
    sourcePath: 'examples/pi-review-cost/README.md',
    caseStudyUrl: '/examples/pi-review-cost/',
    reportUrl: '/examples/pi-review-cost/report.html',
  },
];

// Real-world optimization case studies built from checked-in examples and autonomous Evidence Reports.
export const CASE_STUDIES = [
  {
    slug: 'pi-review-cost',
    url: '/examples/pi-review-cost/',
    reportUrl: '/examples/pi-review-cost/report.html',
    reportSource: 'examples/pi-review-cost/report/report.html',
    uiUrl: `${UI_URL}/#!/agentprof?agentprof_example=review-cost`,
    repoDir: 'examples/pi-review-cost',
    extensionPath: 'examples/pi-review-cost/extensions/review-pack.ts',
    systemPromptPath: 'examples/pi-review-cost/winner-system-prompt.md',
    screenshot: '/assets/images/review-cost-comparison.png',
    screenshotAlt: 'Agent Profiler comparison showing total cost dropping from $0.1553 to $0.0383 (-75%) and wall time dropping 35%',
    category: 'Real-World Case Study',
    title: 'Cutting Pi Code-Review Cost by 75% Autonomously',
    shortTitle: 'Pi Code-Review Cost (−75.3%)',
    subtitle:
      'Using Agent Profiler’s AI analysis skill, an autonomous Opus 5.6 optimizer profiled vanilla Pi reviewing a real repository commit with GPT-6-Sol, iterated on custom extensions and settings over 8 runs, and cut cost from $0.1553 to $0.0383 while preserving 5/5 baseline findings.',
    metadata: 'Target: Pi · OpenAI GPT-6-Sol (medium) · Optimizer: Pi · Opus 5.6 (medium) · Commit 46e3d5a',
    harnesses: ['pi'],
    kpis: [
      { label: 'Recorded Cost', value: '$0.1553 → $0.0383', delta: '−75.3%', note: '$0.0766 (−50.7%) at standard tier · repeat $0.0407' },
      { label: 'Responses & Tools', value: '12 / 13 → 1 / 0', delta: '−92% calls', note: 'Zero exploratory tool round-trips' },
      { label: 'Prompt Tokens', value: '249,272 → 29,888', delta: '−88.0%', note: 'Eliminated repeated cache writes & re-reads' },
      { label: 'Quality Guardrail', value: '5 / 5 Findings', delta: '+2 new bugs', note: '100% verified path:line citations across all 10 runs' },
    ],
    iterations: [
      { run: '00-vanilla', label: 'Baseline (out-of-the-box Pi)', responses: 12, tools: 13, promptTokens: 249272, outputTokens: 1777, cost: 0.155278, deltaPct: 0.0, findings: '5/5', status: 'baseline', decision: 'Baseline: 61% cache writes, 27% cache reads' },
      { run: '01-batched-prompt', label: 'Prompt asking for batched reads', responses: 5, tools: 10, promptTokens: 188284, outputTokens: 1914, cost: 0.250853, deltaPct: 61.6, findings: '3/5', status: 'rejected', decision: 'Rejected: whole-file reads doubled peak context (84k) & missed High' },
      { run: '02-pack', label: 'Custom git review-pack extension (with tools)', responses: 2, tools: 1, promptTokens: 73701, outputTokens: 2548, cost: 0.130099, deltaPct: -16.2, findings: '2/5', status: 'rejected', decision: 'Kept extension idea; reverted config (missed 2 Mediums)' },
      { run: '03-one-shot', label: 'One-shot (no tools, explicit cache off) + checklist', responses: 1, tools: 0, promptTokens: 34444, outputTokens: 1773, cost: 0.086618, deltaPct: -44.2, findings: '5/5', status: 'kept', decision: 'Kept: skipped 25% cache-write premium, found 5/5 + 2 new' },
      { run: '04-flex', label: 'OpenAI flex service tier (0.5x pricing)', responses: 1, tools: 0, promptTokens: 34444, outputTokens: 1695, cost: 0.042919, deltaPct: -72.4, findings: '5/5', status: 'kept', decision: 'Kept: halved token price with identical coverage' },
      { run: '05-trimmed-pack', label: 'Trimmed imports, diff context & docs (−13% input)', responses: 1, tools: 0, promptTokens: 30033, outputTokens: 2420, cost: 0.042133, deltaPct: -72.9, findings: '4/5', status: 'kept', decision: 'Kept trimming idea (SPDX filter bug caught in 06)' },
      { run: '06-concise', label: 'Terse finding format + diff markup clipping', responses: 1, tools: 0, promptTokens: 29869, outputTokens: 2130, cost: 0.040519, deltaPct: -73.9, findings: '5/5*', status: 'rejected', decision: 'Rejected: SPDX regex dropped a code line, causing a false High' },
      { run: '07-lossless-concise', label: 'Fixed lossless pack (verified on 403 files) + terse', responses: 1, tools: 0, promptTokens: 29903, outputTokens: 1625, cost: 0.038028, deltaPct: -75.5, findings: '4/5', status: 'rejected', decision: 'Rejected: cheapest run, but terse prompt missed 1 Medium' },
      { run: '08-lossless-full-coverage', label: 'Lossless trimmed pack + full checklist coverage', responses: 1, tools: 0, promptTokens: 29888, outputTokens: 1685, cost: 0.038313, deltaPct: -75.3, findings: '5/5', status: 'winner', decision: 'Winner: −75.3% cost, 13.9 s wall, 5/5 baseline + 2 new' },
      { run: 'winner-repeat', label: 'Fresh repeat verification of winning setup', responses: 1, tools: 0, promptTokens: 29888, outputTokens: 2155, cost: 0.040663, deltaPct: -73.8, findings: '5/5', status: 'confirmed', decision: 'Confirmed: identical 29,888 prompt tokens, 5/5 + 3 new' },
    ],
    findingsTable: [
      { finding: 'Finalization cannot be retried after link() (record.ts)', baseline: 'High', winner: 'High', repeat: 'High' },
      { finding: 'Hook appends race with stop (record.ts)', baseline: 'Medium', winner: 'Medium', repeat: 'Medium' },
      { finding: 'Control deduplication marker skips commands (record.ts)', baseline: 'Medium', winner: 'Medium (alt trigger)', repeat: 'Medium (alt trigger)' },
      { finding: 'Quadratic conversion over transcript steps (convert.ts)', baseline: 'Medium', winner: 'Medium', repeat: 'Medium' },
      { finding: 'Offline convert overwrites existing file (main.ts)', baseline: 'Low', winner: 'High', repeat: 'Medium' },
      { finding: 'Root transcript read failure saved as success (record.ts)', baseline: 'Not reported', winner: 'Medium', repeat: 'High' },
      { finding: 'Clock sampling throttle never advances (record.ts)', baseline: 'Not reported', winner: 'Medium', repeat: 'Low' },
    ],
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

# agentprof.dev

Static website and documentation portal for Agent Profiler (`https://agentprof.dev`), modeled on Perfetto's `infra/perfetto.dev/` layout and styled with Agent Profiler's brand and agentic focus.

## Build & preview locally

Zero external dependencies beyond Node.js 18+:

```bash
npm run site:build
npm run site:serve
```

Then open `http://127.0.0.1:8088/`.

Or invoke the builder directly:

```bash
node infra/agentprof.dev/build.mjs --serve --port 8088
```

Built output is written to the gitignored `site/` directory and verified with `npm run check:site`. See [docs/deploy-site.md](../../docs/deploy-site.md) for Cloudflare Pages deployment (`https://agentprof.dev`).

## What it builds

- `/` — Landing page highlighting agent-first analysis (Perfetto SQL skill), verifiable offline HTML Evidence Reports, full-stack capture (harnesses → OS → SGLang → GPU kernels), and the browser Profiler UI.
- `/docs/` — Curated documentation rendered directly from `docs/getting-started.md`, `docs/ai-skills.md`, `docs/evidence-reports.md`, `docs/investigating-agents.md`, and `docs/recording.md`, plus a compact PerfettoSQL module index generated from `stdlib/`, with client-side search.
- `/examples/` — Interactive gallery of all bundled traces with one-click deep links straight into `ui.agentprof.dev`.

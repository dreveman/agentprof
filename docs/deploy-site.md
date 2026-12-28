# Deploying agentprof.dev

The website and docs portal at `https://agentprof.dev` is a static Cloudflare
Pages site built directly from this repository by
[`.github/workflows/deploy-site.yml`](../.github/workflows/deploy-site.yml).
It uses zero external npm dependencies, runs `npm run check:site` to verify
all pages, links, images, sitemap, and search index, and uploads `site/` via
Cloudflare Pages Direct Upload—mirroring how
[`ui.agentprof.dev`](deploy-ui.md) is deployed.

## One-time setup

1. In Cloudflare Pages, create a **Direct Upload** project named
   `agentprof-site` with production branch `main`. The project will get an
   `agentprof-site.pages.dev` hostname.
2. Confirm that `CLOUDFLARE_API_TOKEN` (with **Cloudflare Pages: Edit**
   permission) and `CLOUDFLARE_ACCOUNT_ID` are already configured in the
   `preview` and `production` GitHub environments (shared with
   [`Deploy UI`](deploy-ui.md)).
3. Merge the deployment workflow to `main`, then run **Deploy Site** manually
   from GitHub Actions with target `preview`. Check
   `https://preview.agentprof-site.pages.dev`, including `/`, `/examples/`,
   `/docs/`, docs search, and a missing URL (to verify `404.html`).
4. Run **Deploy Site** manually with target `production`. Once it succeeds,
   add `agentprof.dev` under the `agentprof-site` project's **Custom domains**
   in Cloudflare Pages. Cloudflare will configure the DNS record and TLS
   certificate automatically. Optionally add a Cloudflare Redirect Rule from
   `www.agentprof.dev/*` to `https://agentprof.dev/$1` (HTTP 301).
5. Set the GitHub repository variable `CLOUDFLARE_SITE_DEPLOY_ENABLED` to
   `true` to automatically deploy future `main` commits that touch the site,
   docs, or SQL stdlib.

## Clean URLs & cache headers

- Leaf documentation pages are emitted as `docs/<slug>.html` so Cloudflare
  Pages serves `/docs/ai-skills`, `/docs/evidence-reports`, etc. directly at
  HTTP `200` without trailing-slash redirects, matching each page's canonical
  URL.
- `404.html`, `robots.txt`, `sitemap.xml`, and `_headers` are generated into
  `site/` on every build.
- To roll back a bad release, select the previous production deployment in the
  `agentprof-site` Cloudflare Pages dashboard and choose **Rollback to this
  deployment**.

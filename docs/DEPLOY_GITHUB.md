# Deploying GameEdge

## Site (GitHub Pages)

Every push to `main` runs `.github/workflows/deploy.yml` and publishes the repo root to `https://hazeues12.github.io/gameedge/`. Pages Source must be set to GitHub Actions (Settings > Pages).

If a deploy fails, open Actions, click the failed run and read the first red step. Re-running a failed Pages deploy can hit "Multiple artifacts"; start a fresh run with "Run workflow" instead.

## Backend (Cloudflare)

See `cloudflare/README.md`. The Worker is `gameedge-api` on the earland12 workers.dev subdomain, with the D1 database `gameedge`, a Workers AI binding and an hourly cron at :07.

## Private or public

The repo is public. Keep passwords, API keys, tokens and account details out of it. The chat access key lives in Cloudflare as the `WRITE_TOKEN` secret and in your own browser, nowhere else.

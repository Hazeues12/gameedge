# GameEdge

GameEdge is a plain-text sports and markets research app: scoreboard, live feed, markets, predictions, evidence, calculations, messy-text intake, memory and settings.

This repository is the GitHub online front door for GameEdge. It publishes a small GitHub Pages site that links to the live GameEdge app, where the hourly feed, prediction ledger, chats and settings are saved.

## Quick start

1. Create a GitHub repository named `gameedge`.
2. Unzip the repo kit and upload the contents so `index.html` is at the repository root.
3. Open GameEdge, use the Share control on the app page, and copy the live app link.
4. Edit `config.js` and paste that link into `GAMEEDGE_APP_URL`.
5. In the repo, go to Settings, then Pages, and set Source to GitHub Actions.
6. Push or commit to `main`. The workflow in `.github/workflows/deploy.yml` publishes the site.
7. Your site will be at `https://YOUR-USERNAME.github.io/gameedge/`.

Full steps are in `docs/DEPLOY_GITHUB.md`.

## Important limits

GitHub Pages is static hosting. It can publish HTML, CSS and JavaScript from the repo, but it does not run a server or database for the hourly feed, chats, settings or prediction ledger.

That is why this repo starts as the online front door and documentation home. A full migration would keep source code in GitHub and move live data to a backend such as Cloudflare Workers with D1 or KV, plus a scheduled research job.

## Security

Never commit passwords, API keys, access tokens, betting account details or private financial data. If a future backend needs secrets, store them in the backend provider's secret settings or GitHub Actions secrets, never in code.

## Repo contents

- `index.html`: GitHub Pages front door
- `config.js`: live GameEdge link setting
- `.github/workflows/deploy.yml`: automatic GitHub Pages deployment
- `docs/DEPLOY_GITHUB.md`: step-by-step deployment
- `docs/ARCHITECTURE.md`: current setup and full migration path
- `docs/gameedge-schema.json`: feed and prediction ledger fields

# GameEdge

GameEdge is a plain-text sports and markets research app: live scoreboard and odds, an hourly feed, model picks with evidence, a graded prediction ledger, a research chat that also takes messy pasted text, and settings.

It runs on its own, with no Meta AI app needed:

- **Site:** GitHub Pages at https://hazeues12.github.io/gameedge/ (this repo, deployed on every push to `main`).
- **Backend:** a Cloudflare Worker with a D1 database and Workers AI (`cloudflare/`). It refreshes every hour, stores predictions and grades them.

## Chat and settings

Chat and preferences work with no setup. Preferences are saved in your browser and sent along with each chat. Without an access key, chat only answers requests from the GameEdge site and is capped at 15 chats per visitor per hour and 60 per day for the whole site, which keeps Workers AI inside Cloudflare's free allowance.

Optional access key (lifts the chat caps, backs up preferences and chats to the backend, allows manual feed edits):

1. In the Cloudflare dashboard, open Workers & Pages > `gameedge-api` > Settings > Variables and Secrets.
2. Add a variable named `WRITE_TOKEN`, type Secret, with a long random value. Save and deploy.
3. On the site, open Settings and paste the same value. It is stored only in that browser.

## Security

Never commit passwords, API keys, access tokens, betting account details or private financial data. Secrets belong in Cloudflare's secret settings, never in code.

## Repo contents

- `index.html`: the app (Feed, Scores, Picks, Ledger, Chat, Settings)
- `config.js`: the backend address
- `cloudflare/`: Worker source, D1 schema, wrangler config and API docs
- `.github/workflows/deploy.yml`: GitHub Pages deployment
- `docs/`: architecture notes and data fields

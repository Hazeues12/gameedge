# GameEdge architecture

## Current setup

- Live GameEdge app: scoreboard, live feed, markets, predictions, chat, messy intake, settings, memory and prediction ledger.
- Hourly research task: researches games and markets, saves the newest feed, saves predictions, grades earlier predictions when final, and reads saved data back to verify.
- GitHub repo: online front door, documentation, schemas and future source code home.
- GitHub Pages: static hosting for the front door.

## Why GitHub Pages alone is not the whole app

GitHub Pages publishes static HTML, CSS and JavaScript. It does not provide the live database or server jobs GameEdge needs for hourly feed updates, saved chats, settings, memory and prediction grading.

## Full migration path

1. Rebuild or export the front end as a normal web app source repo in GitHub.
2. Add a backend API, for example Cloudflare Workers.
3. Store feed, predictions, chats, settings and memory in a database such as Cloudflare D1, with KV only for simple key-value data.
4. Move the hourly research job to a scheduled worker or scheduled automation that writes to the backend and verifies the write.
5. Keep secrets in provider secret storage or GitHub Actions secrets.
6. Deploy the front end from GitHub to GitHub Pages or Cloudflare Pages, pointed at the backend API.

## Prediction quality rules

- Shrink model probabilities toward the market unless evidence is strong.
- Show probability ranges, uncertainty and no-bet thresholds.
- Grade predictions with Brier score, log loss, calibration bins and closing line value when closing prices are retrieved.
- Never invent scores, prices, injuries, odds or closing lines.

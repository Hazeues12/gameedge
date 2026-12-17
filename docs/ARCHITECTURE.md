# GameEdge architecture

## Current setup (standalone)

- **Site:** `index.html` on GitHub Pages. Tabs for Feed, Scores, Picks, Ledger, Chat and Settings. It reads the backend address from `config.js`.
- **Backend:** Cloudflare Worker `gameedge-api` with D1 (`feed`, `predictions`, `settings`, `chats`, `meta`) and Workers AI.
- **Hourly job (cron :07):** pulls ESPN scoreboards and odds for yesterday, today and tomorrow, adds ESPN matchup projections and injuries for NFL, NBA and college games, makes locked predictions, tracks closing lines, grades finished games, saves the feed and a precomputed ledger summary.
- **Chat:** Workers AI (Llama 4 Scout), grounded only on the saved feed, ledger and settings. Works without a key from the site, with per-visitor and daily caps; the optional `WRITE_TOKEN` lifts them.

## Known gaps

- Odds come from the one book ESPN lists, not a best-price search across books.
- NHL, MLB and soccer get scores and odds but no picks, because there is no independent projection for them.
- No prediction-market (Kalshi) prices yet.
- ESPN's endpoints are public but unofficial and can change without notice.
- D1 reads share the account's free daily cap with other workers.
- Keyless chat: the Origin check only stops other websites, not scripts. Anyone who finds the API can use up the 60-chat daily cap and lock chat for the rest of that day. It can't cost money on the Workers Free plan.
- Preferences and chat history live in one browser unless the optional access key is set.

## Prediction quality rules

- Shrink model probabilities toward the market unless evidence is strong.
- Show probability ranges, uncertainty and no-bet thresholds.
- Grade predictions with Brier score, log loss, calibration bins and closing line value when closing prices are retrieved.
- Never invent scores, prices, injuries, odds or closing lines.

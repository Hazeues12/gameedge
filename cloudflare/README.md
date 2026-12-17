# GameEdge backend on Cloudflare

Live at https://gameedge-api.earland12.workers.dev. GameEdge runs entirely here and on the GitHub Pages site; it no longer needs the Meta AI app.

- Worker `gameedge-api`, D1 database `gameedge` (tables in `schema.sql`), Workers AI for chat.
- Every hour at :07 the Worker pulls ESPN's public scoreboards (NFL, NBA, college football, men's college basketball, NHL, MLB, Premier League) for yesterday, today and tomorrow, then:
  - makes one locked prediction per upcoming game that has odds;
  - for NFL, NBA and college games it adds ESPN's matchup projection and injuries; model = market + 0.35 x (projection - market); a pick needs a 3-point edge and positive EV, otherwise "No bet";
  - NHL, MLB and soccer get scores and odds but no picks (no independent projection);
  - tracks the latest odds as the closing line and grades finished games (Brier, log loss, market Brier, W-L, units, CLV).

Public:
- `GET /api/health`, `GET /api/feed`, `GET /api/predictions?limit=50&status=pending|graded`, `GET /api/ledger`
- `POST /api/refresh` runs the job now (at most once every 10 minutes).
- `POST /api/chat` with `{ messages: [{ role, content }], settings }`. Answers only from the saved feed, ledger and the settings sent. Without the access key it only accepts the GameEdge site's Origin and is capped at 15 per visitor (hashed IP) per hour and 60 per day overall; counters live in `meta` and old ones are cleared by the hourly job. With the key there are no caps and `chatId` saves the chat.

Private (`Authorization: Bearer <WRITE_TOKEN>`):
- `GET/POST /api/settings/<id>` (the site uses `main`), `GET/POST /api/chats/<id>`
- `POST /api/feed`, `POST /api/predictions` for manual overrides.

Private routes stay off until the `WRITE_TOKEN` secret is set on the Worker (Cloudflare dashboard > Workers & Pages > gameedge-api > Settings > Variables and Secrets > Add, type Secret). Never commit it. On the site, paste the same value in Settings; it is stored only in that browser.

Limits: odds are the single book ESPN lists; ESPN's endpoints are unofficial and can change; D1 reads count toward the account-wide free daily cap shared with other workers.

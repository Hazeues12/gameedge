# GameEdge backend on Cloudflare

Live at https://gameedge-api.earland12.workers.dev

- Worker `gameedge-api` with D1 database `gameedge` (tables in `schema.sql`).
- Public reads: `GET /api/health`, `GET /api/feed`, `GET /api/predictions?limit=50`.
- Writes need `Authorization: Bearer <WRITE_TOKEN>`:
  - `POST /api/feed` with the feed JSON (fields from `docs/gameedge-schema.json`). Saves as the latest feed and reads it back.
  - `POST /api/predictions` with one prediction or an array (max 200). Each needs an `id` like `2026-12-17-nba-lal-bos`.
  - `GET/POST /api/settings/<id>` and `/api/chats/<id>` are private.
- Writes stay off until the `WRITE_TOKEN` secret is set on the Worker.
- The front door reads `GAMEEDGE_API_URL` from `config.js` and shows the latest feed and predictions.
- D1 reads count toward the account-wide free daily cap, which other workers on this account share. Responses are cached for 60 seconds.

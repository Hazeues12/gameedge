// GameEdge API on Cloudflare Workers + D1.
// Public reads: /api/health, /api/feed, /api/predictions
// Writes (and reads of settings/chats) need the header Authorization: Bearer <WRITE_TOKEN>.
// WRITE_TOKEN is a Worker secret set in the Cloudflare dashboard. Until it is set, writes are off.

const ALLOWED_ORIGINS = ["https://hazeues12.github.io"];
const PRED_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/i;

function cors(req) {
  const o = req.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}

function json(req, body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(req), ...extra },
  });
}

function authed(req, env) {
  if (!env.WRITE_TOKEN) return "off";
  const h = req.headers.get("Authorization") || "";
  return h === `Bearer ${env.WRITE_TOKEN}` ? "ok" : "no";
}

async function body(req) {
  const text = await req.text();
  if (text.length > 1_000_000) throw new Error("Body too large (1 MB max)");
  return JSON.parse(text);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });

    try {
      if (req.method === "GET" && (path === "/" || path === "/api/health")) {
        const r = await env.DB.prepare(
          "SELECT (SELECT updated_at FROM feed WHERE id='latest') AS feed_updated, (SELECT COUNT(*) FROM predictions) AS predictions"
        ).first();
        return json(req, { ok: true, service: "gameedge-api", writes: env.WRITE_TOKEN ? "on" : "off", ...r });
      }

      if (req.method === "GET" && path === "/api/feed") {
        const r = await env.DB.prepare("SELECT updated_at, data FROM feed WHERE id='latest'").first();
        if (!r) return json(req, { empty: true }, 404, { "Cache-Control": "public, max-age=60" });
        return json(req, { updatedAt: r.updated_at, ...JSON.parse(r.data) }, 200, { "Cache-Control": "public, max-age=60" });
      }

      if (req.method === "GET" && path === "/api/predictions") {
        const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1), 200);
        const { results } = await env.DB.prepare(
          "SELECT id, data FROM predictions ORDER BY created_at DESC LIMIT ?1"
        ).bind(limit).all();
        return json(req, { predictions: results.map(r => ({ id: r.id, ...JSON.parse(r.data) })) }, 200,
          { "Cache-Control": "public, max-age=60" });
      }

      // Everything below needs the write token.
      const a = authed(req, env);
      if (a === "off") return json(req, { error: "Writes are off until WRITE_TOKEN is set on the Worker." }, 503);
      if (a === "no") return json(req, { error: "Unauthorized" }, 401);
      const now = new Date().toISOString();

      if (req.method === "POST" && path === "/api/feed") {
        const b = await body(req);
        const updatedAt = b.updatedAt || now;
        await env.DB.prepare(
          "INSERT INTO feed (id, updated_at, data) VALUES ('latest', ?1, ?2) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, data=excluded.data"
        ).bind(updatedAt, JSON.stringify(b)).run();
        const check = await env.DB.prepare("SELECT updated_at FROM feed WHERE id='latest'").first();
        return json(req, { saved: check?.updated_at === updatedAt, updatedAt });
      }

      if (req.method === "POST" && path === "/api/predictions") {
        const b = await body(req);
        const list = Array.isArray(b) ? b : [b];
        if (list.length > 200) return json(req, { error: "200 predictions max per request" }, 400);
        const bad = list.filter(p => !p || !PRED_ID.test(p.id || ""));
        if (bad.length) return json(req, { error: "Each prediction needs an id like YYYY-MM-DD-league-away-home" }, 400);
        const stmt = env.DB.prepare(
          "INSERT INTO predictions (id, created_at, event, pick, status, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
          "ON CONFLICT(id) DO UPDATE SET event=excluded.event, pick=excluded.pick, status=excluded.status, data=excluded.data"
        );
        await env.DB.batch(list.map(p => stmt.bind(p.id, p.createdAt || now, p.event ?? null, p.pick ?? null, p.status ?? null, JSON.stringify(p))));
        const ids = list.map(p => p.id);
        const { results } = await env.DB.prepare(
          `SELECT COUNT(*) AS n FROM predictions WHERE id IN (${ids.map((_, i) => "?" + (i + 1)).join(",")})`
        ).bind(...ids).all();
        return json(req, { saved: results[0].n === ids.length, count: results[0].n });
      }

      const m = path.match(/^\/api\/(settings|chats)(?:\/([A-Za-z0-9_-]{1,80}))?$/);
      if (m) {
        const [, table, id] = m;
        const col = table === "settings" ? "updated_at" : "created_at";
        if (req.method === "GET" && id) {
          const r = await env.DB.prepare(`SELECT data FROM ${table} WHERE id=?1`).bind(id).first();
          return r ? json(req, JSON.parse(r.data)) : json(req, { error: "Not found" }, 404);
        }
        if (req.method === "GET") {
          const { results } = await env.DB.prepare(`SELECT id, ${col} AS at FROM ${table} ORDER BY ${col} DESC LIMIT 100`).all();
          return json(req, { [table]: results });
        }
        if (req.method === "POST" && id) {
          const b = await body(req);
          await env.DB.prepare(
            `INSERT INTO ${table} (id, ${col}, data) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data` +
            (table === "settings" ? ", updated_at=excluded.updated_at" : "")
          ).bind(id, now, JSON.stringify(b)).run();
          return json(req, { saved: true, id });
        }
      }

      return json(req, { error: "Not found" }, 404);
    } catch (e) {
      return json(req, { error: String(e.message || e) }, e instanceof SyntaxError ? 400 : 500);
    }
  },
};

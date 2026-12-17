// GameEdge on Cloudflare: Worker + D1 (+ Workers AI for chat).
// Runs on its own, without the Meta AI app:
//  - Hourly cron pulls live scores and odds from ESPN's public scoreboards,
//    adds ESPN's matchup projection and injuries as evidence, makes picks
//    (shrunk toward the market), and grades finished games.
//  - Public reads: /api/health, /api/feed, /api/predictions, /api/ledger
//  - POST /api/refresh (public, at most once per 10 minutes)
//  - POST /api/chat (no key needed): only from the GameEdge site, capped per visitor per hour
//    and per day so Workers AI stays inside the free allowance. Settings come with each request
//    from the browser. Chats are not saved on the server unless the access key is sent.
//  - Private (Authorization: Bearer <WRITE_TOKEN>): /api/settings/<id>, /api/chats/<id>,
//    POST /api/feed, POST /api/predictions (manual overrides). The key also lifts the chat caps.
// WRITE_TOKEN is an optional Worker secret. Without it, only the private routes are off.

const ALLOWED_ORIGINS = ["https://hazeues12.github.io"];
const PRED_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/i;
const AI_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const LEAGUES = [
  { key: "nfl", path: "football/nfl", sigma: 13.5, twoWay: true, projection: true },
  { key: "nba", path: "basketball/nba", sigma: 12, twoWay: true, projection: true },
  { key: "ncaaf", path: "football/college-football", sigma: 16, twoWay: true, projection: true },
  { key: "ncaab", path: "basketball/mens-college-basketball", sigma: 11, twoWay: true, projection: true },
  { key: "nhl", path: "hockey/nhl", sigma: null, twoWay: true, projection: false },
  { key: "mlb", path: "baseball/mlb", sigma: null, twoWay: true, projection: false },
  { key: "epl", path: "soccer/eng.1", sigma: null, twoWay: false, projection: false },
];
const SHRINK = 0.35;        // how far the model moves from the market toward ESPN's projection
const MIN_EDGE = 0.03;      // no bet below a 3-point edge
const SUMMARY_CAP = 18;     // ESPN summary fetches per run (free plan allows 50 subrequests)
const REFRESH_GAP_MS = 10 * 60 * 1000;
const CHAT_PER_HOUR = 15;   // per visitor (hashed IP), without the access key
const CHAT_PER_DAY = 60;    // whole site, without the access key (~130 AI neurons each; free allowance is 10,000/day)

// ---------- helpers ----------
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
    status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(req), ...extra },
  });
}
function authed(req, env) {
  if (!env.WRITE_TOKEN) return "off";
  return (req.headers.get("Authorization") || "") === `Bearer ${env.WRITE_TOKEN}` ? "ok" : "no";
}
async function readBody(req) {
  const t = await req.text();
  if (t.length > 1_000_000) throw new Error("Body too large (1 MB max)");
  return JSON.parse(t);
}
const num = (v) => { if (v === null || v === undefined || v === "") return null; const n = Number(String(v).replace(/[^0-9.+-]/g, "")); return Number.isFinite(n) ? n : null; };
const implied = (ml) => ml == null ? null : ml < 0 ? -ml / (-ml + 100) : 100 / (ml + 100);
const payout = (ml) => ml < 0 ? 100 * 100 / -ml : ml; // profit on a $100 win
const r3 = (x) => x == null ? null : Math.round(x * 1000) / 1000;
function normCdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; }
function etParts(d) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { ymd: `${p.year}${p.month}${p.day}`, iso: `${p.year}-${p.month}-${p.day}` };
}
function etLabel(d) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d) + " ET";
}
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
async function getJSON(url) {
  const r = await fetch(url, { headers: { "User-Agent": "GameEdge/1.0", "Accept": "application/json" }, cf: { cacheTtl: 60 } });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).pathname}`);
  return r.json();
}

// ---------- ESPN parsing ----------
function parseOdds(comp) {
  const o = (comp.odds || [])[0];
  if (!o) return null;
  // American odds are never between -100 and +100; ESPN sends 0 when there is no moneyline (big college spreads).
  const ml = (...vs) => { for (const v of vs) { const n = num(v); if (n != null && Math.abs(n) >= 100) return n; } return null; };
  const mlHome = ml(o.homeTeamOdds?.moneyLine, o.moneyline?.home?.close?.odds, o.moneyline?.home?.open?.odds);
  const mlAway = ml(o.awayTeamOdds?.moneyLine, o.moneyline?.away?.close?.odds, o.moneyline?.away?.open?.odds);
  let spreadHome = num(o.pointSpread?.home?.close?.line) ?? null;
  if (spreadHome == null && o.spread != null) {
    // ESPN's plain "spread" is listed for the favorite in "details"; derive the home line from details.
    const s = num(o.spread);
    const favHome = o.homeTeamOdds?.favorite === true ? true : o.awayTeamOdds?.favorite === true ? false : null;
    spreadHome = s == null ? null : favHome === false ? Math.abs(s) : favHome === true ? -Math.abs(s) : s;
  }
  return { provider: o.provider?.name || "listed", details: o.details || null, overUnder: num(o.overUnder), spreadHome, mlHome, mlAway };
}
function parseEvent(ev, lg) {
  const comp = (ev.competitions || [])[0] || {};
  const side = (h) => (comp.competitors || []).find(c => c.homeAway === h) || {};
  const H = side("home"), A = side("away");
  const team = (c) => ({ abbr: c.team?.abbreviation || "", name: c.team?.displayName || c.team?.name || "", score: num(c.score), record: c.records?.[0]?.summary || null, winner: c.winner === true });
  const st = ev.status?.type || {};
  return {
    id: String(ev.id), league: lg.key, start: ev.date, name: ev.name || "", short: ev.shortName || "",
    state: st.state || "pre", completed: !!st.completed, statusLabel: st.shortDetail || st.detail || "",
    venue: comp.venue?.fullName || null, home: team(H), away: team(A), odds: parseOdds(comp), neutral: !!comp.neutralSite,
  };
}
function marketHomeProb(g, lg) {
  const o = g.odds;
  if (!o) return null;
  if (o.mlHome != null && o.mlAway != null) {
    const h = implied(o.mlHome), a = implied(o.mlAway);
    return { p: h / (h + a), how: "moneyline, vig removed" };
  }
  if (o.spreadHome != null && lg.sigma) return { p: normCdf(-o.spreadHome / lg.sigma), how: `spread ${o.spreadHome} converted with sd ${lg.sigma}` };
  return null;
}
async function fetchSummary(lg, id) {
  const j = await getJSON(`https://site.api.espn.com/apis/site/v2/sports/${lg.path}/summary?event=${id}`);
  const proj = num(j.predictor?.homeTeam?.gameProjection ?? j.predictor?.homeTeam?.statistics?.find?.(s => /projection/i.test(s.name))?.value);
  const injuries = (j.injuries || []).map(t => ({
    team: t.team?.abbreviation || t.team?.displayName || "",
    out: (t.injuries || []).filter(i => /out|doubtful|questionable/i.test(i.status || i.type?.description || ""))
      .slice(0, 4).map(i => `${i.athlete?.displayName || "Player"} (${i.status || i.type?.description})`),
  })).filter(t => t.out.length);
  return { projHome: proj != null && proj > 0 && proj < 100 ? proj / 100 : null, injuries };
}

// ---------- prediction model ----------
function buildPrediction(g, lg, mk, summary, nowIso) {
  const espn = summary?.projHome ?? null;
  const pMarket = mk.p;
  const pModel = espn == null ? pMarket : pMarket + SHRINK * (espn - pMarket);
  const o = g.odds;
  const sides = [
    { team: g.home.abbr || g.home.name, isHome: true, pm: pModel, pk: pMarket, ml: o.mlHome },
    { team: g.away.abbr || g.away.name, isHome: false, pm: 1 - pModel, pk: 1 - pMarket, ml: o.mlAway },
  ];
  let best = null;
  for (const s of sides) {
    s.edge = s.pm - s.pk;
    s.ev = s.ml != null ? s.pm * payout(s.ml) - (1 - s.pm) * 100 : null;
    if (!best || s.edge > best.edge) best = s;
  }
  const isBet = espn != null && best.edge >= MIN_EDGE && best.ev != null && best.ev > 0;
  const spreadHalf = espn == null ? 0.05 : Math.abs(espn - pMarket) / 2 + 0.03;
  const evidence = [`Market: ${mk.how} (${o.provider}${o.details ? ", " + o.details : ""}).`];
  if (espn != null) evidence.push(`ESPN matchup projection: ${g.home.abbr} ${Math.round(espn * 100)}%.`);
  else evidence.push("No independent projection for this game, so the model equals the market.");
  for (const t of summary?.injuries || []) evidence.push(`${t.team} injuries: ${t.out.join(", ")}.`);
  const day = etParts(new Date(g.start)).iso;
  return {
    id: `${day}-${lg.key}-${slug(g.away.abbr || g.away.name)}-${slug(g.home.abbr || g.home.name)}`,
    gameId: g.id, league: lg.key, start: g.start, createdAt: nowIso,
    event: `${g.away.name} at ${g.home.name}`,
    pick: isBet ? `${best.team} ML` : "No bet",
    side: isBet ? (best.isHome ? "home" : "away") : null,
    modelProbHome: r3(pModel), marketProbHome: r3(pMarket), espnProbHome: r3(espn),
    modelProb: isBet ? r3(best.pm) : null, marketProb: isBet ? r3(best.pk) : null,
    price: isBet ? best.ml : null, edge: isBet ? r3(best.edge) : r3(best.edge),
    evPer100: isBet && best.ev != null ? Math.round(best.ev * 100) / 100 : null,
    range: [r3(Math.max(0.01, pModel - spreadHalf)), r3(Math.min(0.99, pModel + spreadHalf))],
    confidence: !isBet ? "none" : best.edge >= 0.07 ? "medium" : "low",
    evidence, status: "pending", closingProbHome: r3(pMarket), closingPrice: isBet ? best.ml : null,
  };
}
function grade(p, g) {
  const hs = g.home.score, as = g.away.score;
  if (hs == null || as == null) return null;
  if (hs === as) return { ...p, status: "push", outcome: "tie", gradedAt: new Date().toISOString() };
  const o = hs > as ? 1 : 0;
  const pm = Math.min(0.999, Math.max(0.001, p.modelProbHome)), pk = Math.min(0.999, Math.max(0.001, p.marketProbHome));
  const out = {
    ...p, status: "graded", outcome: o ? "home" : "away", finalScore: `${g.away.abbr} ${as}, ${g.home.abbr} ${hs}`,
    brier: r3((pm - o) ** 2), logLoss: r3(-(o * Math.log(pm) + (1 - o) * Math.log(1 - pm))),
    marketBrier: r3((pk - o) ** 2), gradedAt: new Date().toISOString(),
  };
  if (p.side) {
    const won = (p.side === "home") === (o === 1);
    out.result = won ? "win" : "loss";
    out.units = r3(won ? payout(p.price) / 100 : -1);
    const closeSide = p.side === "home" ? p.closingProbHome : 1 - p.closingProbHome;
    out.clv = r3(closeSide - p.marketProb);
  }
  return out;
}

// ---------- the hourly job ----------
async function refresh(env) {
  const now = new Date(), nowIso = now.toISOString();
  const days = [-1, 0, 1].map(k => etParts(new Date(now.getTime() + k * 864e5)).ymd);
  const games = [], gaps = [];
  for (const lg of LEAGUES) {
    for (const d of days) {
      try {
        const j = await getJSON(`https://site.api.espn.com/apis/site/v2/sports/${lg.path}/scoreboard?dates=${d}`);
        for (const ev of j.events || []) games.push(parseEvent(ev, lg));
      } catch (e) { gaps.push(`${lg.key} ${d}: ${e.message}`); }
    }
  }
  const byId = new Map(games.map(g => [g.id, g]));
  const lgOf = Object.fromEntries(LEAGUES.map(l => [l.key, l]));

  // Existing open predictions for these games (one query).
  const ids = [...byId.keys()];
  const existing = new Map();
  if (ids.length) {
    const { results } = await env.DB.prepare(
      "SELECT id, data FROM predictions WHERE json_extract(data,'$.gameId') IN (SELECT value FROM json_each(?1))"
    ).bind(JSON.stringify(ids)).all();
    for (const r of results) { const p = JSON.parse(r.data); existing.set(p.gameId, p); }
  }

  const upserts = [];
  let summaries = 0, created = 0, graded = 0;
  // Earliest games first so the soonest ones get projections first.
  const pre = games.filter(g => g.state === "pre" && lgOf[g.league].twoWay).sort((a, b) => a.start.localeCompare(b.start));
  for (const g of pre) {
    const lg = lgOf[g.league], mk = marketHomeProb(g, lg);
    if (!mk) continue;
    const old = existing.get(g.id);
    if (old) { // locked prediction: only track the closing line
      const closeHome = r3(mk.p);
      const closingPrice = old.side === "home" ? g.odds.mlHome : old.side === "away" ? g.odds.mlAway : null;
      if (closeHome !== old.closingProbHome || closingPrice !== old.closingPrice) upserts.push({ ...old, closingProbHome: closeHome, closingPrice });
      continue;
    }
    let summary = null;
    if (lg.projection) {
      if (summaries >= SUMMARY_CAP) continue; // wait for the next run so the projection is included
      summaries++;
      try { summary = await fetchSummary(lg, g.id); } catch (e) { gaps.push(`summary ${g.short}: ${e.message}`); }
    }
    upserts.push(buildPrediction(g, lg, mk, summary, nowIso));
    created++;
  }
  for (const [gid, p] of existing) {
    const g = byId.get(gid);
    if (p.status === "pending" && g && g.state === "post" && g.completed) {
      const gp = grade(p, g); if (gp) { upserts.push(gp); graded++; }
    }
  }
  if (upserts.length) {
    await env.DB.prepare(
      `INSERT INTO predictions (id, created_at, event, pick, status, data)
       SELECT json_extract(value,'$.id'), json_extract(value,'$.createdAt'), json_extract(value,'$.event'),
              json_extract(value,'$.pick'), json_extract(value,'$.status'), value
       FROM json_each(?1) WHERE 1
       ON CONFLICT(id) DO UPDATE SET pick=excluded.pick, status=excluded.status, data=excluded.data`
    ).bind(JSON.stringify(upserts)).run();
  }

  // Feed
  const relevant = games.filter(g => g.state !== "post" || (now - new Date(g.start)) < 36 * 3600e3)
    .sort((a, b) => a.start.localeCompare(b.start));
  const openPreds = new Map([...existing.values(), ...upserts].map(p => [p.gameId, p]));
  const feedGames = relevant.map(g => {
    const p = openPreds.get(g.id);
    return {
      id: g.id, league: g.league, away: g.away, home: g.home, start: g.start,
      startLabel: etLabel(new Date(g.start)), status: g.state, statusLabel: g.statusLabel,
      scoreLabel: g.home.score != null && g.state !== "pre" ? `${g.away.abbr} ${g.away.score}, ${g.home.abbr} ${g.home.score}` : null,
      oddsLabel: g.odds ? [g.odds.details, g.odds.overUnder != null ? `O/U ${g.odds.overUnder}` : null, g.odds.mlHome != null ? `ML ${g.away.abbr} ${g.odds.mlAway > 0 ? "+" : ""}${g.odds.mlAway} / ${g.home.abbr} ${g.odds.mlHome > 0 ? "+" : ""}${g.odds.mlHome}` : null].filter(Boolean).join(" · ") : null,
      venue: g.venue, prediction: p ? { id: p.id, pick: p.pick, modelProbHome: p.modelProbHome, marketProbHome: p.marketProbHome, edge: p.edge, status: p.status } : null,
    };
  });
  const bets = feedGames.filter(g => g.prediction && g.prediction.pick !== "No bet" && g.status === "pre");
  const live = feedGames.filter(g => g.status === "in").length;
  const finals = feedGames.filter(g => g.status === "post").length;
  const items = bets.slice(0, 8).map(g => ({ category: "Pick", title: `${g.away.abbr} at ${g.home.abbr}: ${g.prediction.pick}`, detail: `Edge ${Math.round(g.prediction.edge * 1000) / 10} pts, ${g.startLabel}`, source: "GameEdge model on ESPN data" }));
  const feed = {
    updatedAt: nowIso, updatedLabel: etLabel(now),
    summary: `${feedGames.length} games tracked across ${new Set(feedGames.map(g => g.league)).size} leagues: ${live} live, ${finals} final. ${bets.length} upcoming game${bets.length === 1 ? "" : "s"} clear the ${MIN_EDGE * 100}-point edge bar; the rest are no bet. This run made ${created} new predictions and graded ${graded}.`,
    items, games: feedGames, gaps,
    sourceQuality: "Scores, odds, projections and injuries come from ESPN's public endpoints. Odds are the single book ESPN lists, not a best-price search.",
    modelAudit: `Model = market + ${SHRINK} x (ESPN projection - market). No projection means no bet. Predictions lock at first sight; later odds are tracked as the closing line.`,
  };
  const led = await ledger(env); // precomputed so page views read one row, not the whole ledger
  await env.DB.batch([
    env.DB.prepare("INSERT INTO feed (id, updated_at, data) VALUES ('latest', ?1, ?2) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, data=excluded.data").bind(nowIso, JSON.stringify(feed)),
    env.DB.prepare("INSERT INTO feed (id, updated_at, data) VALUES ('ledger', ?1, ?2) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, data=excluded.data").bind(nowIso, JSON.stringify({ updatedAt: nowIso, ...led })),
    env.DB.prepare("INSERT INTO meta (key, value) VALUES ('last_refresh', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(nowIso),
    env.DB.prepare("DELETE FROM meta WHERE key LIKE 'rl:%' AND substr(key, 4, 10) < ?1").bind(nowIso.slice(0, 10)), // old chat-limit counters
  ]);
  await purge();
  return { ok: true, updatedAt: nowIso, games: feedGames.length, created, graded, summaries, gaps: gaps.length };
}

// ---------- ledger stats ----------
async function ledger(env) {
  const { results } = await env.DB.prepare(
    "SELECT data FROM predictions WHERE status IN ('graded','push') ORDER BY created_at DESC LIMIT 3000"
  ).all();
  const rows = results.map(r => JSON.parse(r.data)).filter(p => p.status === "graded");
  const n = rows.length;
  const avg = (f) => n ? r3(rows.reduce((s, p) => s + (f(p) ?? 0), 0) / n) : null;
  const bets = rows.filter(p => p.result);
  const bins = Array.from({ length: 10 }, (_, i) => ({ bin: `${i * 10}-${i * 10 + 10}%`, n: 0, predicted: 0, actual: 0 }));
  for (const p of rows) {
    const b = bins[Math.min(9, Math.floor(p.modelProbHome * 10))];
    b.n++; b.predicted += p.modelProbHome; b.actual += p.outcome === "home" ? 1 : 0;
  }
  const clvs = bets.filter(p => p.clv != null);
  return {
    graded: n, brier: avg(p => p.brier), marketBrier: avg(p => p.marketBrier), logLoss: avg(p => p.logLoss),
    bets: bets.length, wins: bets.filter(p => p.result === "win").length, losses: bets.filter(p => p.result === "loss").length,
    units: r3(bets.reduce((s, p) => s + (p.units || 0), 0)),
    avgClv: clvs.length ? r3(clvs.reduce((s, p) => s + p.clv, 0) / clvs.length) : null,
    calibration: bins.filter(b => b.n).map(b => ({ bin: b.bin, n: b.n, predicted: r3(b.predicted / b.n), actual: r3(b.actual / b.n) })),
    recent: rows.slice(0, 25).map(p => ({ id: p.id, event: p.event, pick: p.pick, finalScore: p.finalScore, result: p.result || null, units: p.units ?? null, brier: p.brier })),
  };
}

// ---------- chat ----------
function cleanSettings(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const out = {};
  for (const k of ["bankroll", "unit", "risk", "leagues", "donots"]) if (x[k] != null) out[k] = String(x[k]).slice(0, 300);
  return out;
}
async function chatAllowed(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("gameedge:" + ip));
  const tag = [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("");
  const iso = new Date().toISOString(); const day = iso.slice(0, 10); const hour = iso.slice(0, 13);
  const up = "INSERT INTO meta (key, value) VALUES (?1, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value";
  const [d, i] = await env.DB.batch([
    env.DB.prepare(up).bind(`rl:${day}:day`),
    env.DB.prepare(up).bind(`rl:${day}:${hour.slice(11)}:${tag}`),
  ]);
  const dayN = Number(d.results[0].value), ipN = Number(i.results[0].value);
  if (ipN > CHAT_PER_HOUR) return `You've hit ${CHAT_PER_HOUR} chats this hour. Try again next hour.`;
  if (dayN > CHAT_PER_DAY) return `GameEdge chat hit its ${CHAT_PER_DAY}-chat daily limit. It resets at 7 PM ET.`;
  return null;
}
async function chat(env, b, saveAllowed) {
  if (!env.AI) throw new Error("Workers AI is not bound");
  const msgs = (b.messages || []).filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").slice(-12)
    .map(m => ({ role: m.role, content: m.content.slice(0, 6000) }));
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") throw new Error("Send at least one user message");
  const [f, s, l] = await Promise.all([
    env.DB.prepare("SELECT data FROM feed WHERE id='latest'").first(),
    env.DB.prepare("SELECT data FROM settings WHERE id='main'").first(),
    env.DB.prepare("SELECT data FROM feed WHERE id='ledger'").first().then(r => r ? JSON.parse(r.data) : {}),
  ]);
  const feed = f ? JSON.parse(f.data) : null;
  const all = feed?.games || [];
  const isPick = (g) => g.prediction?.pick && g.prediction.pick !== "No bet";
  const ctx = {
    updated: feed?.updatedLabel || "never",
    bets: all.filter(isPick).map(g => ({ league: g.league, game: `${g.away.abbr} at ${g.home.abbr}`, start: g.startLabel, pick: g.prediction.pick, edgePoints: g.prediction.edge != null ? Math.round(g.prediction.edge * 1000) / 10 : null, odds: g.oddsLabel, status: g.statusLabel })),
    games: [...all.filter(isPick), ...all.filter(g => !isPick(g))].slice(0, 60).map(g => ({ league: g.league, game: `${g.away.abbr} at ${g.home.abbr}`, start: g.startLabel, status: g.statusLabel, score: g.scoreLabel, odds: g.oddsLabel, pick: g.prediction?.pick, modelHome: g.prediction?.modelProbHome, marketHome: g.prediction?.marketProbHome })),
    ledger: { graded: l.graded, brier: l.brier, marketBrier: l.marketBrier, record: `${l.wins}-${l.losses}`, units: l.units, avgClv: l.avgClv },
    settings: cleanSettings(b.settings) || (s ? JSON.parse(s.data) : {}),
  };
  const system = `You are GameEdge, a plain-text sports and betting-markets research assistant.
Rules: Use only the DATA below and what the user tells you. DATA.bets is the complete list of the model's current picks; every other game is "no bet". Quote numbers from DATA as given and do not recompute probabilities. Never invent scores, prices, injuries, odds or closing lines; if something is not in DATA, say you don't have it.
Shrink opinions toward the market, give probability ranges, and say "no bet" when the edge is small. Respect the user's settings (bankroll, unit, risk, do-nots).
If the user pastes messy text (lines, slips, notes), pull out the games, sides, prices and stakes into a clean list and check them against DATA.
Keep answers short and plain. This is research, not a guarantee.
DATA: ${JSON.stringify(ctx)}`;
  const r = await env.AI.run(AI_MODEL, { messages: [{ role: "system", content: system }, ...msgs], max_tokens: 700 });
  const answer = r.response || r.result?.response || "";
  if (saveAllowed && b.chatId && /^[A-Za-z0-9_-]{1,80}$/.test(b.chatId)) {
    const saved = [...msgs, { role: "assistant", content: answer }];
    await env.DB.prepare("INSERT INTO chats (id, created_at, data) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data")
      .bind(b.chatId, new Date().toISOString(), JSON.stringify({ messages: saved })).run();
  }
  return { answer };
}

// ---------- cache ----------
// Note: the Cache API does nothing on *.workers.dev, so these are no-ops until a custom domain is added.
const CACHED = ["/api/feed", "/api/predictions", "/api/ledger", "/api/health"];
const cacheKey = (path) => new Request(`https://gameedge-cache.internal${path}`);
async function purge() { await Promise.all(CACHED.map(p => caches.default.delete(cacheKey(p)))); }
async function cachedJSON(req, path, ttl, make) {
  const key = cacheKey(path + (new URL(req.url).search || ""));
  const hit = await caches.default.match(key);
  let body, status;
  if (hit) { body = await hit.text(); status = hit.status; }
  else {
    const out = await make();
    status = out.status || 200; body = JSON.stringify(out.body);
    await caches.default.put(key, new Response(body, { status, headers: { "Cache-Control": `public, max-age=${ttl}` } }));
  }
  return new Response(body, { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${Math.min(ttl, 60)}`, ...cors(req) } });
}

// ---------- router ----------
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(refresh(env)); },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    try {
      if (req.method === "GET" && (path === "/" || path === "/api/health")) {
        return cachedJSON(req, "/api/health", 30, async () => {
          const r = await env.DB.prepare("SELECT (SELECT updated_at FROM feed WHERE id='latest') AS feed_updated, (SELECT COUNT(*) FROM predictions) AS predictions, (SELECT value FROM meta WHERE key='last_refresh') AS last_refresh").first();
          return { body: { ok: true, service: "gameedge-api", private: env.WRITE_TOKEN ? "on" : "off", chat: env.AI ? "on" : "off", chatKeyNeeded: false, chatPerHour: CHAT_PER_HOUR, chatPerDay: CHAT_PER_DAY, ...r } };
        });
      }
      if (req.method === "GET" && path === "/api/feed") {
        return cachedJSON(req, path, 120, async () => {
          const r = await env.DB.prepare("SELECT data FROM feed WHERE id='latest'").first();
          return r ? { body: JSON.parse(r.data) } : { status: 404, body: { empty: true } };
        });
      }
      if (req.method === "GET" && path === "/api/predictions") {
        return cachedJSON(req, path, 120, async () => {
          const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1), 200);
          const status = url.searchParams.get("status");
          const stmt = status
            ? env.DB.prepare("SELECT data FROM predictions WHERE status=?2 ORDER BY created_at DESC LIMIT ?1").bind(limit, status)
            : env.DB.prepare("SELECT data FROM predictions ORDER BY created_at DESC LIMIT ?1").bind(limit);
          const { results } = await stmt.all();
          return { body: { predictions: results.map(r => JSON.parse(r.data)) } };
        });
      }
      if (req.method === "GET" && path === "/api/ledger") {
        return cachedJSON(req, path, 300, async () => {
          const r = await env.DB.prepare("SELECT data FROM feed WHERE id='ledger'").first();
          return { body: r ? JSON.parse(r.data) : await ledger(env) };
        });
      }
      if (req.method === "POST" && path === "/api/refresh") {
        const last = await env.DB.prepare("SELECT value FROM meta WHERE key='last_refresh'").first();
        if (last && Date.now() - Date.parse(last.value) < REFRESH_GAP_MS)
          return json(req, { ok: true, skipped: "refreshed less than 10 minutes ago", lastRefresh: last.value });
        return json(req, await refresh(env));
      }

      if (req.method === "POST" && path === "/api/chat") {
        const ok = authed(req, env) === "ok";
        if (!ok) {
          if (req.headers.get("Origin") !== ALLOWED_ORIGINS[0]) return json(req, { error: "Chat only works from the GameEdge site." }, 403);
          const block = await chatAllowed(req, env);
          if (block) return json(req, { error: block }, 429);
        }
        return json(req, await chat(env, await readBody(req), ok));
      }

      // ----- private -----
      const a = authed(req, env);
      if (a === "off") return json(req, { error: "Private features are off until WRITE_TOKEN is set on the Worker." }, 503);
      if (a === "no") return json(req, { error: "Wrong access key" }, 401);
      const now = new Date().toISOString();

      if (req.method === "POST" && path === "/api/feed") {
        const b = await readBody(req); const updatedAt = b.updatedAt || now;
        await env.DB.prepare("INSERT INTO feed (id, updated_at, data) VALUES ('latest', ?1, ?2) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, data=excluded.data").bind(updatedAt, JSON.stringify({ ...b, updatedAt })).run();
        await purge();
        return json(req, { saved: true, updatedAt });
      }
      if (req.method === "POST" && path === "/api/predictions") {
        const b = await readBody(req); const list = Array.isArray(b) ? b : [b];
        if (list.length > 200) return json(req, { error: "200 predictions max per request" }, 400);
        if (list.some(p => !p || !PRED_ID.test(p.id || ""))) return json(req, { error: "Each prediction needs an id like YYYY-MM-DD-league-away-home" }, 400);
        const rows = list.map(p => ({ ...p, createdAt: p.createdAt || now }));
        await env.DB.prepare(
          `INSERT INTO predictions (id, created_at, event, pick, status, data)
           SELECT json_extract(value,'$.id'), json_extract(value,'$.createdAt'), json_extract(value,'$.event'), json_extract(value,'$.pick'), json_extract(value,'$.status'), value
           FROM json_each(?1) WHERE 1 ON CONFLICT(id) DO UPDATE SET pick=excluded.pick, status=excluded.status, data=excluded.data`
        ).bind(JSON.stringify(rows)).run();
        await purge();
        return json(req, { saved: true, count: rows.length });
      }
      const m = path.match(/^\/api\/(settings|chats)(?:\/([A-Za-z0-9_-]{1,80}))?$/);
      if (m) {
        const [, table, id] = m; const col = table === "settings" ? "updated_at" : "created_at";
        if (req.method === "GET" && id) {
          const r = await env.DB.prepare(`SELECT data FROM ${table} WHERE id=?1`).bind(id).first();
          return r ? json(req, JSON.parse(r.data)) : json(req, { error: "Not found" }, 404);
        }
        if (req.method === "GET") {
          const { results } = await env.DB.prepare(`SELECT id, ${col} AS at FROM ${table} ORDER BY ${col} DESC LIMIT 100`).all();
          return json(req, { [table]: results });
        }
        if (req.method === "POST" && id) {
          const b = await readBody(req);
          await env.DB.prepare(`INSERT INTO ${table} (id, ${col}, data) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data=excluded.data` + (table === "settings" ? ", updated_at=excluded.updated_at" : "")).bind(id, now, JSON.stringify(b)).run();
          return json(req, { saved: true, id });
        }
      }
      return json(req, { error: "Not found" }, 404);
    } catch (e) {
      return json(req, { error: String(e.message || e) }, e instanceof SyntaxError ? 400 : 500);
    }
  },
};

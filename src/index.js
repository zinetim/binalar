const SOURCE = "binalar";
const BASE = "https://binalar.az/";
const UA = "Mozilla/5.0 (compatible; ListingsPanel/1.0; personal-analysis)";
const MAX_PAGES = 3;
const LISTING_RE = /^\/([^\/]+)-(\d{4,})\/?$/;
const PRICE_RE = /(\d[\d\s]*\d|\d)\s*(₼|AZN)(?:\s*\/\s*(ay|gün))?/;
const CITY_RE = /(Bakı|Abşeron|Xırdalan|Sumqayıt|Gəncə|Naxçıvan MR) \/ ([^\/]{2,30}?) \//;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT,
    deal TEXT,
    price REAL,
    currency TEXT,
    period TEXT,
    rooms INTEGER,
    area_m2 REAL,
    location TEXT,
    card_text TEXT,
    first_seen TEXT NOT NULL,
    UNIQUE(source, external_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_first_seen ON listings(first_seen)`,
];

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  for (const sql of SCHEMA) await env.DB.prepare(sql).run();
  schemaReady = true;
}

const strip = s => s
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;|&#160;/g, " ")
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

async function robotsAllowed() {
  try {
    const r = await fetch(BASE + "robots.txt", { headers: { "User-Agent": UA } });
    if (!r.ok) return true;
    return !/^Disallow:\s*\/\s*$/im.test(await r.text());
  } catch {
    return true;
  }
}

function parseCard(h, text) {
  const p = PRICE_RE.exec(text);
  const am = /(\d+(?:[.,]\d+)?)\s*(?:m²|m2)/.exec(text);
  const rm = /(\d+)-otaqli/.exec(h.path);
  const cm = CITY_RE.exec(text);
  return {
    url: h.url,
    title: h.path.slice(1),
    deal: h.path.includes("kiraye") ? "rent" : h.path.includes("satilir") ? "sale" : null,
    price: p ? Number(p[1].replace(/\D/g, "")) : null,
    currency: p ? "AZN" : null,
    period: p?.[3] ?? null,
    rooms: rm ? Number(rm[1]) : null,
    area_m2: am ? Number(am[1].replace(",", ".")) : null,
    location: cm ? `${cm[1]} / ${cm[2]}` : null,
    card_text: text.slice(0, 1500),
    external_id: h.id,
  };
}

function parsePage(html) {
  const hits = [], seen = new Set();
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    let u;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), BASE); } catch { continue; }
    if (u.hostname !== "binalar.az" && u.hostname !== "www.binalar.az") continue;
    const id = LISTING_RE.exec(u.pathname)?.[2];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    hits.push({ id, path: u.pathname, url: u.href, pos: m.index });
  }
  return hits.map((h, i) => {
    const seg = html.slice(h.pos, hits[i + 1]?.pos ?? h.pos + 4000);
    const text = strip(seg).replace(/\/\S*-\d{4,}/g, " ");
    return parseCard(h, text);
  });
}

function nextUrl(html) {
  const m = /href="([^"]*cursor_direction=next[^"]*)"/.exec(html);
  return m ? new URL(m[1].replace(/&amp;/g, "&"), BASE).href : null;
}

async function scrape(env) {
  await ensureSchema(env);
  if (!(await robotsAllowed())) return 0;
  let url = BASE, total = 0;
  for (let page = 1; page <= MAX_PAGES && url; page++) {
    if (page > 1) await new Promise(res => setTimeout(res, 2000));
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) break;
    const html = await r.text();
    const items = parsePage(html);
    if (!items.length) break;
    const now = new Date().toISOString();
    const results = await env.DB.batch(items.map(x => env.DB.prepare(
      `INSERT OR IGNORE INTO listings (source, external_id, url, title, deal, price, currency, period, rooms, area_m2, location, card_text, first_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(SOURCE, x.external_id, x.url, x.title, x.deal, x.price, x.currency, x.period,
           x.rooms, x.area_m2, x.location, x.card_text, now)));
    const added = results.reduce((s, q) => s + (q.meta?.changes ?? 0), 0);
    total += added;
    if (!added) break;
    url = nextUrl(html);
  }
  return total;
}

async function api(url, env) {
  await ensureSchema(env);
  const hours = Math.min(Math.max(Number(url.searchParams.get("hours")) || 24, 1), 168);
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  const [items, total] = await Promise.all([
    env.DB.prepare(
      "SELECT first_seen, deal, price, currency, period, rooms, area_m2, location, url FROM listings WHERE first_seen >= ? ORDER BY first_seen DESC LIMIT 1000"
    ).bind(since).all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM listings").first(),
  ]);
  return Response.json({ total: total.n, items: items.results });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/listings") return await api(url, env);
      if (url.pathname === "/run") {
        if (!env.RUN_KEY || url.searchParams.get("key") !== env.RUN_KEY)
          return new Response("forbidden", { status: 403 });
        return Response.json({ new: await scrape(env) });
      }
      return env.ASSETS.fetch(request);
    } catch (e) {
      return new Response("Xəta: " + e.message, { status: 500 });
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scrape(env).catch(e => console.log("scrape xətası:", e.message)));
  },
};

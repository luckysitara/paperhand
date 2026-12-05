import { NextRequest, NextResponse } from "next/server";

/**
 * Price proxy for the Degen up/down rounds.
 *
 *   GET /api/pyth?assets=BTC,ETH            -> latest prices
 *   GET /api/pyth?assets=BTC,ETH&at=<unix>  -> prices at that time (price to beat)
 *
 * Primary: Pyth Lazer WebSocket (real-time, same oracle Jupiter reads).
 * Fallback: CoinGecko Pro REST.
 * Historical: Pyth Hermes REST (point-in-time oracle queries).
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
let WS: (new (url: string, protocols?: string[]) => any) | null = null;
try { WS = require("ws"); } catch { /* edge runtime */ }

type Quote = { price: number; publishTime: number };

// ── Pyth Lazer feed IDs (numeric) ───────────────────────────────────────
const LAZER_IDS: Record<string, number> = {
  BTC: 1, ETH: 2, SOL: 6, SUI: 11, DOGE: 13, XRP: 14,
  BNB: 15, AVAX: 18, LINK: 19, NEAR: 27, JUP: 92, HYPE: 110,
};
const LAZER_ID_TO_ASSET = new Map(Object.entries(LAZER_IDS).map(([a, id]) => [id, a]));

// ── (Hermes removed — Lazer key doesn't auth Hermes; using snapshots + CoinGecko) ──

// ── CoinGecko ID mapping (fallback) ─────────────────────────────────────
const CG_IDS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana", XRP: "ripple",
  BNB: "binancecoin", DOGE: "dogecoin", HYPE: "hyperliquid",
  JUP: "jupiter-exchange-solana", SUI: "sui", AVAX: "avalanche-2",
  NEAR: "near", LINK: "chainlink",
};
const CG_ID_TO_ASSET = Object.fromEntries(Object.entries(CG_IDS).map(([a, id]) => [id, a]));

// ── Pyth Lazer WebSocket (real-time push, sub-second) ───────────────────
const lazerCache = new Map<string, Quote>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lazerWs: any = null;
let lazerConnecting = false;

function ensureLazer() {
  if (!WS) return;
  const key = process.env.PYTH_API_KEY;
  if (!key || lazerWs || lazerConnecting) return;
  lazerConnecting = true;

  const sock = new WS("wss://pyth-lazer-0.dourolabs.app/v1/stream", ["pyth-lazer-auth", key]);

  sock.on("open", () => {
    lazerConnecting = false;
    lazerWs = sock;
    const feedIds = Object.values(LAZER_IDS);
    sock.send(JSON.stringify({
      type: "subscribe",
      subscriptionId: 1,
      channel: "fixed_rate@200ms",
      formats: [],
      properties: ["price", "exponent"],
      priceFeedIds: feedIds,
      deliveryFormat: "json",
      parsed: true,
    }));
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sock.on("message", (raw: any) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === "streamUpdated" && msg.parsed?.priceFeeds) {
        const ts = msg.parsed.timestampUs ? Math.floor(Number(msg.parsed.timestampUs) / 1_000_000) : Math.floor(Date.now() / 1000);
        for (const feed of msg.parsed.priceFeeds) {
          const asset = LAZER_ID_TO_ASSET.get(feed.priceFeedId);
          if (!asset || feed.price == null || feed.exponent == null) continue;
          const price = Number(feed.price) * Math.pow(10, feed.exponent);
          lazerCache.set(asset, { price, publishTime: ts });
        }
      }
    } catch { /* ignore malformed messages */ }
  });

  sock.on("close", () => { lazerWs = null; lazerConnecting = false; setTimeout(ensureLazer, 3000); });
  sock.on("error", () => { try { sock.close(); } catch {} });
}

// ── CoinGecko REST (Pro or free, fallback) ──────────────────────────────
let cgLastCall = 0;
async function fetchCoinGeckoRest(assets: string[]): Promise<Record<string, Quote> | null> {
  const now = Date.now();
  if (now - cgLastCall < 1000) return null;
  cgLastCall = now;

  const ids = assets.map((a) => CG_IDS[a]).filter(Boolean);
  if (!ids.length) return null;

  const key = process.env.COINGECKO_API_KEY;
  const base = key ? "https://pro-api.coingecko.com" : "https://api.coingecko.com";
  const headers: Record<string, string> = {};
  if (key) headers["x-cg-pro-api-key"] = key;

  const r = await fetch(
    `${base}/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_last_updated_at=true`,
    { cache: "no-store", headers }
  );
  if (!r.ok) return null;
  const data = await r.json();

  const out: Record<string, Quote> = {};
  for (const [cgId, info] of Object.entries(data as Record<string, { usd: number; last_updated_at: number }>)) {
    const asset = CG_ID_TO_ASSET[cgId];
    if (asset && info.usd) out[asset] = { price: info.usd, publishTime: info.last_updated_at ?? Math.floor(now / 1000) };
  }
  return out;
}

// ── Historical price (precise-moment capture + rolling snapshots + CoinGecko) ──
const historical = new Map<string, Quote>();

// Rolling Lazer snapshots every 1s for near-miss lookups
const lazerSnapshots = new Map<string, Quote[]>();
const MAX_SNAP = 1800; // 1s × 1800 = 30 min of history

function snapshotLazer() {
  const now = Math.floor(Date.now() / 1000);
  for (const [asset, q] of lazerCache.entries()) {
    if (now - q.publishTime > 3) continue;
    let arr = lazerSnapshots.get(asset);
    if (!arr) { arr = []; lazerSnapshots.set(asset, arr); }
    // Dedupe: skip if same publishTime as last entry
    if (arr.length && arr[arr.length - 1].publishTime === q.publishTime) continue;
    arr.push({ price: q.price, publishTime: q.publishTime });
    if (arr.length > MAX_SNAP) arr.splice(0, arr.length - MAX_SNAP);
  }
}
setInterval(snapshotLazer, 1_000);

// Precise-moment capture: when a client requests a future openTime,
// schedule a capture at that exact second so the price-to-beat is accurate.
const scheduledCaptures = new Set<string>();

function schedulePreciseCapture(asset: string, at: number) {
  const key = `${asset}:${at}`;
  if (scheduledCaptures.has(key) || historical.has(key)) return;
  const delay = at * 1000 - Date.now();
  if (delay < -5000 || delay > 20 * 60 * 1000) return;
  scheduledCaptures.add(key);
  let bestDiff = Infinity;
  const capture = () => {
    const q = lazerCache.get(asset);
    if (!q || q.price <= 0) return;
    const diff = Math.abs(q.publishTime - at);
    if (diff < bestDiff) {
      bestDiff = diff;
      historical.set(key, { price: q.price, publishTime: q.publishTime });
    }
  };
  if (delay <= 0) {
    capture();
    scheduledCaptures.delete(key);
  } else {
    // Burst: capture at -200ms, 0, +200ms, +400ms, +600ms, +800ms, +1000ms
    for (const offset of [-200, 0, 200, 400, 600, 800, 1000]) {
      const t = delay + offset;
      if (t > 0) setTimeout(capture, t);
    }
    setTimeout(() => scheduledCaptures.delete(key), delay + 1500);
  }
}

function findSnapshot(asset: string, at: number): Quote | null {
  const arr = lazerSnapshots.get(asset);
  if (!arr || !arr.length) return null;
  let best: Quote | null = null;
  let bestDiff = Infinity;
  for (const q of arr) {
    const d = Math.abs(q.publishTime - at);
    if (d < bestDiff) { bestDiff = d; best = q; }
  }
  // With 1s snapshots, accept within 3s; fall through to CoinGecko otherwise
  return best && bestDiff <= 3 ? best : null;
}

async function fetchCoinGeckoHistorical(assets: string[], at: number): Promise<Record<string, Quote> | null> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return null;
  const base = "https://pro-api.coingecko.com";
  const headers: Record<string, string> = { "x-cg-pro-api-key": key };

  const out: Record<string, Quote> = {};
  const from = at - 300;
  const to = at + 300;

  await Promise.all(assets.map(async (a) => {
    const cgId = CG_IDS[a];
    if (!cgId) return;
    try {
      const r = await fetch(
        `${base}/api/v3/coins/${cgId}/market_chart/range?vs_currency=usd&from=${from}&to=${to}`,
        { cache: "no-store", headers }
      );
      if (!r.ok) return;
      const data = await r.json() as { prices?: [number, number][] };
      const pts = data.prices ?? [];
      if (!pts.length) return;
      let best = pts[0];
      let bestD = Math.abs(best[0] / 1000 - at);
      for (const pt of pts) {
        const d = Math.abs(pt[0] / 1000 - at);
        if (d < bestD) { bestD = d; best = pt; }
      }
      out[a] = { price: best[1], publishTime: Math.floor(best[0] / 1000) };
    } catch { /* skip */ }
  }));
  return Object.keys(out).length ? out : null;
}

// ── Route handler ───────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  ensureLazer();

  const assets = (req.nextUrl.searchParams.get("assets") ?? "")
    .split(",")
    .map((a) => a.trim().toUpperCase())
    .filter((a) => /^[A-Z0-9]{1,10}$/.test(a))
    .slice(0, 20);
  const atRaw = req.nextUrl.searchParams.get("at");
  const at = atRaw ? Math.floor(Number(atRaw)) : null;
  if (!assets.length) return NextResponse.json({ error: "assets required" }, { status: 400 });
  if (at !== null && (!Number.isFinite(at) || at <= 0 || at > Date.now() / 1000 + 5)) {
    return NextResponse.json({ error: "invalid at" }, { status: 400 });
  }

  try {
    // Historical: precise capture → 5s snapshots → CoinGecko → current Lazer
    if (at !== null) {
      const now = Math.floor(Date.now() / 1000);

      // If this openTime is in the future or just now, schedule precise captures
      if (at >= now - 2) {
        for (const a of assets) schedulePreciseCapture(a, at);
      }

      const prices: Record<string, Quote> = {};
      const need: string[] = [];
      for (const a of assets) {
        const cached = historical.get(`${a}:${at}`);
        if (cached) { prices[a] = cached; continue; }
        const snap = findSnapshot(a, at);
        if (snap) { historical.set(`${a}:${at}`, snap); prices[a] = snap; continue; }
        need.push(a);
      }
      if (need.length) {
        const cg = await fetchCoinGeckoHistorical(need, at);
        if (cg) {
          for (const [a, q] of Object.entries(cg)) {
            historical.set(`${a}:${at}`, q);
            prices[a] = q;
          }
          need.splice(0, need.length, ...need.filter(a => !cg[a]));
        }
      }
      // For very recent timestamps (< 2 min ago), use current Lazer price
      if (need.length && now - at < 120) {
        for (const a of need) {
          const q = lazerCache.get(a);
          if (q && q.price > 0) {
            const approx = { price: q.price, publishTime: at };
            historical.set(`${a}:${at}`, approx);
            prices[a] = approx;
          }
        }
      }
      const src = Object.keys(prices).length ? "snapshot" : "none";
      return NextResponse.json({ prices, source: src }, { headers: { "Cache-Control": "public, max-age=300" } });
    }

    // Latest: 1) Pyth Lazer cache (real-time), 2) CoinGecko REST
    const now = Math.floor(Date.now() / 1000);
    const lazerPrices: Record<string, Quote> = {};
    let lazerHit = 0;
    for (const a of assets) {
      const q = lazerCache.get(a);
      if (q && now - q.publishTime < 10) { lazerPrices[a] = q; lazerHit++; }
    }
    if (lazerHit === assets.length) {
      return NextResponse.json({ prices: lazerPrices, source: "pyth-lazer" }, { headers: { "Cache-Control": "no-store" } });
    }

    // Partial Lazer + CoinGecko fill
    const rest = await fetchCoinGeckoRest(assets);
    if (rest && Object.keys(rest).length > 0) {
      const merged = { ...rest, ...lazerPrices };
      const src = lazerHit > 0 ? "pyth-lazer+coingecko" : "coingecko";
      return NextResponse.json({ prices: merged, source: src }, { headers: { "Cache-Control": "no-store" } });
    }

    if (lazerHit > 0) {
      return NextResponse.json({ prices: lazerPrices, source: "pyth-lazer" }, { headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ prices: {}, source: "none" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Price fetch failed: ${(e as Error).message}` }, { status: 502 });
  }
}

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

// ── Pyth Hermes feed IDs (hex, for historical queries) ──────────────────
const HERMES = "https://hermes.pyth.network";
const PYTH_FEEDS: Record<string, string> = {
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BNB: "2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f",
  XRP: "ec5d399846a9209f3fe5881d70aae9268c94339ff9817c4aa6058cb3737323ac",
  DOGE: "dcef50dd0a4cd2dcc17e45df1676dcb336a11a61c69df7a0299b0150c672d25c",
  HYPE: "880d94d573015a483b3c6a1a1f42781cfa1db3691a2eaec7b1b29ad3bb7b66d3",
  JUP: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996",
  SUI: "23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744",
  AVAX: "93da3352f9f1d105fdfe4971cfa80e9dd777bfc5d0f683ebb6e1294b92137bb7",
  NEAR: "c415de8d2efa7bbeb3bb9aaaa1364e7444e5c8b065d35aed4b0e54f1fae2b4f8",
  LINK: "8ac0c70fff57e9aefdf5edf44b51d62c2d433653cbb2cf5cc06bb115af04d221",
};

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
      channel: "fixed_rate@1000ms",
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

// ── Pyth Hermes REST (historical only, with backoff) ────────────────────
const historical = new Map<string, Quote>();
let pythBackoffUntil = 0;
let pythBackoffMs = 5000;

function hermesHeaders(): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json" };
  const key = process.env.PYTH_API_KEY;
  if (key) h["Authorization"] = `Bearer ${key}`;
  return h;
}

interface ParsedUpdate {
  parsed?: Array<{ id: string; price: { price: string; expo: number; publish_time: number } }>;
}

async function fetchPythHistorical(assets: string[], at: number): Promise<Record<string, Quote> | null> {
  if (Date.now() < pythBackoffUntil) return null;
  const mapped: Record<string, string> = {};
  for (const a of assets) { const id = PYTH_FEEDS[a]; if (id) mapped[a] = id; }
  if (!Object.keys(mapped).length) return null;
  const qs = Object.values(mapped).map((id) => `ids[]=${id}`).join("&");
  const r = await fetch(`${HERMES}/v2/updates/price/${at}?${qs}&parsed=true`, { cache: "no-store", headers: hermesHeaders() });
  if (!r.ok) {
    if (r.status === 429) { pythBackoffUntil = Date.now() + pythBackoffMs; pythBackoffMs = Math.min(pythBackoffMs * 2, 60000); }
    return null;
  }
  pythBackoffMs = 5000;
  const body = (await r.json()) as ParsedUpdate;
  const byId = new Map((body.parsed ?? []).map((p) => [p.id.replace(/^0x/, ""), p]));
  const out: Record<string, Quote> = {};
  for (const [asset, feedId] of Object.entries(mapped)) {
    const p = byId.get(feedId);
    if (!p) continue;
    out[asset] = { price: Number(p.price.price) * 10 ** p.price.expo, publishTime: p.price.publish_time };
  }
  return out;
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
    // Historical: Pyth Hermes for point-in-time oracle price
    if (at !== null) {
      const prices: Record<string, Quote> = {};
      const need = assets.filter((a) => {
        const hit = historical.get(`${a}:${at}`);
        if (hit) prices[a] = hit;
        return !hit;
      });
      if (need.length) {
        const pyth = await fetchPythHistorical(need, at);
        if (pyth) {
          for (const [a, q] of Object.entries(pyth)) {
            historical.set(`${a}:${at}`, q);
            prices[a] = q;
          }
        }
      }
      return NextResponse.json({ prices, source: "pyth" }, { headers: { "Cache-Control": "public, max-age=86400" } });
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

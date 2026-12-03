import { NextRequest, NextResponse } from "next/server";
/**
 * Price proxy for the Degen up/down rounds.
 *
 *   GET /api/pyth?assets=BTC,ETH            -> latest prices
 *   GET /api/pyth?assets=BTC,ETH&at=<unix>  -> prices at that time (price to beat)
 *
 * Latest: CoinGecko Pro WebSocket (real-time push) -> CoinGecko Pro REST -> free REST.
 * Historical: Pyth Hermes (point-in-time oracle queries).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
let WS: (new (url: string) => any) | null = null;
try { WS = require("ws"); } catch { /* edge runtime — WS unavailable */ }
const HERMES = "https://hermes.pyth.network";

type Quote = { price: number; publishTime: number };

// ── Pyth feed IDs (for historical "price to beat" queries) ──────────────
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

// ── CoinGecko ID mapping ────────────────────────────────────────────────
const CG_IDS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana", XRP: "ripple",
  BNB: "binancecoin", DOGE: "dogecoin", HYPE: "hyperliquid",
  JUP: "jupiter-exchange-solana", SUI: "sui", AVAX: "avalanche-2",
  NEAR: "near", LINK: "chainlink",
};
const CG_ID_TO_ASSET = Object.fromEntries(Object.entries(CG_IDS).map(([a, id]) => [id, a]));

// ── CoinGecko WebSocket (real-time push, ~10s updates) ──────────────────
const wsCache = new Map<string, Quote>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wsInstance: any = null;
let wsConnecting = false;

function ensureWs() {
  if (!WS) return;
  const key = process.env.COINGECKO_API_KEY;
  if (!key || wsInstance || wsConnecting) return;
  wsConnecting = true;

  const sock = new WS(`wss://stream.coingecko.com/v1?x_cg_pro_api_key=${key}`);

  sock.on("open", () => {
    wsConnecting = false;
    wsInstance = sock;
    sock.send(JSON.stringify({ command: "subscribe", identifier: JSON.stringify({ channel: "CGSimplePrice" }) }));
    setTimeout(() => {
      const coinIds = Object.values(CG_IDS);
      sock.send(JSON.stringify({
        command: "message",
        identifier: JSON.stringify({ channel: "CGSimplePrice" }),
        data: JSON.stringify({ coin_id: coinIds, vs_currencies: ["usd"], action: "set_tokens" }),
      }));
    }, 500);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sock.on("message", (raw: any) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.message && typeof msg.message === "object" && msg.message.p != null && msg.message.i) {
        const d = msg.message;
        const asset = CG_ID_TO_ASSET[d.i];
        if (asset) wsCache.set(asset, { price: d.p, publishTime: d.t ?? Math.floor(Date.now() / 1000) });
      }
    } catch { /* ignore non-JSON pings */ }
  });

  sock.on("close", () => { wsInstance = null; wsConnecting = false; setTimeout(ensureWs, 5000); });
  sock.on("error", () => { try { sock.close(); } catch {} });
}

// ── CoinGecko REST (Pro or free) ────────────────────────────────────────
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

// ── Pyth Hermes (for historical point-in-time) ─────────────────────────
const historical = new Map<string, Quote>();

function hermesHeaders(): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json" };
  const key = process.env.PYTH_API_KEY;
  if (key) h["Authorization"] = `Bearer ${key}`;
  return h;
}

interface ParsedUpdate {
  parsed?: Array<{ id: string; price: { price: string; expo: number; publish_time: number } }>;
}

function toQuotes(assetToFeed: Record<string, string>, body: ParsedUpdate): Record<string, Quote> {
  const byId = new Map((body.parsed ?? []).map((p) => [p.id.replace(/^0x/, ""), p]));
  const out: Record<string, Quote> = {};
  for (const [asset, feedId] of Object.entries(assetToFeed)) {
    const p = byId.get(feedId);
    if (!p) continue;
    out[asset] = { price: Number(p.price.price) * 10 ** p.price.expo, publishTime: p.price.publish_time };
  }
  return out;
}

let pythBackoffUntil = 0;
let pythBackoffMs = 5000;

async function fetchPyth(assets: string[], at: number | null): Promise<Record<string, Quote> | null> {
  if (Date.now() < pythBackoffUntil) return null;
  const mapped: Record<string, string> = {};
  for (const a of assets) { const id = PYTH_FEEDS[a]; if (id) mapped[a] = id; }
  if (!Object.keys(mapped).length) return null;
  const qs = Object.values(mapped).map((id) => `ids[]=${id}`).join("&");
  const path = at !== null
    ? `/v2/updates/price/${at}?${qs}&parsed=true`
    : `/v2/updates/price/latest?${qs}&parsed=true`;
  const r = await fetch(`${HERMES}${path}`, { cache: "no-store", headers: hermesHeaders() });
  if (!r.ok) {
    if (r.status === 429) {
      pythBackoffUntil = Date.now() + pythBackoffMs;
      pythBackoffMs = Math.min(pythBackoffMs * 2, 60000);
    }
    return null;
  }
  pythBackoffMs = 5000;
  return toQuotes(mapped, (await r.json()) as ParsedUpdate);
}

// ── Route handler ───────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  ensureWs();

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
        const pyth = await fetchPyth(need, at);
        if (pyth) {
          for (const [a, q] of Object.entries(pyth)) {
            historical.set(`${a}:${at}`, q);
            prices[a] = q;
          }
        }
      }
      return NextResponse.json({ prices, source: "pyth" }, { headers: { "Cache-Control": "public, max-age=86400" } });
    }

    // Latest: 1) Pyth Hermes (matches Jupiter), 2) WS cache, 3) CoinGecko REST
    const pyth = await fetchPyth(assets, null);
    if (pyth && Object.keys(pyth).length > 0) {
      return NextResponse.json({ prices: pyth, source: "pyth" }, { headers: { "Cache-Control": "no-store" } });
    }

    const now = Math.floor(Date.now() / 1000);
    const wsPrices: Record<string, Quote> = {};
    let wsHit = 0;
    for (const a of assets) {
      const q = wsCache.get(a);
      if (q && now - q.publishTime < 30) { wsPrices[a] = q; wsHit++; }
    }
    if (wsHit === assets.length) {
      return NextResponse.json({ prices: wsPrices, source: "coingecko-ws" }, { headers: { "Cache-Control": "no-store" } });
    }

    const rest = await fetchCoinGeckoRest(assets);
    if (rest && Object.keys(rest).length > 0) {
      const merged = { ...rest, ...wsPrices };
      const src = wsHit > 0 ? "coingecko-ws+rest" : "coingecko";
      return NextResponse.json({ prices: merged, source: src }, { headers: { "Cache-Control": "no-store" } });
    }

    if (wsHit > 0) {
      return NextResponse.json({ prices: wsPrices, source: "coingecko-ws" }, { headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ prices: {}, source: "none" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Price fetch failed: ${(e as Error).message}` }, { status: 502 });
  }
}

import { NextRequest, NextResponse } from "next/server";

/**
 * Price proxy for the Degen up/down rounds.
 *
 *   GET /api/pyth?assets=BTC,ETH            -> latest prices
 *   GET /api/pyth?assets=BTC,ETH&at=<unix>  -> prices at that time (price to beat)
 *
 * Priority: Pyth Hermes (same oracle Jupiter displays) -> CoinGecko (fallback).
 * Chainlink Data Streams wired separately for settlement comparison.
 */
const HERMES = "https://hermes.pyth.network";

type Quote = { price: number; publishTime: number };

// Well-known Pyth Crypto.X/USD feed IDs — avoids a lookup call per asset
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

// CoinGecko fallback mapping
const CG_IDS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana", XRP: "ripple",
  BNB: "binancecoin", DOGE: "dogecoin", HYPE: "hyperliquid",
  JUP: "jupiter-exchange-solana", SUI: "sui", AVAX: "avalanche-2",
  NEAR: "near", LINK: "chainlink",
};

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

async function fetchPyth(assets: string[], at: number | null): Promise<Record<string, Quote> | null> {
  const mapped: Record<string, string> = {};
  for (const a of assets) {
    const id = PYTH_FEEDS[a];
    if (id) mapped[a] = id;
  }
  if (!Object.keys(mapped).length) return null;
  const qs = Object.values(mapped).map((id) => `ids[]=${id}`).join("&");

  const path = at !== null
    ? `/v2/updates/price/${at}?${qs}&parsed=true`
    : `/v2/updates/price/latest?${qs}&parsed=true`;

  const r = await fetch(`${HERMES}${path}`, { cache: "no-store", headers: hermesHeaders() });
  if (!r.ok) return null;
  const body = (await r.json()) as ParsedUpdate;
  return toQuotes(mapped, body);
}

let cgLastCall = 0;
async function fetchCoinGecko(assets: string[]): Promise<Record<string, Quote> | null> {
  const now = Date.now();
  if (now - cgLastCall < 2000) return null;
  cgLastCall = now;

  const ids = assets.map((a) => CG_IDS[a]).filter(Boolean);
  if (!ids.length) return null;

  const r = await fetch(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_last_updated_at=true`,
    { cache: "no-store" }
  );
  if (!r.ok) return null;
  const data = await r.json();

  const idToAsset = Object.fromEntries(assets.map((a) => [CG_IDS[a], a]).filter(([id]) => id));
  const out: Record<string, Quote> = {};
  for (const [cgId, info] of Object.entries(data as Record<string, { usd: number; last_updated_at: number }>)) {
    const asset = idToAsset[cgId];
    if (asset && info.usd) out[asset] = { price: info.usd, publishTime: info.last_updated_at ?? Math.floor(now / 1000) };
  }
  return out;
}

export async function GET(req: NextRequest) {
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
    // Historical: only Pyth supports point-in-time queries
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

    // Latest: try Pyth first, fall back to CoinGecko
    const pyth = await fetchPyth(assets, null);
    if (pyth && Object.keys(pyth).length > 0) {
      return NextResponse.json({ prices: pyth, source: "pyth" }, { headers: { "Cache-Control": "no-store" } });
    }

    const cg = await fetchCoinGecko(assets);
    if (cg && Object.keys(cg).length > 0) {
      return NextResponse.json({ prices: cg, source: "coingecko" }, { headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ prices: {}, source: "none" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Price fetch failed: ${(e as Error).message}` }, { status: 502 });
  }
}

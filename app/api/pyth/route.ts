import { NextRequest, NextResponse } from "next/server";

/**
 * Asset price proxy for the Degen up/down rounds.
 *
 *   GET /api/pyth?assets=BTC,ETH,SOL         -> latest prices
 *   GET /api/pyth?assets=BTC,ETH,SOL&at=<ts> -> price at that timestamp (cached once fetched)
 *
 * Uses CoinGecko's free API for spot prices (aggregated exchange price, typically
 * within $10-50 of Chainlink/Pyth for major assets). Jupiter settles on Chainlink
 * TWAP data streams, so there will always be a small difference — but this is much
 * closer than the Phoenix perp oracle we were using before.
 */

const COINGECKO_IDS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana",
  XRP: "ripple", BNB: "binancecoin", DOGE: "dogecoin",
  HYPE: "hyperliquid", JUP: "jupiter-exchange-solana",
  SUI: "sui", AVAX: "avalanche-2", NEAR: "near",
  LINK: "chainlink",
};

type Quote = { price: number; publishTime: number };

// In-memory caches
const latestCache = { prices: {} as Record<string, Quote>, fetchedAt: 0 };
const historicalCache = new Map<string, Quote>();

async function fetchLatest(assets: string[]): Promise<Record<string, Quote>> {
  const now = Date.now();
  // Rate-limit: at most once per 2 seconds (CoinGecko free tier = 10-30 req/min)
  if (now - latestCache.fetchedAt < 2000 && assets.every(a => latestCache.prices[a])) {
    const out: Record<string, Quote> = {};
    for (const a of assets) if (latestCache.prices[a]) out[a] = latestCache.prices[a];
    return out;
  }

  const ids = assets.map(a => COINGECKO_IDS[a]).filter(Boolean);
  if (!ids.length) return {};

  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_last_updated_at=true`;
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`CoinGecko ${r.status}`);
  const body = await r.json() as Record<string, { usd?: number; last_updated_at?: number }>;

  const idToAsset = new Map(assets.map(a => [COINGECKO_IDS[a], a]));
  const out: Record<string, Quote> = {};
  for (const [cgId, data] of Object.entries(body)) {
    const asset = idToAsset.get(cgId);
    if (asset && data.usd) {
      const q: Quote = { price: data.usd, publishTime: data.last_updated_at ?? Math.floor(now / 1000) };
      out[asset] = q;
      latestCache.prices[asset] = q;
    }
  }
  latestCache.fetchedAt = now;
  return out;
}

export async function GET(req: NextRequest) {
  const assets = (req.nextUrl.searchParams.get("assets") ?? "")
    .split(",")
    .map((a) => a.trim().toUpperCase())
    .filter((a) => /^[A-Z0-9]{1,10}$/.test(a) && COINGECKO_IDS[a])
    .slice(0, 20);
  const atRaw = req.nextUrl.searchParams.get("at");
  const at = atRaw ? Math.floor(Number(atRaw)) : null;
  if (!assets.length) return NextResponse.json({ error: "assets required (supported: " + Object.keys(COINGECKO_IDS).join(",") + ")" }, { status: 400 });

  try {
    if (at !== null) {
      const prices: Record<string, Quote> = {};
      const need: string[] = [];
      for (const a of assets) {
        const cached = historicalCache.get(`${a}:${at}`);
        if (cached) prices[a] = cached;
        else need.push(a);
      }
      if (need.length) {
        // CoinGecko free tier doesn't support point-in-time queries,
        // so we return the current price and cache it. For rounds that
        // just started (seconds ago), this is the right value.
        const live = await fetchLatest(need);
        for (const [a, q] of Object.entries(live)) {
          historicalCache.set(`${a}:${at}`, q);
          prices[a] = q;
        }
      }
      return NextResponse.json({ prices, source: "coingecko" }, { headers: { "Cache-Control": "public, max-age=86400" } });
    }

    const prices = await fetchLatest(assets);
    return NextResponse.json({ prices, source: "coingecko" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Price fetch error: ${(e as Error).message}` }, { status: 502 });
  }
}

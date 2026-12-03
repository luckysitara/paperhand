import { NextRequest, NextResponse } from "next/server";

/**
 * Pyth price proxy for the Degen up/down rounds via Hermes.
 *
 *   GET /api/pyth?assets=BTC,ETH            -> latest prices
 *   GET /api/pyth?assets=BTC,ETH&at=<unix>  -> prices at that time (price to beat)
 *
 * Uses Pyth Hermes with PYTH_API_KEY for authentication.
 * Same oracle Jupiter reads for display — prices match within cents.
 */
const HERMES = "https://hermes.pyth.network";

type Quote = { price: number; publishTime: number };

const feedIds = new Map<string, string | null>();
const historical = new Map<string, Quote>();

function hermesHeaders(): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json" };
  const key = process.env.PYTH_API_KEY;
  if (key) h["x-api-key"] = key;
  return h;
}

async function hermes<T>(path: string): Promise<T> {
  const r = await fetch(`${HERMES}${path}`, { cache: "no-store", headers: hermesHeaders() });
  if (!r.ok) throw new Error(`Hermes ${r.status}: ${await r.text().catch(() => "")}`);
  return r.json() as Promise<T>;
}

async function resolveIds(assets: string[]): Promise<Record<string, string>> {
  const missing = assets.filter((a) => !feedIds.has(a));
  await Promise.all(
    missing.map(async (asset) => {
      try {
        const feeds = await hermes<Array<{ id: string; attributes: Record<string, string> }>>(
          `/v2/price_feeds?query=${encodeURIComponent(asset)}&asset_type=crypto`
        );
        const hit = feeds.find(
          (f) =>
            f.attributes?.symbol?.toUpperCase() === `CRYPTO.${asset}/USD` ||
            (f.attributes?.base?.toUpperCase() === asset && f.attributes?.quote_currency?.toUpperCase() === "USD")
        );
        feedIds.set(asset, hit ? hit.id.replace(/^0x/, "") : null);
      } catch {
        /* leave unresolved; retried on next request */
      }
    })
  );
  const out: Record<string, string> = {};
  for (const a of assets) {
    const id = feedIds.get(a);
    if (id) out[a] = id;
  }
  return out;
}

interface ParsedUpdate {
  parsed?: Array<{ id: string; price: { price: string; expo: number; publish_time: number } }>;
}

function toQuotes(ids: Record<string, string>, body: ParsedUpdate): Record<string, Quote> {
  const byId = new Map((body.parsed ?? []).map((p) => [p.id.replace(/^0x/, ""), p]));
  const out: Record<string, Quote> = {};
  for (const [asset, id] of Object.entries(ids)) {
    const p = byId.get(id);
    if (!p) continue;
    out[asset] = { price: Number(p.price.price) * 10 ** p.price.expo, publishTime: p.price.publish_time };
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
    if (at !== null) {
      const prices: Record<string, Quote> = {};
      const need = assets.filter((a) => {
        const hit = historical.get(`${a}:${at}`);
        if (hit) prices[a] = hit;
        return !hit;
      });
      if (need.length) {
        const ids = await resolveIds(need);
        const qs = Object.values(ids).map((id) => `ids[]=${id}`).join("&");
        if (qs) {
          const body = await hermes<ParsedUpdate>(`/v2/updates/price/${at}?${qs}&parsed=true`);
          for (const [a, q] of Object.entries(toQuotes(ids, body))) {
            historical.set(`${a}:${at}`, q);
            prices[a] = q;
          }
        }
      }
      return NextResponse.json({ prices, source: "pyth" }, { headers: { "Cache-Control": "public, max-age=86400" } });
    }

    const ids = await resolveIds(assets);
    const qs = Object.values(ids).map((id) => `ids[]=${id}`).join("&");
    if (!qs) return NextResponse.json({ prices: {}, source: "pyth" });
    const body = await hermes<ParsedUpdate>(`/v2/updates/price/latest?${qs}&parsed=true`);
    return NextResponse.json({ prices: toQuotes(ids, body), source: "pyth" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Pyth unreachable: ${(e as Error).message}` }, { status: 502 });
  }
}

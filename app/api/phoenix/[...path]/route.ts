import { NextRequest, NextResponse } from "next/server";
import { MOCK_PHOENIX_MARKETS, mockPhoenixStats } from "@/lib/mock";

/**
 * Server-side proxy for the Phoenix perps REST API (same routes the Rise SDK calls).
 * Avoids browser CORS issues and restricts what the client can reach.
 */
const BASE = process.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade";

const ALLOWED: Array<{ method: string; pattern: RegExp }> = [
  { method: "GET", pattern: /^v1\/view\/exchange\/markets$/ },
  { method: "GET", pattern: /^v1\/markets\/stats\/latest$/ },
  { method: "GET", pattern: /^v1\/market\/[^/]+\/stats\/latest$/ },
  { method: "GET", pattern: /^v1\/trader\/state\/[^/]+$/ },
  { method: "GET", pattern: /^v1\/view\/trader-capabilities$/ },
  { method: "POST", pattern: /^v1\/ix\/place-isolated-market-order$/ },
  { method: "POST", pattern: /^v1\/ix\/place-isolated-market-order-enhanced$/ },
];

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const sub = path.map(encodeURIComponent).join("/");
  if (!ALLOWED.some((a) => a.method === req.method && a.pattern.test(sub))) {
    return NextResponse.json({ error: `Route not allowed: ${req.method} ${sub}` }, { status: 403 });
  }
  if (process.env.MOCK_APIS === "1") {
    if (sub === "v1/view/exchange/markets") return NextResponse.json(MOCK_PHOENIX_MARKETS);
    if (sub === "v1/markets/stats/latest") return NextResponse.json(mockPhoenixStats());
    if (sub.startsWith("v1/trader/state/")) return NextResponse.json({ snapshot: { subaccounts: [] } });
    return NextResponse.json({ error: "mock: live trading is disabled in MOCK_APIS mode" }, { status: 400 });
  }
  const url = `${BASE}/${sub}${req.nextUrl.search}`;
  const body = req.method === "GET" ? undefined : await req.text();
  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers: { "Content-Type": "application/json" },
      body,
      cache: "no-store",
    });
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (e) {
    return NextResponse.json({ error: `Phoenix unreachable: ${(e as Error).message}` }, { status: 502 });
  }
}

export const GET = handle;
export const POST = handle;

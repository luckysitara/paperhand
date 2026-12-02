import { NextRequest, NextResponse } from "next/server";
import { mockJupiter } from "@/lib/mock";

/**
 * Server-side proxy for the Jupiter Prediction API.
 * Keeps JUPITER_API_KEY out of the browser and only forwards an allowlist of routes.
 */
const BASE = "https://api.jup.ag/prediction/v1";

const ALLOWED: Array<{ method: string; pattern: RegExp }> = [
  { method: "GET", pattern: /^degen\/rounds$/ },
  { method: "GET", pattern: /^events(\/search)?$/ },
  { method: "GET", pattern: /^events\/[^/]+$/ },
  { method: "GET", pattern: /^events\/[^/]+\/markets$/ },
  { method: "GET", pattern: /^markets\/[^/]+$/ },
  { method: "GET", pattern: /^markets\/[^/]+\/price-history$/ },
  { method: "GET", pattern: /^orderbook\/[^/]+$/ },
  { method: "GET", pattern: /^trading-status$/ },
  { method: "GET", pattern: /^orders\/status\/[^/]+$/ },
  { method: "GET", pattern: /^positions$/ },
  { method: "GET", pattern: /^history$/ },
  { method: "GET", pattern: /^trades$/ },
  { method: "POST", pattern: /^orders$/ },
  { method: "POST", pattern: /^execute$/ },
  { method: "DELETE", pattern: /^positions\/[^/]+$/ },
  { method: "POST", pattern: /^positions\/[^/]+\/claim$/ },
];

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const sub = path.map(encodeURIComponent).join("/");
  if (!ALLOWED.some((a) => a.method === req.method && a.pattern.test(sub))) {
    return NextResponse.json({ error: `Route not allowed: ${req.method} ${sub}` }, { status: 403 });
  }

  if (process.env.MOCK_APIS === "1") {
    const data = mockJupiter(req.method, sub, req.nextUrl.searchParams);
    const isErr = !!data && typeof data === "object" && "error" in data;
    return NextResponse.json(data, { status: data === null ? 404 : isErr ? 400 : 200 });
  }

  const key = process.env.JUPITER_API_KEY;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["x-api-key"] = key;

  const url = `${BASE}/${sub}${req.nextUrl.search}`;
  const body = req.method === "GET" ? undefined : await req.text();

  try {
    const upstream = await fetch(url, { method: req.method, headers, body, cache: "no-store" });
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (e) {
    return NextResponse.json({ error: `Jupiter unreachable: ${(e as Error).message}` }, { status: 502 });
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;

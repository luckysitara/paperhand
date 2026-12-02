import { NextRequest, NextResponse } from "next/server";

const ACTIONS_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": "2.4",
  "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

function cors(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: ACTIONS_CORS });
}

const JUP_BASE = "https://api.jup.ag/prediction/v1";

async function fetchLiveRounds(): Promise<
  Array<{ eventId: string; asset: string; window: number; upCents: number; downCents: number }>
> {
  const key = process.env.JUPITER_API_KEY;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["x-api-key"] = key;

  const fetches = [
    fetch(`${JUP_BASE}/events?provider=bisonfi&category=all&includeMarkets=true&filter=live&start=0&end=10`, { headers, cache: "no-store" }),
    fetch(`${JUP_BASE}/events?category=crypto&tags=5m&includeMarkets=true&filter=live&start=0&end=10`, { headers, cache: "no-store" }),
    fetch(`${JUP_BASE}/events?category=crypto&tags=15m&includeMarkets=true&filter=live&start=0&end=10`, { headers, cache: "no-store" }),
  ];
  const responses = await Promise.all(fetches);
  const datasets = await Promise.all(responses.map((r) => r.ok ? r.json() : { data: [] }));

  const seen = new Set<string>();
  const rounds: Array<{ eventId: string; asset: string; window: number; upCents: number; downCents: number }> = [];

  const assetMap: Record<string, string> = {
    Bitcoin: "BTC", Ethereum: "ETH", Solana: "SOL", Dogecoin: "DOGE",
    XRP: "XRP", BNB: "BNB", Hyperliquid: "HYPE", SPCX: "SPCX",
  };

  for (const dataset of datasets) {
    for (const ev of dataset.data ?? []) {
      if (seen.has(ev.eventId)) continue;
      seen.add(ev.eventId);

      const title: string = ev.metadata?.title ?? "";
      if (!title.includes("Up/Down") && !title.includes("Up or Down")) continue;

      const markets = ev.markets ?? [];
      const up = markets.find((m: Record<string, unknown>) => m.outcomeSide === "up" || m.title === "Up");
      const down = markets.find((m: Record<string, unknown>) => m.outcomeSide === "down" || m.title === "Down");
      if (!up || !down) continue;

      let asset = "BTC";
      for (const [kw, sym] of Object.entries(assetMap)) {
        if (title.includes(kw)) { asset = sym; break; }
      }
      const tags: string[] = ev.tags ?? [];
      const window = tags.includes("5m") ? 5 : 15;
      const upCents = Math.round((up.pricing?.buyYesPriceUsd ?? 0) / 10000) || 50;
      const downCents = Math.round((down.pricing?.buyYesPriceUsd ?? 0) / 10000) || 50;

      rounds.push({ eventId: ev.eventId, asset, window, upCents, downCents });
    }
  }

  return rounds.sort((a, b) => a.asset.localeCompare(b.asset) || a.window - b.window);
}

// GET: show all live rounds as linked actions
export async function GET(_req: NextRequest) {
  const rounds = await fetchLiveRounds();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://conviction.app";

  if (rounds.length === 0) {
    return cors({
      type: "action",
      icon: "https://jup.ag/svg/jupiter-logo.svg",
      title: "Conviction — Predict & Trade",
      description: "No live degen rounds right now. Check back soon.",
      label: "No rounds",
      disabled: true,
    });
  }

  const actions = rounds.slice(0, 8).map((r) => ({
    type: "action" as const,
    label: `${r.asset} ${r.window}m ↑${r.upCents}¢ ↓${r.downCents}¢`,
    href: `${appUrl}/api/actions/degen/${r.eventId}`,
  }));

  return cors({
    type: "action",
    icon: "https://jup.ag/svg/jupiter-logo.svg",
    title: "Conviction — Up or Down?",
    description: `${rounds.length} live prediction rounds. Pick an asset and predict whether the price goes up or down.`,
    label: "Pick a round",
    links: { actions },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ACTIONS_CORS });
}

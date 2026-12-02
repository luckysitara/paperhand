"use client";
import type { Category, JupEvent, JupMarket, JupPosition, PhoenixMarket, PhoenixStats, ApiInstruction, PhoenixPosition } from "./types";
import { microToUsd } from "./format";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const text = await r.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }
  if (!r.ok) {
    const msg =
      (json as { error?: string; message?: string } | null)?.error ??
      (json as { message?: string } | null)?.message ??
      text ??
      r.statusText;
    throw new Error(`${r.status}: ${msg}`);
  }
  return json as T;
}

// ---------- Jupiter Prediction ----------
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const MIN_PREDICTION_USD = 5;

export function listEvents(category: Category, filter: "trending" | "live" | "new" | "upcoming" = "trending") {
  const q = new URLSearchParams({ includeMarkets: "true", filter, start: "0", end: "30" });
  if (category !== "all") q.set("category", category);
  return req<{ data: JupEvent[] }>(`/api/jup/events?${q}`).then((r) => r.data);
}

export function searchEvents(query: string) {
  const q = new URLSearchParams({ query, limit: "20" });
  return req<{ data: JupEvent[] }>(`/api/jup/events/search?${q}`).then((r) => r.data);
}

export function getEvent(eventId: string) {
  return req<JupEvent>(`/api/jup/events/${encodeURIComponent(eventId)}?includeMarkets=true`);
}

export function getMarket(marketId: string) {
  return req<JupMarket>(`/api/jup/markets/${encodeURIComponent(marketId)}`);
}

export interface PricePoint { t: number; p: number }

export function marketPriceHistory(marketId: string, range = "1d") {
  return req<{ history: PricePoint[] }>(
    `/api/jup/markets/${encodeURIComponent(marketId)}/price-history?range=${range}`
  ).then((r) => r.history);
}

// ---------- Forecast (Degen) rounds ----------
export interface DegenRound {
  roundId: string;
  asset: string;
  assetName: string;
  window: number;
  upPrice: number;
  downPrice: number;
  openTime: number;
  closeTime: number;
  status: "live" | "upcoming" | "settled";
  result?: "up" | "down";
  marketIdUp: string;
  marketIdDown: string;
  volume: number;
  tradable: boolean;
}

const ASSET_MAP: Record<string, [string, string]> = {
  Bitcoin: ["BTC", "Bitcoin"], Ethereum: ["ETH", "Ethereum"], Solana: ["SOL", "Solana"],
  Dogecoin: ["DOGE", "Dogecoin"], XRP: ["XRP", "XRP"], BNB: ["BNB", "BNB"],
  Hyperliquid: ["HYPE", "Hyperliquid"], HYPE: ["HYPE", "Hyperliquid"], SPCX: ["SPCX", "SpaceX"],
};

function titleToAsset(title: string): [string, string] {
  for (const [keyword, pair] of Object.entries(ASSET_MAP)) {
    if (title.includes(keyword)) return pair;
  }
  const m = title.match(/^(\w+)\s+Up/);
  return m ? [m[1], m[1]] : ["BTC", "Bitcoin"];
}

function parseDegenEvents(events: JupEvent[]): DegenRound[] {
  return events.map((ev) => {
    const markets = ev.markets ?? [];
    if (markets.length < 2) return null;

    // Bisonfi uses outcomeSide; Polymarket uses market title "Up"/"Down"
    let upMarket = markets.find((m) => m.outcomeSide === "up");
    let downMarket = markets.find((m) => m.outcomeSide === "down");
    if (!upMarket) upMarket = markets.find((m) => m.title === "Up");
    if (!downMarket) downMarket = markets.find((m) => m.title === "Down");
    if (!upMarket || !downMarket) return null;

    const openTime = upMarket.openTime ?? 0;
    const closeTime = upMarket.closeTime ?? 0;
    const now = Date.now() / 1000;

    const tags = ev.tags ?? [];
    const windowMin = tags.includes("5m") ? 5 : tags.includes("15m") ? 15 : Math.round((closeTime - openTime) / 60);

    let status: "live" | "upcoming" | "settled" = "upcoming";
    if (upMarket.result) status = "settled";
    else if (upMarket.tradable || upMarket.status === "open" || (now >= openTime && now < closeTime)) status = "live";

    const title = ev.metadata?.title ?? "";
    const [asset, assetName] = titleToAsset(title);

    const upYes = microToUsd(upMarket.pricing?.buyYesPriceUsd) ?? 0.5;
    const downYes = microToUsd(downMarket.pricing?.buyYesPriceUsd) ?? 0.5;

    const round: DegenRound = {
      roundId: ev.eventId,
      asset,
      assetName,
      window: windowMin,
      upPrice: upYes || 0.5,
      downPrice: downYes || 0.5,
      openTime,
      closeTime,
      status,
      result: upMarket.result === "yes" ? "up" : downMarket.result === "yes" ? "down" : undefined,
      marketIdUp: upMarket.marketId,
      marketIdDown: downMarket.marketId,
      volume: (upMarket.pricing?.volume ?? 0) + (downMarket.pricing?.volume ?? 0),
      tradable: !!(upMarket.tradable ?? (upMarket.status === "open" && now >= openTime && now < closeTime)),
    };
    return round;
  }).filter((r): r is DegenRound => r !== null);
}

export async function listDegenRounds(): Promise<DegenRound[]> {
  // Fetch both bisonfi native rounds and Polymarket Up/Down short-window events
  const [bisonfi, poly5m, poly15m] = await Promise.all([
    req<{ data: JupEvent[] }>(`/api/jup/events?${new URLSearchParams({
      provider: "bisonfi", category: "all", includeMarkets: "true", filter: "live", start: "0", end: "20",
    })}`).catch(() => ({ data: [] as JupEvent[] })),
    req<{ data: JupEvent[] }>(`/api/jup/events?${new URLSearchParams({
      category: "crypto", tags: "5m", includeMarkets: "true", filter: "live", start: "0", end: "30",
    })}`).catch(() => ({ data: [] as JupEvent[] })),
    req<{ data: JupEvent[] }>(`/api/jup/events?${new URLSearchParams({
      category: "crypto", tags: "15m", includeMarkets: "true", filter: "live", start: "0", end: "30",
    })}`).catch(() => ({ data: [] as JupEvent[] })),
  ]);
  // Deduplicate by eventId
  const seen = new Set<string>();
  const all: JupEvent[] = [];
  for (const ev of [...bisonfi.data, ...poly5m.data, ...poly15m.data]) {
    if (!seen.has(ev.eventId)) { seen.add(ev.eventId); all.push(ev); }
  }
  // Keep only Up/Down style events (bisonfi rounds + Polymarket short-window)
  const upDown = all.filter((ev) => {
    const title = ev.metadata?.title ?? "";
    return title.includes("Up/Down") || title.includes("Up or Down");
  });
  return parseDegenEvents(upDown);
}

export interface JupTrade {
  id: string;
  ownerPubkey: string;
  marketId: string;
  message: string;
  timestamp: number;
  action: string;
  side: string;
  eventTitle: string;
  marketTitle: string;
  amountUsd: string;
  priceUsd: string;
  eventImageUrl?: string;
  eventId: string;
}

export async function listRecentTrades(limit = 20): Promise<JupTrade[]> {
  const res = await req<{ data: JupTrade[] }>(`/api/jup/trades?limit=${limit}`).catch(() => ({ data: [] }));
  return res.data ?? [];
}

export interface CreateOrderResponse {
  transaction: string;
  externalOrderId: string;
  execution?: { endpoint: string; context: Record<string, unknown> } | null;
  order: { orderPubkey?: string; positionPubkey?: string; contractsDecimal?: string } & Record<string, unknown>;
}

export function createBuyOrder(p: { owner: string; marketId: string; isYes: boolean; usd: number }) {
  return req<CreateOrderResponse>(`/api/jup/orders`, {
    method: "POST",
    body: JSON.stringify({
      ownerPubkey: p.owner,
      marketId: p.marketId,
      isYes: p.isYes,
      isBuy: true,
      depositAmount: String(Math.round(p.usd * 1_000_000)),
      depositMint: USDC_MINT,
    }),
  });
}

export function buildClosePosition(positionPubkey: string, owner: string) {
  return req<CreateOrderResponse>(`/api/jup/positions/${positionPubkey}`, {
    method: "DELETE",
    body: JSON.stringify({ ownerPubkey: owner }),
  });
}

export function buildClaim(positionPubkey: string, owner: string) {
  return req<{ transaction: string }>(`/api/jup/positions/${positionPubkey}/claim`, {
    method: "POST",
    body: JSON.stringify({ ownerPubkey: owner }),
  });
}

export function executeSigned(signedTransaction: string, context?: Record<string, unknown> | null) {
  return req<{ status: "Success" | "Failed"; signature?: string; error?: string | null }>(`/api/jup/execute`, {
    method: "POST",
    body: JSON.stringify(context ? { signedTransaction, context } : { signedTransaction }),
  });
}

export function orderStatus(orderPubkey: string) {
  return req<{ status: string; latestSignature?: string }>(`/api/jup/orders/status/${orderPubkey}`);
}

export function livePositions(owner: string) {
  const q = new URLSearchParams({ ownerPubkey: owner, start: "0", end: "50" });
  return req<{ data: JupPosition[] }>(`/api/jup/positions?${q}`).then((r) => r.data);
}

// ---------- Phoenix perps ----------
export function phoenixMarkets() {
  return req<PhoenixMarket[]>(`/api/phoenix/v1/view/exchange/markets`);
}

export function phoenixStats() {
  return req<{ markets: PhoenixStats[] }>(`/api/phoenix/v1/markets/stats/latest`).then((r) => r.markets);
}

export function buildPerpMarketOrder(p: {
  authority: string;
  symbol: string;
  side: "buy" | "sell";
  quantity: number; // base units, e.g. 0.1 SOL
  collateralUsd?: number; // USDC moved into the isolated subaccount
  leverage?: number;
  reduceOnly?: boolean;
}) {
  return req<ApiInstruction[]>(`/api/phoenix/v1/ix/place-isolated-market-order`, {
    method: "POST",
    body: JSON.stringify({
      authority: p.authority,
      symbol: p.symbol,
      side: p.side,
      quantity: p.quantity,
      // Quote lots; Phoenix USDC quote lots are 1e-6 USDC (verify on day one with a $1 test).
      ...(p.collateralUsd ? { transferAmount: Math.round(p.collateralUsd * 1_000_000) } : {}),
      ...(p.leverage ? { targetLeverage: p.leverage } : {}),
      ...(p.reduceOnly ? { isReduceOnly: true } : {}),
    }),
  });
}

export async function phoenixPositions(authority: string): Promise<PhoenixPosition[]> {
  const r = await req<{ snapshot?: { subaccounts?: Array<{ positions?: PhoenixPosition[] }> } }>(
    `/api/phoenix/v1/trader/state/${authority}`
  );
  return (r.snapshot?.subaccounts ?? []).flatMap((s) => s.positions ?? []);
}

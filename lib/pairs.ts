import type { JupEvent, PhoenixMarket } from "./types";

/**
 * Links a prediction event to a Phoenix perp market so the user can express the
 * same view two ways. Matching is keyword-based against the live Phoenix market list,
 * so new Phoenix listings pair automatically if their ticker or name appears in a title.
 */
const ALIASES: Record<string, string[]> = {
  BTC: ["bitcoin", "btc"],
  ETH: ["ethereum", "eth", "ether"],
  SOL: ["solana", "sol"],
  XRP: ["xrp", "ripple"],
  DOGE: ["dogecoin", "doge"],
  BNB: ["bnb", "binance coin"],
  HYPE: ["hyperliquid", "hype"],
  SUI: ["sui"],
  JUP: ["jupiter", "jup"],
  NVDA: ["nvidia", "nvda"],
  TSLA: ["tesla", "tsla"],
  AAPL: ["apple", "aapl"],
  MSFT: ["microsoft", "msft"],
  META: ["meta platforms", "meta", "facebook"],
  GOOGL: ["google", "alphabet", "googl"],
  AMZN: ["amazon", "amzn"],
  MSTR: ["microstrategy", "strategy inc", "mstr"],
  COIN: ["coinbase", "coin"],
  HOOD: ["robinhood", "hood"],
  PLTR: ["palantir", "pltr"],
  AMD: ["amd"],
  INTC: ["intel", "intc"],
  XAU: ["gold", "xau"],
  GOLD: ["gold"],
  XAG: ["silver", "xag"],
  SILVER: ["silver"],
  WTI: ["oil", "crude", "wti"],
  OIL: ["oil", "crude"],
};

export function baseOf(symbol: string) {
  return symbol.replace(/-PERP$/i, "").replace(/-USD$/i, "").toUpperCase();
}

function wordHit(text: string, word: string) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
}

export function findPerpForEvent(ev: JupEvent, markets: PhoenixMarket[]): PhoenixMarket | null {
  const text = [ev.metadata?.title, ev.metadata?.subtitle, ...(ev.tags ?? []), ...(ev.markets ?? []).map((m) => m.title)]
    .filter(Boolean)
    .join(" ");
  if (!text) return null;
  const tradable = markets.filter((m) => !/closed|delisted|inactive/i.test(m.marketStatus));
  for (const m of tradable) {
    const base = baseOf(m.symbol);
    const names = new Set([...(ALIASES[base] ?? []), base.toLowerCase()]);
    const display = (m.displayName ?? (m.metadata?.displayName as string | undefined))?.toLowerCase();
    if (display && display.length > 3) names.add(display.replace(/\s*perp(etual)?s?$/i, "").trim());
    // Short tickers like "SOL" or "META" only count as whole words.
    for (const n of names) if (n && wordHit(text, n)) return m;
  }
  return null;
}

export function maxLeverage(m: PhoenixMarket): number {
  const vals = (m.leverageTiers ?? [])
    .map((t) => Number(t.maxLeverage ?? t.max_leverage ?? 0))
    .filter((v) => Number.isFinite(v) && v > 0);
  return vals.length ? Math.max(...vals) : 10;
}

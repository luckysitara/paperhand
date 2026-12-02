/**
 * Offline fixtures used only when MOCK_APIS=1 (UI development without API keys/network).
 * Shapes follow Jupiter's Prediction OpenAPI spec and Phoenix's REST responses.
 */
const now = Math.floor(Date.now() / 1000);
const mk = (id: string, title: string, yes: number, eventId: string) => ({
  marketId: id,
  eventId,
  provider: "polymarket",
  title,
  status: "open",
  result: null,
  openTime: now - 86400,
  closeTime: now + 86400 * 5,
  resolveAt: null,
  rulesPrimary: "Resolves YES if the stated condition is met per the listed source at close.",
  pricing: {
    buyYesPriceUsd: Math.round(yes * 1e6),
    buyNoPriceUsd: Math.round((1 - yes + 0.01) * 1e6),
    sellYesPriceUsd: Math.round((yes - 0.01) * 1e6),
    sellNoPriceUsd: Math.round((1 - yes) * 1e6),
    volume: 1_200_000,
  },
});
const ev = (eventId: string, title: string, category: string, markets: ReturnType<typeof mk>[], vol: number) => ({
  eventId,
  isActive: true,
  isLive: false,
  category,
  subcategory: "",
  tags: [],
  metadata: { title },
  markets,
  volumeUsd: String(vol * 1e6),
  beginAt: String(now - 3600),
  closeCondition: "",
  rulesPdf: "",
});

export const MOCK_EVENTS = [
  // Crypto
  ev("POLY-1", "Will Bitcoin reach $150,000 by December 31?", "crypto", [mk("m-btc-150", "Bitcoin above $150k", 0.23, "POLY-1")], 4_200_000),
  ev("POLY-2", "Solana price on Friday", "crypto", [
    mk("m-sol-200", "Above $200", 0.62, "POLY-2"),
    mk("m-sol-250", "Above $250", 0.18, "POLY-2"),
  ], 1_900_000),
  ev("POLY-6", "Ethereum above $5,000 by year end?", "crypto", [mk("m-eth-5k", "ETH > $5k", 0.41, "POLY-6")], 3_100_000),
  ev("POLY-7", "Bitcoin above $200,000 in 2027?", "crypto", [mk("m-btc-200k", "BTC > $200k 2027", 0.12, "POLY-7")], 6_800_000),
  ev("POLY-8", "Solana flips Ethereum market cap?", "crypto", [mk("m-sol-flip", "SOL > ETH mcap", 0.09, "POLY-8")], 2_400_000),
  ev("POLY-9", "XRP above $5 by March 2027?", "crypto", [mk("m-xrp-5", "XRP > $5", 0.15, "POLY-9")], 1_600_000),
  ev("POLY-10", "Will a spot Solana ETF be approved by June 2027?", "crypto", [mk("m-sol-etf", "SOL ETF approved", 0.58, "POLY-10")], 5_200_000),
  ev("POLY-11", "Total crypto market cap above $5T by EOY?", "crypto", [mk("m-total-5t", "Crypto > $5T", 0.67, "POLY-11")], 1_100_000),

  // Tech
  ev("POLY-3", "Nvidia largest company by market cap end of 2026?", "tech", [mk("m-nvda", "Nvidia #1", 0.71, "POLY-3")], 850_000),
  ev("POLY-12", "Apple releases AR glasses in 2027?", "tech", [mk("m-apple-ar", "Apple AR launch", 0.33, "POLY-12")], 420_000),
  ev("POLY-13", "OpenAI IPO in 2027?", "tech", [mk("m-oai-ipo", "OpenAI IPO", 0.52, "POLY-13")], 1_300_000),
  ev("POLY-14", "Tesla stock above $500 by March?", "tech", [mk("m-tsla-500", "TSLA > $500", 0.28, "POLY-14")], 780_000),

  // Economics
  ev("POLY-4", "Fed cuts rates in December?", "economics", [mk("m-fed", "Cut", 0.44, "POLY-4")], 9_100_000),
  ev("POLY-5", "Gold above $4,500 by year end?", "economics", [mk("m-gold", "Gold > $4.5k", 0.37, "POLY-5")], 610_000),
  ev("POLY-15", "US recession in 2027?", "economics", [mk("m-recession", "Recession 2027", 0.21, "POLY-15")], 7_400_000),
  ev("POLY-16", "US CPI below 2% by mid-2027?", "economics", [
    mk("m-cpi-below2", "CPI < 2%", 0.31, "POLY-16"),
    mk("m-cpi-below3", "CPI < 3%", 0.72, "POLY-16"),
  ], 2_200_000),

  // Politics
  ev("POLY-17", "US government shutdown in December?", "politics", [mk("m-shutdown", "Shutdown", 0.38, "POLY-17")], 4_800_000),
  ev("POLY-18", "TikTok banned in the US by 2027?", "politics", [mk("m-tiktok", "TikTok ban", 0.26, "POLY-18")], 3_600_000),
  ev("POLY-19", "Ukraine ceasefire agreement by March?", "politics", [mk("m-ukraine", "Ceasefire", 0.19, "POLY-19")], 5_100_000),

  // Sports
  ev("POLY-20", "Lakers win NBA Championship 2027?", "sports", [mk("m-lakers", "Lakers champ", 0.11, "POLY-20")], 920_000),
  ev("POLY-21", "Messi wins Ballon d'Or 2027?", "sports", [mk("m-messi", "Messi BdO", 0.06, "POLY-21")], 540_000),

  // Culture
  ev("POLY-22", "Will a Solana NFT sell for over $1M?", "culture", [mk("m-sol-nft", "SOL NFT > $1M", 0.14, "POLY-22")], 310_000),
  ev("POLY-23", "GTA 6 released by April 2027?", "culture", [mk("m-gta6", "GTA 6 launch", 0.82, "POLY-23")], 2_700_000),
];

// ---------- Degen 5m/15m rounds ----------
const DEGEN_ASSETS = [
  { base: "BTC", name: "Bitcoin", price: 118250 },
  { base: "SOL", name: "Solana", price: 212.4 },
  { base: "ETH", name: "Ethereum", price: 4310 },
  { base: "XRP", name: "XRP", price: 2.18 },
  { base: "BNB", name: "BNB", price: 712 },
  { base: "DOGE", name: "Dogecoin", price: 0.42 },
];
const DEGEN_WINDOWS = [5, 15] as const;

function generateDegenRounds() {
  const rounds: Array<{
    roundId: string;
    asset: string;
    assetName: string;
    window: 5 | 15;
    priceToBeat: number;
    currentPrice: number;
    upPrice: number;
    downPrice: number;
    openTime: number;
    closeTime: number;
    status: "live" | "upcoming" | "settled";
    result?: "up" | "down";
    marketIdUp: string;
    marketIdDown: string;
    volume: number;
  }> = [];

  for (const asset of DEGEN_ASSETS) {
    for (const w of DEGEN_WINDOWS) {
      const windowSec = w * 60;
      // Generate past settled, current live, and upcoming rounds
      for (let offset = -2; offset <= 1; offset++) {
        const open = now + offset * windowSec - (now % windowSec);
        const close = open + windowSec;
        const elapsed = now - open;
        const progress = Math.max(0, Math.min(1, elapsed / windowSec));

        let status: "live" | "upcoming" | "settled" = "upcoming";
        if (elapsed >= windowSec) status = "settled";
        else if (elapsed >= 0) status = "live";

        const drift = (Math.sin(open * 0.001 + asset.price) * 0.005);
        const priceToBeat = Number((asset.price * (1 + drift)).toFixed(asset.price < 1 ? 4 : 2));
        const movement = (Math.sin(open * 0.003 + progress * 5) * 0.004 + drift * progress);
        const currentPrice = Number((asset.price * (1 + movement)).toFixed(asset.price < 1 ? 4 : 2));

        const upBias = currentPrice > priceToBeat ? 0.1 : -0.1;
        const upPrice = Math.max(0.05, Math.min(0.95, 0.5 + upBias + (Math.sin(open) * 0.15)));
        const downPrice = Number((1 - upPrice + 0.01).toFixed(2));

        const rid = `degen-${asset.base}-${w}m-${open}`;
        rounds.push({
          roundId: rid,
          asset: asset.base,
          assetName: asset.name,
          window: w,
          priceToBeat,
          currentPrice,
          upPrice: Number(upPrice.toFixed(2)),
          downPrice,
          openTime: open,
          closeTime: close,
          status,
          result: status === "settled" ? (currentPrice >= priceToBeat ? "up" : "down") : undefined,
          marketIdUp: `${rid}-UP`,
          marketIdDown: `${rid}-DOWN`,
          volume: Math.floor(50000 + Math.abs(Math.sin(open)) * 200000),
        });
      }
    }
  }
  return rounds;
}

export const MOCK_DEGEN_ROUNDS = generateDegenRounds();

export const MOCK_PHOENIX_MARKETS = ["SOL", "BTC", "ETH", "NVDA", "XAU"].map((b) => ({
  symbol: `${b}-PERP`,
  assetId: 0,
  marketStatus: "active",
  marketPubkey: "11111111111111111111111111111111",
  splinePubkey: "11111111111111111111111111111111",
  tickSize: 0.01,
  baseLotsDecimals: 3,
  takerFee: 0.0005,
  makerFee: 0,
  leverageTiers: [{ maxLeverage: b === "NVDA" || b === "XAU" ? 10 : 20 }],
  riskFactors: {},
  fundingIntervalSeconds: 3600,
  fundingPeriodSeconds: 3600,
  maxFundingRatePerInterval: 0,
  maxFundingRatePerIntervalPercentage: 0,
  openInterestCapBaseLots: "0",
  maxLiquidationSizeBaseLots: "0",
  isolatedOnly: false,
}));

const PRICES: Record<string, number> = { SOL: 212.4, BTC: 118250, ETH: 4310, NVDA: 188.2, XAU: 4210 };
export const mockPhoenixStats = () => ({
  markets: Object.entries(PRICES).map(([b, p]) => {
    const jitter = p * (1 + (Math.random() - 0.5) * 0.002);
    return {
      symbol: `${b}-PERP`,
      timestamp_ms: Date.now(),
      mark_price: Number(jitter.toFixed(2)),
      oracle_price: p,
      prev_day_mark_price: p * 0.985,
      open_interest: 1000,
      day_volume_usd: 5e6,
      day_volume_base: 100,
      current_funding_rate: 0.00001,
      eight_hour_funding_rate: 0.00008,
      annualized_funding_rate: 0.08,
    };
  }),
});

const MARKET_END_PRICES: Record<string, number> = {
  "m-btc-150": 0.23, "m-sol-200": 0.62, "m-sol-250": 0.18,
  "m-eth-5k": 0.41, "m-btc-200k": 0.12, "m-sol-flip": 0.09,
  "m-xrp-5": 0.15, "m-sol-etf": 0.58, "m-total-5t": 0.67,
  "m-nvda": 0.71, "m-apple-ar": 0.33, "m-oai-ipo": 0.52, "m-tsla-500": 0.28,
  "m-fed": 0.44, "m-gold": 0.37, "m-recession": 0.21,
  "m-cpi-below2": 0.31, "m-cpi-below3": 0.72,
  "m-shutdown": 0.38, "m-tiktok": 0.26, "m-ukraine": 0.19,
  "m-lakers": 0.11, "m-messi": 0.06,
  "m-sol-nft": 0.14, "m-gta6": 0.82,
};

function seededRng(seed: number) {
  let s = seed;
  return () => { s = (s * 16807 + 0) % 2147483647; return s / 2147483647; };
}

export function mockPriceHistory(marketId: string, range: string) {
  const end = MARKET_END_PRICES[marketId];
  if (end === undefined) return [];
  const counts: Record<string, number> = { "1h": 60, "6h": 72, "1d": 96, "1w": 168, all: 200 };
  const spans: Record<string, number> = { "1h": 3600, "6h": 21600, "1d": 86400, "1w": 604800, all: 604800 * 4 };
  const n = counts[range] ?? 96;
  const span = spans[range] ?? 86400;
  const rng = seededRng(marketId.length * 1000 + n);
  const pts: Array<{ t: number; p: number }> = [];
  const step = span / n;
  const startT = now - span;
  let p = end - (rng() - 0.4) * 0.15;
  p = Math.max(0.03, Math.min(0.97, p));
  for (let i = 0; i <= n; i++) {
    pts.push({ t: startT + i * step, p: Math.round(p * 1e6) / 1e6 });
    const drift = (end - p) * 0.02;
    const vol = range === "1h" ? 0.004 : range === "6h" ? 0.006 : 0.012;
    p += drift + (rng() - 0.5) * vol;
    p = Math.max(0.02, Math.min(0.98, p));
  }
  pts[pts.length - 1].p = end;
  return pts;
}

export function mockDegen(_method: string, _sub: string, search: URLSearchParams): unknown {
  let rounds = MOCK_DEGEN_ROUNDS;
  const asset = search.get("asset");
  const window = search.get("window");
  const status = search.get("status");
  if (asset) rounds = rounds.filter(r => r.asset === asset);
  if (window) rounds = rounds.filter(r => r.window === Number(window));
  if (status) rounds = rounds.filter(r => r.status === status);
  return { rounds };
}

export function mockJupiter(method: string, sub: string, search: URLSearchParams): unknown {
  if (method === "GET" && sub === "degen/rounds") return mockDegen(method, sub, search);
  if (method === "GET" && sub === "events") {
    const cat = search.get("category");
    return { data: MOCK_EVENTS.filter((e) => !cat || e.category === cat), pagination: { start: 0, end: 30, total: 5, hasNext: false } };
  }
  if (method === "GET" && sub === "events/search") {
    const q = (search.get("query") ?? "").toLowerCase();
    return { data: MOCK_EVENTS.filter((e) => e.metadata.title.toLowerCase().includes(q)) };
  }
  let m = sub.match(/^events\/([^/]+)$/);
  if (m) return MOCK_EVENTS.find((e) => e.eventId === decodeURIComponent(m![1])) ?? null;
  m = sub.match(/^markets\/([^/]+)$/);
  if (m) return MOCK_EVENTS.flatMap((e) => e.markets).find((x) => x.marketId === decodeURIComponent(m![1])) ?? null;
  m = sub.match(/^markets\/([^/]+)\/price-history$/);
  if (m) return { history: mockPriceHistory(decodeURIComponent(m![1]), search.get("range") ?? "1d") };
  if (sub === "positions") return { data: [], pagination: { start: 0, end: 0, total: 0, hasNext: false } };
  return { error: "mock: live trading is disabled in MOCK_APIS mode" };
}

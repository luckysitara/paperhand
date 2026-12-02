// Shapes taken from Jupiter's Prediction OpenAPI spec and Phoenix's Rise SDK types.

export type Category =
  | "all"
  | "crypto"
  | "sports"
  | "politics"
  | "esports"
  | "culture"
  | "economics"
  | "tech"
  | "finance"
  | "weather"
  | "mentions";

export interface MarketPricing {
  buyYesPriceUsd?: number | null; // micro USD, 1_000_000 = $1
  buyNoPriceUsd?: number | null;
  sellYesPriceUsd?: number | null;
  sellNoPriceUsd?: number | null;
  volume?: number | null;
}

export interface JupMarket {
  marketId: string;
  eventId?: string;
  provider?: string;
  title?: string;
  status: "open" | "closed" | "cancelled" | string;
  result: "yes" | "no" | null;
  openTime: number;
  closeTime: number;
  imageUrl?: string;
  rulesPrimary?: string;
  outcomes?: string[];
  pricing?: MarketPricing;
  // Bisonfi forecast fields
  outcomeSide?: "up" | "down";
  tradable?: boolean;
  lifecycleStatus?: "open" | "resolving" | "settled";
  outcomeMint?: string;
  marketPda?: string;
}

export interface JupEvent {
  eventId: string;
  isActive: boolean;
  isLive: boolean;
  category: string;
  subcategory: string;
  tags?: string[];
  metadata?: { title?: string; subtitle?: string; imageUrl?: string; closeTime?: string };
  markets?: JupMarket[];
  volumeUsd: string;
  volume24hr?: string;
  beginAt: string;
}

export interface JupPosition {
  pubkey: string;
  marketId: string;
  isYes: boolean;
  contractsDecimal?: string;
  contracts: string;
  totalCostUsd: string;
  valueUsd: string | null;
  avgPriceUsd: string;
  markPriceUsd: string | null;
  pnlUsd: string | null;
  pnlUsdPercent: number | null;
  payoutUsd: string;
  claimable: boolean;
  claimed: boolean;
  eventMetadata?: { title?: string };
  marketMetadata?: { title?: string; status?: string; result?: string };
}

export interface PhoenixMarket {
  symbol: string;
  displayName?: string;
  marketStatus: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  isolatedOnly: boolean;
  leverageTiers: Array<{ maxLeverage?: number; max_leverage?: number } & Record<string, unknown>>;
  metadata?: { assetClass?: string; displayName?: string } & Record<string, unknown> | null;
}

export interface PhoenixStats {
  symbol: string;
  mark_price: number;
  oracle_price: number;
  prev_day_mark_price: number;
  day_volume_usd: number;
  current_funding_rate: number;
  open_interest: number;
}

export interface PhoenixPosition {
  symbol: string;
  basePositionUnits?: string;
  basePositionLots: string;
  entryPriceUsd?: string;
}

export interface ApiInstruction {
  programId: string;
  keys: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: number[];
}

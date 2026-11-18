import { config } from '../config.js';
import { MICRO, big } from '../lib/money.js';

/**
 * The only module that talks to Jupiter's Prediction API (beta). Everything it returns is
 * normalised here, so when the beta API changes shape there is exactly one place to fix.
 */

export interface Market {
  marketId: string;
  eventId: string;
  provider: string;
  title: string;
  /** 'UP' | 'DOWN' for Forecast markets, null otherwise. */
  sideLabel: 'UP' | 'DOWN' | null;
  tag: '5m' | '15m' | null;
  status: 'open' | 'closed' | 'cancelled';
  result: 'yes' | 'no' | null;
  tradable: boolean;
  openTime: Date | null;
  closeTime: Date | null;
  buyYes: bigint | null;
  sellYes: bigint | null;
  buyNo: bigint | null;
  sellNo: bigint | null;
}

export interface Level {
  priceMicro: bigint;
  qtyMicro: bigint;
}
/** Bids only, as Jupiter returns them; sorted best (highest) first. */
export interface Book {
  yesBids: Level[];
  noBids: Level[];
}

export interface OrderBuild {
  transaction: string;
  context: Record<string, unknown>;
  executionModel: string | null;
  requiredSigners: string[];
  order: {
    positionPubkey: string | null;
    contractsMicro: bigint | null;
    orderCostMicro: bigint | null;
    feeMicro: bigint | null;
    payoutMicro: bigint | null;
    maxBuyPriceMicro: bigint | null;
    minSellPriceMicro: bigint | null;
  };
}

export interface LivePosition {
  pubkey: string;
  marketId: string;
  isYes: boolean;
  contractsMicro: bigint;
  costMicro: bigint;
  valueMicro: bigint | null;
  pnlAfterFeesMicro: bigint | null;
  payoutMicro: bigint;
  claimable: boolean;
  title: string;
}

export class JupiterError extends Error {
  constructor(
    public status: number,
    public code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

// ---------- parsing helpers (defensive: the API is beta) ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function optBig(v: unknown): bigint | null {
  if (v === null || v === undefined || v === '') return null;
  try {
    return big(v);
  } catch {
    return null;
  }
}

export function parseTime(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return new Date(v > 1e12 ? v : v * 1000);
  if (typeof v === 'string') {
    if (/^\d+$/.test(v)) return parseTime(Number(v));
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Decimal string or number of contracts -> micro-contracts, truncated. */
export function qtyToMicro(v: unknown): bigint {
  const s = typeof v === 'number' ? v.toFixed(6) : String(v);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) return 0n;
  return BigInt(m[1]) * MICRO + BigInt((m[2] ?? '').slice(0, 6).padEnd(6, '0'));
}

function priceToMicro(v: unknown): bigint | null {
  const s = String(v).trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1]) * MICRO + BigInt((m[2] ?? '').slice(0, 6).padEnd(6, '0'));
}

export function normaliseMarket(raw: unknown, eventId?: string, tag?: '5m' | '15m' | null): Market | null {
  if (!isObj(raw) || typeof raw.marketId !== 'string') return null;
  const meta = isObj(raw.metadata) ? raw.metadata : {};
  const pricing = isObj(raw.pricing) ? raw.pricing : {};
  const id = raw.marketId;
  const suffix = /-(UP|DOWN)$/i.exec(id)?.[1]?.toUpperCase();
  const status = String(raw.status ?? meta.status ?? 'closed').toLowerCase();
  const result = raw.result === 'yes' || raw.result === 'no' ? raw.result : null;
  const provider = String(raw.provider ?? (id.startsWith('BISON-') ? 'bisonfi' : 'unknown'));
  const isForecast = provider === 'bisonfi';
  const HALF = BigInt(500_000);
  return {
    marketId: id,
    eventId: String(raw.eventId ?? eventId ?? ''),
    provider,
    title: String(raw.title ?? meta.title ?? id),
    sideLabel: suffix === 'UP' || suffix === 'DOWN' ? suffix : null,
    tag: tag ?? null,
    status: status === 'open' || status === 'cancelled' ? status : 'closed',
    result,
    tradable: typeof raw.tradable === 'boolean' ? raw.tradable : status === 'open',
    openTime: parseTime(raw.openTime ?? meta.openTime),
    closeTime: parseTime(raw.closeTime ?? meta.closeTime),
    buyYes: optBig(pricing.buyYesPriceUsd) ?? (isForecast ? HALF : null),
    sellYes: optBig(pricing.sellYesPriceUsd) ?? (isForecast ? HALF : null),
    buyNo: optBig(pricing.buyNoPriceUsd) ?? (isForecast ? HALF : null),
    sellNo: optBig(pricing.sellNoPriceUsd) ?? (isForecast ? HALF : null),
  };
}

export function normaliseBook(raw: unknown): Book | null {
  if (!isObj(raw)) return null;
  const side = (key: string): Level[] => {
    const arr = raw[key];
    if (!Array.isArray(arr)) return [];
    const out: Level[] = [];
    for (const row of arr) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const p = priceToMicro(row[0]);
      const q = qtyToMicro(row[1]);
      if (p === null || p <= 0n || p >= MICRO || q <= 0n) continue;
      out.push({ priceMicro: p, qtyMicro: q });
    }
    return out.sort((a, b) => (a.priceMicro > b.priceMicro ? -1 : a.priceMicro < b.priceMicro ? 1 : 0));
  };
  const book = { yesBids: side('yes_dollars'), noBids: side('no_dollars') };
  return book.yesBids.length || book.noBids.length ? book : null;
}

function normaliseBuild(raw: unknown): OrderBuild {
  if (!isObj(raw) || typeof raw.transaction !== 'string' || !raw.transaction) {
    const o = isObj(raw) ? raw : {};
    throw new JupiterError(400, String(o.code ?? 'build_failed'), String(o.message ?? 'Jupiter returned no transaction'));
  }
  const execution = isObj(raw.execution) ? raw.execution : {};
  const order = isObj(raw.order) ? raw.order : {};
  return {
    transaction: raw.transaction,
    context: isObj(execution.context) ? execution.context : {},
    executionModel: typeof raw.executionModel === 'string' ? raw.executionModel : null,
    requiredSigners: Array.isArray(raw.requiredSigners) ? raw.requiredSigners.map(String) : [],
    order: {
      positionPubkey: typeof order.positionPubkey === 'string' ? order.positionPubkey : null,
      contractsMicro: optBig(order.contractsMicro),
      orderCostMicro: optBig(order.orderCostUsd),
      feeMicro: optBig(order.estimatedTotalFeeUsd),
      payoutMicro: optBig(order.payoutUsd ?? order.newPayoutUsd),
      maxBuyPriceMicro: optBig(order.maxBuyPriceUsd),
      minSellPriceMicro: optBig(order.minSellPriceUsd),
    },
  };
}

// ---------- client ----------

class TokenBucket {
  private tokens: number;
  private last = Date.now();
  private queue: Promise<void> = Promise.resolve();
  constructor(private rps: number) {
    this.tokens = Math.max(1, rps);
  }
  take(): Promise<void> {
    const next = this.queue.then(async () => {
      for (;;) {
        const now = Date.now();
        this.tokens = Math.min(Math.max(1, this.rps), this.tokens + ((now - this.last) / 1000) * this.rps);
        this.last = now;
        if (this.tokens >= 1) {
          this.tokens -= 1;
          return;
        }
        await new Promise((r) => setTimeout(r, Math.ceil(((1 - this.tokens) / this.rps) * 1000)));
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class JupiterClient {
  private bucket: TokenBucket;
  constructor(
    private baseUrl = config.jupiterBaseUrl,
    private apiKey = config.jupiterApiKey,
    rps = config.jupiterRps,
    private fetchImpl: FetchLike = fetch,
  ) {
    this.bucket = new TokenBucket(rps);
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    await this.bucket.take();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON */
    }
    if (!res.ok) {
      const o = isObj(json) ? json : {};
      throw new JupiterError(res.status, typeof o.code === 'string' ? o.code : undefined, String(o.message ?? text.slice(0, 200)));
    }
    return json;
  }

  /** Forecast BTC rounds for a given timeframe, each event normalised into its UP and DOWN markets. */
  async forecastMarkets(tag: '5m' | '15m' = '15m'): Promise<Market[]> {
    const q = new URLSearchParams({ provider: 'bisonfi', category: 'crypto', tag, includeMarkets: 'true' });
    const json = await this.call('GET', `/events?${q}`);
    const events = isObj(json) && Array.isArray(json.data) ? json.data : [];
    const out: Market[] = [];
    for (const ev of events) {
      if (!isObj(ev)) continue;
      const eventId = String(ev.eventId ?? '');
      for (const m of Array.isArray(ev.markets) ? ev.markets : []) {
        const n = normaliseMarket(m, eventId, tag);
        if (n && n.provider === 'bisonfi') out.push(n);
      }
    }
    return out;
  }

  /** Fetch both 5m and 15m Forecast markets. */
  async allForecastMarkets(): Promise<Market[]> {
    const [m5, m15] = await Promise.all([this.forecastMarkets('5m'), this.forecastMarkets('15m')]);
    return [...m5, ...m15];
  }

  async market(marketId: string): Promise<Market | null> {
    const json = await this.call('GET', `/markets/${encodeURIComponent(marketId)}`);
    return normaliseMarket(isObj(json) && isObj(json.data) ? json.data : json);
  }

  /** Returns null when the market has no book (Forecast may not expose one). */
  async orderbook(marketId: string): Promise<Book | null> {
    try {
      return normaliseBook(await this.call('GET', `/orderbook/${encodeURIComponent(marketId)}`));
    } catch (e) {
      if (e instanceof JupiterError && e.status >= 400 && e.status < 500) return null;
      throw e;
    }
  }

  async tradingActive(): Promise<boolean> {
    const json = await this.call('GET', '/trading-status');
    return isObj(json) ? json.trading_active !== false : true;
  }

  async buildBuy(args: { owner: string; marketId: string; isYes: boolean; depositMicro: bigint }): Promise<OrderBuild> {
    const json = await this.call('POST', '/orders', {
      ownerPubkey: args.owner,
      marketId: args.marketId,
      isBuy: true,
      isYes: args.isYes,
      depositAmount: args.depositMicro.toString(),
      depositMint: config.usdcMint,
    });
    return normaliseBuild(json);
  }

  async buildSell(args: { owner: string; positionPubkey: string }): Promise<OrderBuild> {
    const json = await this.call('DELETE', `/positions/${encodeURIComponent(args.positionPubkey)}`, { ownerPubkey: args.owner });
    return normaliseBuild(json);
  }

  async execute(signedTransactionB64: string, context: Record<string, unknown>): Promise<{ ok: boolean; signature: string | null; error: string | null }> {
    const json = await this.call('POST', '/execute', { signedTransaction: signedTransactionB64, context });
    const o = isObj(json) ? json : {};
    const ok = o.status === 'Success' && !o.error;
    return { ok, signature: typeof o.signature === 'string' ? o.signature : null, error: ok ? null : String(o.error ?? 'execution failed') };
  }

  async positions(owner: string): Promise<LivePosition[]> {
    const json = await this.call('GET', `/positions?ownerPubkey=${encodeURIComponent(owner)}`);
    const data = isObj(json) && Array.isArray(json.data) ? json.data : [];
    const out: LivePosition[] = [];
    for (const p of data) {
      if (!isObj(p) || typeof p.pubkey !== 'string') continue;
      const mm = isObj(p.marketMetadata) ? p.marketMetadata : {};
      out.push({
        pubkey: p.pubkey,
        marketId: String(p.marketId ?? ''),
        isYes: p.isYes !== false,
        contractsMicro: optBig(p.contractsMicro) ?? qtyToMicro(p.contractsDecimal ?? p.contracts ?? '0'),
        costMicro: optBig(p.totalCostUsd) ?? 0n,
        valueMicro: optBig(p.valueUsd),
        pnlAfterFeesMicro: optBig(p.pnlUsdAfterFees),
        payoutMicro: optBig(p.payoutUsd) ?? 0n,
        claimable: p.claimable === true,
        title: String(mm.title ?? p.marketId ?? ''),
      });
    }
    return out;
  }
}

import { MICRO, ceilDiv } from '../lib/money.js';
import type { Book, Level } from '../jupiter/client.js';
import { tradingFeeMicro } from './fees.js';

/** Contracts fill in 0.01 steps, matching how Jupiter floors live fills. */
export const STEP = 10_000n;
/** Stand-in for "unlimited depth" when we price off a quoted price instead of a book. */
const DEEP = 10n ** 30n;

export type Side = 'yes' | 'no';

export interface Quote {
  contractsMicro: bigint;
  costMicro: bigint; // notional paid (buy) or gross proceeds (sell)
  feeMicro: bigint;
  avgPriceMicro: bigint;
  bestPriceMicro: bigint;
  source: 'book' | 'price';
}

export type FillError =
  | 'no_liquidity'
  | 'below_minimum'
  | 'slippage'
  | 'insufficient_contracts';

export class FillRejected extends Error {
  constructor(public reason: FillError) {
    super(reason);
  }
}

/** Asks for buying `side`, cheapest first. A YES ask is the mirror of a NO bid. */
export function asksFor(book: Book, side: Side): Level[] {
  const opposite = side === 'yes' ? book.noBids : book.yesBids; // sorted highest bid first
  return opposite.map((l) => ({ priceMicro: MICRO - l.priceMicro, qtyMicro: l.qtyMicro }));
}
/** Bids for selling `side`, highest first. */
export function bidsFor(book: Book, side: Side): Level[] {
  return side === 'yes' ? book.yesBids : book.noBids;
}

/** One unlimited level at the quoted price, made worse by `slippageBps`. */
export function syntheticLevel(priceMicro: bigint, slippageBps: bigint, dir: 'buy' | 'sell'): Level[] {
  const adj = dir === 'buy' ? ceilDiv(priceMicro * (10_000n + slippageBps), 10_000n) : (priceMicro * (10_000n - slippageBps)) / 10_000n;
  const p = adj >= MICRO ? MICRO - 1n : adj <= 0n ? 1n : adj;
  return [{ priceMicro: p, qtyMicro: DEEP }];
}

function walk(levels: Level[], contracts: bigint, dir: 'buy' | 'sell'): bigint | null {
  let left = contracts;
  let total = 0n;
  for (const l of levels) {
    if (left <= 0n) break;
    const take = left < l.qtyMicro ? left : l.qtyMicro;
    const notional = take * l.priceMicro;
    total += dir === 'buy' ? ceilDiv(notional, MICRO) : notional / MICRO;
    left -= take;
  }
  return left > 0n ? null : total;
}

function depth(levels: Level[]): bigint {
  return levels.reduce((s, l) => s + l.qtyMicro, 0n);
}

/**
 * Largest buy (in 0.01-contract steps) whose cost + fee fits within depositMicro.
 * Throws FillRejected when nothing sensible can fill.
 */
export function quoteBuy(asks: Level[], depositMicro: bigint, opts: { minSpendMicro: bigint; maxSlippageBps: bigint; source: Quote['source'] }): Quote {
  if (asks.length === 0) throw new FillRejected('no_liquidity');
  const best = asks[0].priceMicro;
  const byBudget = (depositMicro * MICRO) / best;
  const avail = depth(asks);
  let hi = (byBudget < avail ? byBudget : avail) / STEP;
  let lo = 0n;
  const fits = (k: bigint): boolean => {
    if (k === 0n) return true;
    const c = k * STEP;
    const cost = walk(asks, c, 'buy');
    if (cost === null) return false;
    return cost + tradingFeeMicro(c, (cost * MICRO) / c) <= depositMicro;
  };
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (fits(mid)) lo = mid;
    else hi = mid - 1n;
  }
  if (lo === 0n) throw new FillRejected('no_liquidity');
  const contracts = lo * STEP;
  const cost = walk(asks, contracts, 'buy')!;
  const avg = (cost * MICRO) / contracts;
  const fee = tradingFeeMicro(contracts, avg);
  // Only a thin book is a problem; leftover cents from 0.01-step rounding are not.
  const depthLimited = avail < byBudget;
  if (depthLimited && cost + fee < opts.minSpendMicro) throw new FillRejected('below_minimum');
  if (avg * 10_000n > best * (10_000n + opts.maxSlippageBps)) throw new FillRejected('slippage');
  return { contractsMicro: contracts, costMicro: cost, feeMicro: fee, avgPriceMicro: avg, bestPriceMicro: best, source: opts.source };
}

/** Sell exactly `contractsMicro` (floored to 0.01) into the bids. */
export function quoteSell(bids: Level[], contractsMicro: bigint, opts: { maxSlippageBps: bigint; source: Quote['source'] }): Quote {
  const contracts = (contractsMicro / STEP) * STEP;
  if (contracts <= 0n) throw new FillRejected('insufficient_contracts');
  if (bids.length === 0) throw new FillRejected('no_liquidity');
  const gross = walk(bids, contracts, 'sell');
  if (gross === null) throw new FillRejected('no_liquidity');
  const best = bids[0].priceMicro;
  const avg = (gross * MICRO) / contracts;
  const fee = tradingFeeMicro(contracts, avg);
  if (avg * 10_000n < best * (10_000n - opts.maxSlippageBps)) throw new FillRejected('slippage');
  if (gross <= fee) throw new FillRejected('no_liquidity');
  return { contractsMicro: contracts, costMicro: gross, feeMicro: fee, avgPriceMicro: avg, bestPriceMicro: best, source: opts.source };
}

/** For the simulated keeper delay: the player gets whichever quote is worse for them. */
export function worseBuy(a: Quote, b: Quote): Quote {
  return b.contractsMicro < a.contractsMicro ? b : a;
}
export function worseSell(a: Quote, b: Quote): Quote {
  return b.costMicro - b.feeMicro < a.costMicro - a.feeMicro ? b : a;
}

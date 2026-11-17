import { describe, expect, it } from 'vitest';
import { tradingFeeMicro } from '../src/engine/fees.js';
import { FillRejected, STEP, asksFor, bidsFor, quoteBuy, quoteSell, syntheticLevel, worseBuy } from '../src/engine/fill.js';
import { markToBid, settlePosition } from '../src/engine/settle.js';
import { normaliseBook, normaliseMarket } from '../src/jupiter/client.js';
import { dollarsToMicro } from '../src/lib/money.js';

const C = (n: number) => BigInt(Math.round(n * 1e6)); // contracts or dollars -> micro

describe('trading fee matches Jupiter published table', () => {
  // [price, fee for 1 contract, fee for 100 contracts]
  const table: [number, number, number][] = [
    [0.01, 0.01, 0.07], [0.05, 0.01, 0.34], [0.1, 0.01, 0.63], [0.15, 0.01, 0.9], [0.2, 0.02, 1.12],
    [0.25, 0.02, 1.32], [0.3, 0.02, 1.47], [0.35, 0.02, 1.6], [0.4, 0.02, 1.68],
  ];
  for (const [p, f1, f100] of table) {
    it(`$${p}`, () => {
      expect(tradingFeeMicro(C(1), C(p))).toBe(C(f1));
      expect(tradingFeeMicro(C(100), C(p))).toBe(C(f100));
    });
  }
  it('is zero for nothing', () => expect(tradingFeeMicro(0n, C(0.5))).toBe(0n));
});

const book = normaliseBook({
  yes_dollars: [['0.4000', 50], ['0.4200', 100]],
  no_dollars: [['0.5500', 20], ['0.5700', 30]],
})!;

describe('orderbook mirroring', () => {
  it('YES asks come from NO bids, cheapest first', () => {
    expect(asksFor(book, 'yes')).toEqual([
      { priceMicro: C(0.43), qtyMicro: C(30) },
      { priceMicro: C(0.45), qtyMicro: C(20) },
    ]);
  });
  it('bids are highest first', () => expect(bidsFor(book, 'yes')[0].priceMicro).toBe(C(0.42)));
});

describe('quoteBuy', () => {
  const opts = { minSpendMicro: C(5), maxSlippageBps: 500n, source: 'book' as const };
  it('never spends more than the deposit and fills in 0.01 steps', () => {
    const q = quoteBuy(asksFor(book, 'yes'), C(10), opts);
    expect(q.costMicro + q.feeMicro).toBeLessThanOrEqual(C(10));
    expect(q.contractsMicro % STEP).toBe(0n);
    expect(q.avgPriceMicro).toBe(C(0.43));
    // one more step would not fit
    const more = q.contractsMicro + STEP;
    const cost = (more * C(0.43) + 999_999n) / 1_000_000n;
    expect(cost + tradingFeeMicro(more, C(0.43))).toBeGreaterThan(C(10));
  });
  it('walks to the next level and rejects heavy slippage', () => {
    const q = quoteBuy(asksFor(book, 'yes'), C(20), { ...opts, maxSlippageBps: 1000n });
    expect(q.avgPriceMicro).toBeGreaterThan(C(0.43));
    expect(() => quoteBuy(asksFor(book, 'yes'), C(20), { ...opts, maxSlippageBps: 10n })).toThrow(FillRejected);
  });
  it('rejects when the book cannot fill the minimum', () => {
    const thin = [{ priceMicro: C(0.5), qtyMicro: C(4) }];
    expect(() => quoteBuy(thin, C(10), opts)).toThrowError('below_minimum');
  });
  it('prices off a quote with slippage when no book exists', () => {
    const q = quoteBuy(syntheticLevel(C(0.5), 100n, 'buy'), C(5), { ...opts, source: 'price' });
    expect(q.avgPriceMicro).toBe(C(0.505));
    expect(q.costMicro + q.feeMicro).toBeLessThanOrEqual(C(5));
  });
  it('worse of two quotes gives fewer contracts', () => {
    const a = quoteBuy(syntheticLevel(C(0.5), 0n, 'buy'), C(10), opts);
    const b = quoteBuy(syntheticLevel(C(0.6), 0n, 'buy'), C(10), opts);
    expect(worseBuy(a, b)).toBe(b);
  });
});

describe('quoteSell', () => {
  it('sells into bids and charges the fee', () => {
    const q = quoteSell(bidsFor(book, 'yes'), C(10), { maxSlippageBps: 500n, source: 'book' });
    expect(q.costMicro).toBe(C(4.2));
    expect(q.feeMicro).toBe(tradingFeeMicro(C(10), C(0.42)));
  });
  it('rejects selling more than the book holds', () => {
    expect(() => quoteSell(bidsFor(book, 'yes'), C(1000), { maxSlippageBps: 500n, source: 'book' })).toThrowError('no_liquidity');
  });
});

describe('settlement', () => {
  const pos = { side: 'yes' as const, contractsMicro: C(12.5), costBasisMicro: C(6) };
  it('pays $1 per winning contract', () => expect(settlePosition(pos, { status: 'closed', result: 'yes' })).toEqual({ kind: 'won', payoutMicro: C(12.5) }));
  it('pays nothing on a loss', () => expect(settlePosition(pos, { status: 'closed', result: 'no' })).toEqual({ kind: 'lost' }));
  it('refunds cost on cancel', () => expect(settlePosition(pos, { status: 'cancelled', result: null })).toEqual({ kind: 'refunded', refundMicro: C(6) }));
  it('waits while unresolved', () => expect(settlePosition(pos, { status: 'closed', result: null })).toBeNull());
  it('marks to bid', () => expect(markToBid(C(10), C(0.42))).toBe(C(4.2)));
});

describe('normalisation', () => {
  it('reads Forecast markets with flat or nested fields', () => {
    const m = normaliseMarket({ marketId: 'BISON-abc-UP', status: 'open', tradable: true, openTime: 1_700_000_000, closeTime: '2026-11-08T10:15:00Z', pricing: { buyYesPriceUsd: 520000, sellYesPriceUsd: '510000' } }, 'ev1')!;
    expect(m.sideLabel).toBe('UP');
    expect(m.provider).toBe('bisonfi');
    expect(m.buyYes).toBe(C(0.52));
    expect(m.sellYes).toBe(C(0.51));
    expect(m.openTime?.getTime()).toBe(1_700_000_000_000);
  });
  it('parses dollar strings exactly', () => expect(dollarsToMicro('0.0100')).toBe(10_000n));
});

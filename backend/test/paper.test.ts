import { beforeEach, describe, expect, it } from 'vitest';
import type { Book, Market } from '../src/jupiter/client.js';
import { migrate } from '../src/migrate.js';
import type { Db } from '../src/lib/db.js';
import { accountSummary, activeSeason, ensureAccount, ledgerBalance, PaperError, placePaperBuy, placePaperSell, settleResolvedMarkets } from '../src/services/paper.js';
import { upsertMarket, currentRounds } from '../src/services/markets.js';
import { leaderboard, rolloverIfDue, takeSnapshot } from '../src/services/seasons.js';
import { createTestDb } from './pgliteDb.js';

const C = (n: number) => BigInt(Math.round(n * 1e6));
const NOW = new Date('2026-11-08T10:05:00Z');

function mkMarket(over: Partial<Market> = {}): Market {
  return {
    marketId: 'BISON-r1-UP', eventId: 'ev-r1', provider: 'bisonfi', title: 'BTC up 10:00-10:15', sideLabel: 'UP',
    status: 'open', result: null, tradable: true,
    openTime: new Date('2026-11-08T10:00:00Z'), closeTime: new Date('2026-11-08T10:15:00Z'),
    buyYes: C(0.5), sellYes: C(0.48), buyNo: null, sellNo: null, ...over,
  };
}

let db: Db;
let market: Market;
let book: Book | null;
const deps = () => ({
  db,
  jup: { market: async () => market, orderbook: async () => book, tradingActive: async () => true },
  now: () => NOW,
  sleep: async () => undefined,
  keeperDelayMs: 0,
});

async function mkUser(wallet: string): Promise<string> {
  return (await db.query<{ id: string }>('INSERT INTO users (wallet_pubkey) VALUES ($1) RETURNING id', [wallet])).rows[0].id;
}
async function accountId(userId: string) {
  return ensureAccount(db, userId, await activeSeason(db, NOW));
}

beforeEach(async () => {
  db = await createTestDb();
  await migrate(db);
  market = mkMarket();
  book = null;
  await upsertMarket(db, market);
});

describe('paper buy', () => {
  it('debits cost + fee, opens a position, and the ledger matches cash', async () => {
    const u = await mkUser('alice');
    const o = await placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'k1' });
    expect(o.status).toBe('filled');
    expect(o.avgPriceMicro).toBe(C(0.505)); // 0.50 quote + 1% fallback slippage
    const s = await accountSummary(db, u);
    expect(s.cashMicro).toBeGreaterThanOrEqual(C(10_000 - 10));
    expect(s.positions[0].contractsMicro).toBe(o.contractsMicro);
    expect(await ledgerBalance(db, await accountId(u))).toBe(s.cashMicro);
  });

  it('is idempotent', async () => {
    const u = await mkUser('bob');
    const a = await placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'same' });
    const b = await placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'same' });
    expect(b.id).toBe(a.id);
    expect((await accountSummary(db, u)).positions[0].contractsMicro).toBe(a.contractsMicro);
  });

  it('enforces $5-$250 and the 60s close lockout', async () => {
    const u = await mkUser('carol');
    await expect(placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(4.99), idempotencyKey: 'a' })).rejects.toThrow(PaperError);
    market = mkMarket({ closeTime: new Date(NOW.getTime() + 30_000) });
    await expect(placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'b' })).rejects.toMatchObject({ code: 'round_locking' });
  });

  it('uses the worse of the two looks around the keeper delay', async () => {
    const u = await mkUser('dave');
    let calls = 0;
    const d = { ...deps(), jup: { ...deps().jup, market: async () => (++calls === 1 ? market : mkMarket({ buyYes: C(0.6) })) } };
    const o = await placePaperBuy(d, { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'x' });
    expect(o.avgPriceMicro).toBe(C(0.606));
  });

  it('fills against a real book when one exists', async () => {
    const u = await mkUser('erin');
    book = { yesBids: [{ priceMicro: C(0.4), qtyMicro: C(1000) }], noBids: [{ priceMicro: C(0.55), qtyMicro: C(1000) }] };
    const o = await placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(10), idempotencyKey: 'bk' });
    expect(o.avgPriceMicro).toBe(C(0.45));
  });
});

describe('paper sell and settlement', () => {
  it('sell credits net proceeds and realises P&L', async () => {
    const u = await mkUser('frank');
    await placePaperBuy(deps(), { userId: u, marketId: market.marketId, side: 'yes', depositMicro: C(20), idempotencyKey: 'b1' });
    const pos = (await accountSummary(db, u)).positions[0];
    await placePaperSell(deps(), { userId: u, positionId: pos.id, idempotencyKey: 's1' });
    const s = await accountSummary(db, u);
    expect(s.positions[0].status).toBe('sold');
    expect(s.positions[0].realizedPnlMicro).toBeLessThan(0n); // bought at 0.505, sold at 0.4752 minus fees
    expect(await ledgerBalance(db, await accountId(u))).toBe(s.cashMicro);
  });

  it('winning positions pay $1 per contract, losers nothing, exactly once', async () => {
    const w = await mkUser('winner');
    const l = await mkUser('loser');
    await upsertMarket(db, mkMarket({ marketId: 'BISON-r1-DOWN', sideLabel: 'DOWN' }));
    await placePaperBuy(deps(), { userId: w, marketId: 'BISON-r1-UP', side: 'yes', depositMicro: C(50), idempotencyKey: 'w' });
    market = mkMarket({ marketId: 'BISON-r1-DOWN', sideLabel: 'DOWN' });
    await placePaperBuy(deps(), { userId: l, marketId: 'BISON-r1-DOWN', side: 'yes', depositMicro: C(50), idempotencyKey: 'l' });
    const wContracts = (await accountSummary(db, w)).positions[0].contractsMicro;
    const wCashBefore = (await accountSummary(db, w)).cashMicro;

    await upsertMarket(db, mkMarket({ status: 'closed', result: 'yes', tradable: false }));
    await upsertMarket(db, mkMarket({ marketId: 'BISON-r1-DOWN', sideLabel: 'DOWN', status: 'closed', result: 'no', tradable: false }));
    expect(await settleResolvedMarkets(db)).toBe(2);
    expect(await settleResolvedMarkets(db)).toBe(0);

    const ws = await accountSummary(db, w);
    expect(ws.cashMicro).toBe(wCashBefore + wContracts);
    expect(ws.positions[0].status).toBe('won');
    expect((await accountSummary(db, l)).positions[0].status).toBe('lost');
    expect(await ledgerBalance(db, await accountId(w))).toBe(ws.cashMicro);
  });

  it('ledger cannot be edited', async () => {
    const u = await mkUser('gina');
    await accountId(u);
    await expect(db.query('UPDATE ledger_entries SET amount_micro = 1')).rejects.toThrow(/append-only/);
  });
});

describe('leaderboard and seasons', () => {
  it('ranks by equity marked to the bid and rolls the season', async () => {
    const a = await mkUser('aaaa1111');
    const b = await mkUser('bbbb2222');
    await placePaperBuy(deps(), { userId: a, marketId: market.marketId, side: 'yes', depositMicro: C(100), idempotencyKey: 'a' });
    await accountId(b);
    const season = await activeSeason(db, NOW);
    await takeSnapshot(db, season, NOW);
    const lb = await leaderboard(db, a);
    expect(lb.rows.map((r) => r.rank)).toEqual([1, 2]);
    expect(lb.rows[0].isMe).toBe(false); // b still holds 10,000 cash; a lost spread + fees
    expect(lb.me?.rank).toBe(2);

    const later = new Date(new Date(season.ends_at).getTime() + 1000);
    expect(await rolloverIfDue(db, later)).toBe(true);
    const next = await activeSeason(db, later);
    expect(next.id).not.toBe(season.id);
  });

  it('reports the live round', async () => {
    await upsertMarket(db, mkMarket({ marketId: 'BISON-r1-DOWN', sideLabel: 'DOWN' }));
    const r = await currentRounds(db, NOW);
    expect(r.live?.eventId).toBe('ev-r1');
    expect(r.live?.markets.map((m) => m.side)).toEqual(['UP', 'DOWN']);
  });
});

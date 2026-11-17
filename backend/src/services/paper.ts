import { config } from '../config.js';
import type { Book, JupiterClient, Market } from '../jupiter/client.js';
import type { Db, Queryable } from '../lib/db.js';
import { big } from '../lib/money.js';
import { FillRejected, type Quote, type Side, asksFor, bidsFor, quoteBuy, quoteSell, syntheticLevel, worseBuy, worseSell } from '../engine/fill.js';
import { markToBid, settlePosition } from '../engine/settle.js';
import { upsertMarket, type MarketRow } from './markets.js';

export class PaperError extends Error {
  constructor(
    public code: string,
    message?: string,
    public status = 400,
  ) {
    super(message ?? code);
  }
}

export interface PaperDeps {
  db: Db;
  jup: Pick<JupiterClient, 'market' | 'orderbook' | 'tradingActive'>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  keeperDelayMs?: number;
}

export interface SeasonRow {
  id: string;
  name: string;
  starts_at: Date | string;
  ends_at: Date | string;
  starting_balance_micro: string;
  status: string;
}

const P = config.paper;

// ---------------- seasons & accounts ----------------

export async function activeSeason(q: Queryable, now = new Date()): Promise<SeasonRow> {
  const { rows } = await q.query<SeasonRow>(`SELECT * FROM seasons WHERE status = 'active' LIMIT 1`);
  if (rows[0]) return rows[0];
  const n = (await q.query<{ n: string }>('SELECT count(*)::text AS n FROM seasons')).rows[0].n;
  const ends = new Date(now.getTime() + P.seasonDays * 86_400_000);
  const ins = await q.query<SeasonRow>(
    `INSERT INTO seasons (name, starts_at, ends_at, starting_balance_micro, status)
     VALUES ($1, $2, $3, $4, 'active') ON CONFLICT DO NOTHING RETURNING *`,
    [`Season ${Number(n) + 1}`, now.toISOString(), ends.toISOString(), P.startingBalanceMicro],
  );
  return ins.rows[0] ?? (await q.query<SeasonRow>(`SELECT * FROM seasons WHERE status = 'active' LIMIT 1`)).rows[0];
}

export async function ensureAccount(q: Queryable, userId: string, season: SeasonRow): Promise<string> {
  const ins = await q.query<{ id: string }>(
    `INSERT INTO paper_accounts (user_id, season_id, cash_micro) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, season_id) DO NOTHING RETURNING id`,
    [userId, season.id, season.starting_balance_micro],
  );
  if (ins.rows[0]) {
    await q.query(`INSERT INTO ledger_entries (account_id, kind, amount_micro) VALUES ($1, 'grant', $2)`, [ins.rows[0].id, season.starting_balance_micro]);
    return ins.rows[0].id;
  }
  return (await q.query<{ id: string }>('SELECT id FROM paper_accounts WHERE user_id = $1 AND season_id = $2', [userId, season.id])).rows[0].id;
}

// ---------------- quoting ----------------

function assertTradable(m: Market, now: Date) {
  if (m.status !== 'open' || !m.tradable) throw new PaperError('market_closed', 'This round is not taking orders.');
  if (m.closeTime && m.closeTime.getTime() - now.getTime() < P.closeLockoutSec * 1000)
    throw new PaperError('round_locking', `Orders close ${P.closeLockoutSec}s before the round ends.`);
  if (m.openTime && m.openTime.getTime() > now.getTime()) throw new PaperError('market_not_open', 'This round has not opened yet.');
}

async function snapshot(deps: PaperDeps, marketId: string): Promise<{ market: Market; book: Book | null }> {
  const [market, book] = await Promise.all([deps.jup.market(marketId), deps.jup.orderbook(marketId)]);
  if (!market) throw new PaperError('market_not_found', 'Unknown market.', 404);
  return { market, book };
}

function buyQuote(s: { market: Market; book: Book | null }, side: Side, deposit: bigint): Quote {
  const opts = { minSpendMicro: P.minOrderMicro, maxSlippageBps: P.maxSlippageBps };
  const asks = s.book ? asksFor(s.book, side) : [];
  if (asks.length) return quoteBuy(asks, deposit, { ...opts, source: 'book' });
  const px = side === 'yes' ? s.market.buyYes : s.market.buyNo;
  if (!px) throw new FillRejected('no_liquidity');
  return quoteBuy(syntheticLevel(px, P.fallbackSlippageBps, 'buy'), deposit, { ...opts, source: 'price' });
}

function sellQuote(s: { market: Market; book: Book | null }, side: Side, contracts: bigint): Quote {
  const bids = s.book ? bidsFor(s.book, side) : [];
  if (bids.length) return quoteSell(bids, contracts, { maxSlippageBps: P.maxSlippageBps, source: 'book' });
  const px = side === 'yes' ? s.market.sellYes : s.market.sellNo;
  if (!px) throw new FillRejected('no_liquidity');
  return quoteSell(syntheticLevel(px, P.fallbackSlippageBps, 'sell'), contracts, { maxSlippageBps: P.maxSlippageBps, source: 'price' });
}

const fillMessages: Record<string, string> = {
  no_liquidity: 'Not enough liquidity to fill this order right now.',
  below_minimum: 'The book is too thin to fill the $5 minimum.',
  slippage: 'Price moved too far (over 5%). Try a smaller amount.',
  insufficient_contracts: 'Nothing to sell.',
};

async function rejectOrder(q: Queryable, a: { accountId: string; marketId: string; side: Side; direction: 'buy' | 'sell'; deposit: bigint; key: string; reason: string }) {
  await q.query(
    `INSERT INTO paper_orders (account_id, market_id, side, direction, deposit_micro, status, reject_reason, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,'rejected',$6,$7) ON CONFLICT (idempotency_key) DO NOTHING`,
    [a.accountId, a.marketId, a.side, a.direction, a.deposit, a.reason, a.key],
  );
}

async function existingOrder(q: Queryable, key: string, accountId: string) {
  const { rows } = await q.query<{ id: string; account_id: string; status: string; reject_reason: string | null }>(
    'SELECT id, account_id, status, reject_reason FROM paper_orders WHERE idempotency_key = $1',
    [key],
  );
  const r = rows[0];
  if (!r) return null;
  if (r.account_id !== accountId) throw new PaperError('idempotency_conflict', 'Idempotency key already used.', 409);
  if (r.status === 'rejected') throw new PaperError(r.reject_reason ?? 'rejected', fillMessages[r.reject_reason ?? ''] ?? 'Order was rejected.');
  return orderView(q, r.id);
}

async function orderView(q: Queryable, id: string) {
  const { rows } = await q.query<Record<string, string>>(
    `SELECT id, market_id, side, direction, deposit_micro, contracts_micro, avg_price_micro, fee_micro, status, created_at FROM paper_orders WHERE id = $1`,
    [id],
  );
  const o = rows[0];
  return {
    id: o.id,
    marketId: o.market_id,
    side: o.side,
    direction: o.direction,
    depositMicro: big(o.deposit_micro),
    contractsMicro: big(o.contracts_micro),
    avgPriceMicro: big(o.avg_price_micro),
    feeMicro: big(o.fee_micro),
    status: o.status,
    createdAt: new Date(o.created_at).toISOString(),
  };
}

function bookJson(s: { market: Market; book: Book | null }) {
  const lv = (l: { priceMicro: bigint; qtyMicro: bigint }) => [l.priceMicro.toString(), l.qtyMicro.toString()];
  return {
    takenAt: new Date().toISOString(),
    prices: { buyYes: s.market.buyYes?.toString(), sellYes: s.market.sellYes?.toString(), buyNo: s.market.buyNo?.toString(), sellNo: s.market.sellNo?.toString() },
    yesBids: s.book?.yesBids.slice(0, 20).map(lv) ?? null,
    noBids: s.book?.noBids.slice(0, 20).map(lv) ?? null,
  };
}

// ---------------- orders ----------------

export async function placePaperBuy(
  deps: PaperDeps,
  a: { userId: string; marketId: string; side: Side; depositMicro: bigint; idempotencyKey: string },
) {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const { db } = deps;
  const season = await activeSeason(db, now());
  if (new Date(season.ends_at).getTime() <= now().getTime()) throw new PaperError('season_over', 'The season has ended. A new one starts shortly.');
  const accountId = await ensureAccount(db, a.userId, season);

  const prior = await existingOrder(db, a.idempotencyKey, accountId);
  if (prior) return prior;

  const reject = async (reason: string, message: string): Promise<never> => {
    await rejectOrder(db, { accountId, marketId: a.marketId, side: a.side, direction: 'buy', deposit: a.depositMicro, key: a.idempotencyKey, reason }).catch(() => undefined);
    throw new PaperError(reason, message);
  };

  if (a.depositMicro < P.minOrderMicro || a.depositMicro > P.maxOrderMicro)
    throw new PaperError('bad_amount', 'Orders must be between $5 and $250.');
  if (!(await deps.jup.tradingActive())) throw new PaperError('trading_paused', 'Jupiter has paused trading.');

  // First look, then a simulated keeper delay, then a second look. The player gets the worse fill.
  const s1 = await snapshot(deps, a.marketId);
  await upsertMarket(db, s1.market);
  assertTradable(s1.market, now());
  let quote: Quote;
  let used = s1;
  try {
    const q1 = buyQuote(s1, a.side, a.depositMicro);
    await sleep(deps.keeperDelayMs ?? P.keeperDelayMs);
    const s2 = await snapshot(deps, a.marketId);
    await upsertMarket(db, s2.market);
    assertTradable(s2.market, now());
    const q2 = buyQuote(s2, a.side, a.depositMicro);
    quote = worseBuy(q1, q2);
    if (quote === q2) used = s2;
  } catch (e) {
    if (e instanceof FillRejected) return reject(e.reason, fillMessages[e.reason]);
    throw e;
  }

  const spend = quote.costMicro + quote.feeMicro;
  const orderId = await db.tx(async (q) => {
    const acct = (await q.query<{ cash_micro: string }>('SELECT cash_micro FROM paper_accounts WHERE id = $1 FOR UPDATE', [accountId])).rows[0];
    if (big(acct.cash_micro) < spend) throw new PaperError('insufficient_funds', 'Not enough paper USDC.');
    const order = (
      await q.query<{ id: string }>(
        `INSERT INTO paper_orders (account_id, market_id, side, direction, deposit_micro, contracts_micro, avg_price_micro, fee_micro, status, book_snapshot, idempotency_key)
         VALUES ($1,$2,$3,'buy',$4,$5,$6,$7,'filled',$8,$9) RETURNING id`,
        [accountId, a.marketId, a.side, a.depositMicro, quote.contractsMicro, quote.avgPriceMicro, quote.feeMicro, JSON.stringify({ ...bookJson(used), source: quote.source }), a.idempotencyKey],
      )
    ).rows[0];
    const pos = (
      await q.query<{ id: string }>(
        `INSERT INTO paper_positions (account_id, market_id, side, contracts_micro, cost_basis_micro, status)
         VALUES ($1,$2,$3,$4,$5,'open')
         ON CONFLICT (account_id, market_id, side) DO UPDATE SET
           contracts_micro = paper_positions.contracts_micro + EXCLUDED.contracts_micro,
           cost_basis_micro = paper_positions.cost_basis_micro + EXCLUDED.cost_basis_micro,
           status = 'open'
         RETURNING id`,
        [accountId, a.marketId, a.side, quote.contractsMicro, spend],
      )
    ).rows[0];
    await q.query(
      `INSERT INTO ledger_entries (account_id, kind, amount_micro, order_id, position_id) VALUES ($1,'buy',$2,$3,$4), ($1,'fee',$5,$3,$4)`,
      [accountId, -quote.costMicro, order.id, pos.id, -quote.feeMicro],
    );
    await q.query('UPDATE paper_accounts SET cash_micro = cash_micro - $2, fees_paid_micro = fees_paid_micro + $3 WHERE id = $1', [accountId, spend, quote.feeMicro]);
    return order.id;
  });
  return orderView(db, orderId);
}

export async function placePaperSell(
  deps: PaperDeps,
  a: { userId: string; positionId: string; contractsMicro?: bigint; idempotencyKey: string },
) {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const { db } = deps;
  const { rows } = await db.query<{ id: string; account_id: string; market_id: string; side: Side; contracts_micro: string; status: string; user_id: string }>(
    `SELECT p.*, a.user_id FROM paper_positions p JOIN paper_accounts a ON a.id = p.account_id WHERE p.id = $1`,
    [a.positionId],
  );
  const pos = rows[0];
  if (!pos || pos.user_id !== a.userId) throw new PaperError('position_not_found', 'Position not found.', 404);
  if (pos.status !== 'open') throw new PaperError('position_closed', 'This position is already closed.');
  const prior = await existingOrder(db, a.idempotencyKey, pos.account_id);
  if (prior) return prior;
  const held = big(pos.contracts_micro);
  const want = a.contractsMicro && a.contractsMicro < held ? a.contractsMicro : held;

  let quote: Quote;
  try {
    const s1 = await snapshot(deps, pos.market_id);
    assertTradable(s1.market, now());
    const q1 = sellQuote(s1, pos.side, want);
    await sleep(deps.keeperDelayMs ?? P.keeperDelayMs);
    const s2 = await snapshot(deps, pos.market_id);
    await upsertMarket(db, s2.market);
    assertTradable(s2.market, now());
    quote = worseSell(q1, sellQuote(s2, pos.side, want));
  } catch (e) {
    if (e instanceof FillRejected) {
      await rejectOrder(db, { accountId: pos.account_id, marketId: pos.market_id, side: pos.side, direction: 'sell', deposit: 0n, key: a.idempotencyKey, reason: e.reason }).catch(() => undefined);
      throw new PaperError(e.reason, fillMessages[e.reason]);
    }
    throw e;
  }

  const net = quote.costMicro - quote.feeMicro;
  const orderId = await db.tx(async (q) => {
    await q.query('SELECT id FROM paper_accounts WHERE id = $1 FOR UPDATE', [pos.account_id]);
    const cur = (await q.query<{ contracts_micro: string; cost_basis_micro: string; status: string }>('SELECT contracts_micro, cost_basis_micro, status FROM paper_positions WHERE id = $1 FOR UPDATE', [pos.id])).rows[0];
    const curC = big(cur.contracts_micro);
    if (cur.status !== 'open' || curC < quote.contractsMicro) throw new PaperError('position_changed', 'Position changed; try again.', 409);
    const basis = big(cur.cost_basis_micro);
    const basisSold = curC === quote.contractsMicro ? basis : (basis * quote.contractsMicro) / curC;
    const left = curC - quote.contractsMicro;
    const order = (
      await q.query<{ id: string }>(
        `INSERT INTO paper_orders (account_id, market_id, side, direction, contracts_micro, avg_price_micro, fee_micro, status, idempotency_key)
         VALUES ($1,$2,$3,'sell',$4,$5,$6,'filled',$7) RETURNING id`,
        [pos.account_id, pos.market_id, pos.side, quote.contractsMicro, quote.avgPriceMicro, quote.feeMicro, a.idempotencyKey],
      )
    ).rows[0];
    await q.query(
      `UPDATE paper_positions SET contracts_micro = $2, cost_basis_micro = cost_basis_micro - $3,
         realized_pnl_micro = realized_pnl_micro + $4, status = CASE WHEN $2::numeric = 0 THEN 'sold' ELSE 'open' END,
         settled_at = CASE WHEN $2::numeric = 0 THEN now() ELSE settled_at END WHERE id = $1`,
      [pos.id, left, basisSold, net - basisSold],
    );
    await q.query(
      `INSERT INTO ledger_entries (account_id, kind, amount_micro, order_id, position_id) VALUES ($1,'sell',$2,$3,$4), ($1,'fee',$5,$3,$4)`,
      [pos.account_id, quote.costMicro, order.id, pos.id, -quote.feeMicro],
    );
    await q.query('UPDATE paper_accounts SET cash_micro = cash_micro + $2, fees_paid_micro = fees_paid_micro + $3 WHERE id = $1', [pos.account_id, net, quote.feeMicro]);
    return order.id;
  });
  return orderView(db, orderId);
}

// ---------------- settlement ----------------

/** Settles every open paper position on markets that have resolved or been cancelled. Idempotent. */
export async function settleResolvedMarkets(db: Db): Promise<number> {
  const { rows } = await db.query<{ id: string; account_id: string; side: Side; contracts_micro: string; cost_basis_micro: string; m_status: string; result: 'yes' | 'no' | null }>(
    `SELECT p.id, p.account_id, p.side, p.contracts_micro, p.cost_basis_micro, m.status AS m_status, m.result
     FROM paper_positions p JOIN markets m ON m.market_id = p.market_id
     WHERE p.status = 'open' AND (m.status = 'cancelled' OR (m.status = 'closed' AND m.result IS NOT NULL))`,
  );
  let n = 0;
  for (const r of rows) {
    const out = settlePosition({ side: r.side, contractsMicro: big(r.contracts_micro), costBasisMicro: big(r.cost_basis_micro) }, { status: r.m_status, result: r.result });
    if (!out) continue;
    await db.tx(async (q) => {
      const locked = (await q.query<{ status: string; cost_basis_micro: string }>('SELECT status, cost_basis_micro FROM paper_positions WHERE id = $1 FOR UPDATE', [r.id])).rows[0];
      if (locked.status !== 'open') return;
      const basis = big(locked.cost_basis_micro);
      const credit = out.kind === 'won' ? out.payoutMicro : out.kind === 'refunded' ? out.refundMicro : 0n;
      await q.query(
        `UPDATE paper_positions SET status = $2, realized_pnl_micro = realized_pnl_micro + $3, settled_at = now() WHERE id = $1`,
        [r.id, out.kind, credit - basis],
      );
      if (credit > 0n) {
        await q.query(`INSERT INTO ledger_entries (account_id, kind, amount_micro, position_id) VALUES ($1, $2, $3, $4)`, [
          r.account_id, out.kind === 'won' ? 'payout' : 'refund', credit, r.id,
        ]);
        await q.query('UPDATE paper_accounts SET cash_micro = cash_micro + $2 WHERE id = $1', [r.account_id, credit]);
      }
      n++;
    });
  }
  return n;
}

// ---------------- read models ----------------

type PosRow = MarketRow & { id: string; side: Side; contracts_micro: string; cost_basis_micro: string; realized_pnl_micro: string; p_status: string; opened_at: string; settled_at: string | null };

function positionView(r: PosRow) {
  const contracts = big(r.contracts_micro);
  const bid = r.side === 'yes' ? r.sell_yes_micro : r.sell_no_micro;
  const value = r.p_status === 'open' ? markToBid(contracts, bid ? big(bid) : null) : 0n;
  const basis = big(r.cost_basis_micro);
  return {
    id: r.id,
    marketId: r.market_id,
    title: r.title,
    sideLabel: r.side_label,
    side: r.side,
    status: r.p_status,
    contractsMicro: contracts,
    costBasisMicro: basis,
    valueMicro: value,
    unrealizedPnlMicro: r.p_status === 'open' ? value - basis : 0n,
    realizedPnlMicro: big(r.realized_pnl_micro),
    closeTime: r.close_time ? new Date(r.close_time).toISOString() : null,
    marketStatus: r.status,
    result: r.result,
    openedAt: new Date(r.opened_at).toISOString(),
    settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null,
  };
}

export async function accountSummary(db: Db, userId: string) {
  const season = await activeSeason(db);
  const accountId = await ensureAccount(db, userId, season);
  const acct = (await db.query<{ cash_micro: string; fees_paid_micro: string }>('SELECT cash_micro, fees_paid_micro FROM paper_accounts WHERE id = $1', [accountId])).rows[0];
  const { rows } = await db.query<PosRow>(
    `SELECT m.*, p.id, p.side, p.contracts_micro, p.cost_basis_micro, p.realized_pnl_micro, p.status AS p_status, p.opened_at, p.settled_at
     FROM paper_positions p JOIN markets m ON m.market_id = p.market_id
     WHERE p.account_id = $1 ORDER BY (p.status = 'open') DESC, p.opened_at DESC LIMIT 100`,
    [accountId],
  );
  const positions = rows.map(positionView);
  const cash = big(acct.cash_micro);
  const openValue = positions.filter((p) => p.status === 'open').reduce((s, p) => s + p.valueMicro, 0n);
  const settled = positions.filter((p) => ['won', 'lost', 'sold'].includes(p.status));
  const rank = (
    await db.query<{ rank: number }>(
      `SELECT rank FROM equity_snapshots WHERE season_id = $1 AND user_id = $2 ORDER BY taken_at DESC LIMIT 1`,
      [season.id, userId],
    )
  ).rows[0]?.rank ?? null;
  return {
    season: { id: season.id, name: season.name, endsAt: new Date(season.ends_at).toISOString(), startingBalanceMicro: big(season.starting_balance_micro) },
    cashMicro: cash,
    equityMicro: cash + openValue,
    pnlMicro: cash + openValue - big(season.starting_balance_micro),
    feesPaidMicro: big(acct.fees_paid_micro),
    settledTrades: settled.length,
    wins: settled.filter((p) => p.realizedPnlMicro > 0n).length,
    rank,
    positions,
  };
}

/** Rebuilds the cash balance from the ledger. Used by tests and an ops check. */
export async function ledgerBalance(q: Queryable, accountId: string): Promise<bigint> {
  const r = (await q.query<{ s: string | null }>('SELECT COALESCE(SUM(amount_micro), 0)::text AS s FROM ledger_entries WHERE account_id = $1', [accountId])).rows[0];
  return big(r.s ?? '0');
}

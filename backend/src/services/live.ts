import { randomBytes } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { config } from '../config.js';
import { JupiterError, type JupiterClient, type OrderBuild } from '../jupiter/client.js';
import type { Db } from '../lib/db.js';
import { big } from '../lib/money.js';
import { countryBlocked } from '../lib/region.js';
import { TxRejected, checkSigned, checkSigners, decodeTx, messageB64, type Simulator } from './txguard.js';

export class LiveError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

export interface LiveDeps {
  db: Db;
  jup: Pick<JupiterClient, 'buildBuy' | 'buildSell' | 'execute' | 'positions' | 'market'>;
  sim: Simulator | null;
  enabled?: boolean;
}

interface UserRow {
  id: string;
  wallet_pubkey: string;
  age_confirmed_at: string | null;
  live_enabled_at: string | null;
  declared_country: string | null;
  daily_spend_limit_micro: string | null;
}

async function gate(deps: LiveDeps, userId: string, region: { liveAllowed: boolean }): Promise<UserRow> {
  if (!(deps.enabled ?? config.liveEnabled)) throw new LiveError('live_disabled', 'Live mode is switched off right now.', 503);
  if (!region.liveAllowed) throw new LiveError('region_blocked', 'Live mode is not available in your region.', 403);
  const u = (await deps.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
  if (!u?.age_confirmed_at) throw new LiveError('age_required', 'Confirm you are 18 or older to use live mode.', 403);
  if (!u.live_enabled_at || countryBlocked(u.declared_country)) throw new LiveError('live_not_enabled', 'Turn on live mode in your profile first.', 403);
  return u;
}

function mapJup(e: unknown): never {
  if (e instanceof JupiterError) {
    const known: Record<string, string> = {
      bisonfi_market_not_tradable: 'This round is closed.',
      no_route: 'No liquidity for this round right now.',
      bisonfi_position_too_small: 'Position is too small to sell.',
    };
    throw new LiveError(e.code ?? 'jupiter_error', known[e.code ?? ''] ?? e.message, e.status >= 500 ? 502 : 400);
  }
  if (e instanceof TxRejected) throw new LiveError('tx_rejected', e.message, 422);
  throw e;
}

async function storeBuild(deps: LiveDeps, u: UserRow, kind: 'buy' | 'sell', marketId: string, positionPubkey: string | null, deposit: bigint | null, build: OrderBuild, maxUsdcOut: bigint) {
  const owner = new PublicKey(u.wallet_pubkey);
  const tx = decodeTx(build.transaction);
  checkSigners(tx, owner);
  if (deps.sim) await deps.sim.check(tx, owner, maxUsdcOut);
  const buildId = randomBytes(16).toString('hex');
  const quote = {
    contractsMicro: build.order.contractsMicro,
    costMicro: build.order.orderCostMicro,
    feeMicro: build.order.feeMicro,
    payoutMicro: build.order.payoutMicro,
    executionModel: build.executionModel,
  };
  await deps.db.query(
    `INSERT INTO live_builds (build_id, user_id, kind, market_id, position_pubkey, deposit_micro, message_b64, context, quote, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(secs => $10))`,
    [buildId, u.id, kind, marketId, positionPubkey, deposit, messageB64(tx), JSON.stringify(build.context), JSON.stringify(quote, (_, v) => (typeof v === 'bigint' ? v.toString() : v)), config.live.buildTtlSec],
  );
  return { buildId, transaction: build.transaction, quote };
}

export async function buildLiveBuy(deps: LiveDeps, a: { userId: string; region: { liveAllowed: boolean }; marketId: string; isYes: boolean; depositMicro: bigint }) {
  const u = await gate(deps, a.userId, a.region);
  if (a.depositMicro < config.live.minOrderMicro || a.depositMicro > config.live.maxOrderMicro)
    throw new LiveError('bad_amount', 'Live orders must be between $5 and $250.');
  if (u.daily_spend_limit_micro !== null) {
    const spent = (await deps.db.query<{ s: string }>(
      `SELECT COALESCE(SUM(deposit_micro), 0)::text AS s FROM live_orders WHERE user_id = $1 AND kind = 'buy' AND status <> 'failed' AND created_at > now() - interval '24 hours'`,
      [u.id],
    )).rows[0].s;
    if (big(spent) + a.depositMicro > big(u.daily_spend_limit_micro))
      throw new LiveError('daily_limit', 'This would go over your 24-hour spend limit.');
  }
  try {
    const m = await deps.jup.market(a.marketId);
    if (!m || m.status !== 'open' || !m.tradable) throw new LiveError('market_closed', 'This round is not taking orders.');
    if (m.closeTime && m.closeTime.getTime() - Date.now() < config.paper.closeLockoutSec * 1000)
      throw new LiveError('round_locking', 'Orders close 60s before the round ends.');
    // Forecast: isYes is always true; the market ID picks UP or DOWN.
    const isYes = m.provider === 'bisonfi' ? true : a.isYes;
    const build = await deps.jup.buildBuy({ owner: u.wallet_pubkey, marketId: a.marketId, isYes, depositMicro: a.depositMicro });
    return await storeBuild(deps, u, 'buy', a.marketId, build.order.positionPubkey, a.depositMicro, build, a.depositMicro);
  } catch (e) {
    return mapJup(e);
  }
}

export async function buildLiveSell(deps: LiveDeps, a: { userId: string; region: { liveAllowed: boolean }; positionPubkey: string }) {
  const u = await gate(deps, a.userId, a.region);
  try {
    const owned = (await deps.jup.positions(u.wallet_pubkey)).find((p) => p.pubkey === a.positionPubkey);
    if (!owned) throw new LiveError('position_not_found', 'Position not found in your wallet.', 404);
    const build = await deps.jup.buildSell({ owner: u.wallet_pubkey, positionPubkey: a.positionPubkey });
    return await storeBuild(deps, u, 'sell', owned.marketId, a.positionPubkey, null, build, 0n);
  } catch (e) {
    return mapJup(e);
  }
}

export async function executeLive(deps: LiveDeps, a: { userId: string; region: { liveAllowed: boolean }; buildId: string; signedTransaction: string }) {
  const u = await gate(deps, a.userId, a.region);
  const b = await deps.db.tx(async (q) => {
    const row = (await q.query<{ build_id: string; user_id: string; kind: string; market_id: string; position_pubkey: string | null; deposit_micro: string | null; message_b64: string; context: unknown; expires: boolean; used_at: string | null }>(
      `SELECT *, expires_at < now() AS expires FROM live_builds WHERE build_id = $1 FOR UPDATE`, [a.buildId],
    )).rows[0];
    if (!row || row.user_id !== u.id) throw new LiveError('build_not_found', 'Order not found.', 404);
    if (row.used_at) throw new LiveError('build_used', 'This order was already submitted.', 409);
    if (row.expires) throw new LiveError('build_expired', 'Quote expired. Please try again.', 410);
    await q.query('UPDATE live_builds SET used_at = now() WHERE build_id = $1', [a.buildId]);
    return row;
  });
  try {
    checkSigned(a.signedTransaction, b.message_b64, new PublicKey(u.wallet_pubkey));
  } catch (e) {
    return mapJup(e);
  }
  const context = typeof b.context === 'string' ? JSON.parse(b.context) : (b.context as Record<string, unknown>);
  const orderId = (await deps.db.query<{ id: string }>(
    `INSERT INTO live_orders (build_id, user_id, kind, market_id, position_pubkey, deposit_micro, status) VALUES ($1,$2,$3,$4,$5,$6,'submitted') RETURNING id`,
    [b.build_id, u.id, b.kind, b.market_id, b.position_pubkey, b.deposit_micro],
  )).rows[0].id;
  let result: { ok: boolean; signature: string | null; error: string | null };
  try {
    result = await deps.jup.execute(a.signedTransaction, context);
  } catch (e) {
    result = { ok: false, signature: null, error: e instanceof Error ? e.message : 'execute failed' };
  }
  await deps.db.query('UPDATE live_orders SET status = $2, signature = $3, error = $4 WHERE id = $1', [orderId, result.ok ? 'success' : 'failed', result.signature, result.error]);
  if (!result.ok) throw new LiveError('execute_failed', result.error ?? 'Execution failed.', 502);
  return { signature: result.signature };
}

export async function livePositions(deps: LiveDeps, wallet: string) {
  const all = await deps.jup.positions(wallet);
  return all.filter((p) => p.marketId.startsWith('BISON-'));
}

export async function liveHistory(db: Db, userId: string) {
  const { rows } = await db.query<Record<string, string>>(
    `SELECT kind, market_id, deposit_micro, status, signature, error, created_at FROM live_orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId],
  );
  return rows.map((r) => ({
    kind: r.kind, marketId: r.market_id, depositMicro: r.deposit_micro ? big(r.deposit_micro) : null,
    status: r.status, signature: r.signature, error: r.error, createdAt: new Date(r.created_at).toISOString(),
  }));
}

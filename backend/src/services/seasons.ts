import { config } from '../config.js';
import type { Db } from '../lib/db.js';
import { big } from '../lib/money.js';
import { activeSeason, settleResolvedMarkets, type SeasonRow } from './paper.js';

/**
 * Values every account in the season at cash + open positions marked to the bid,
 * then writes a ranked snapshot. Ties break toward fewer fees, then earlier sign-up.
 */
export async function takeSnapshot(db: Db, season: SeasonRow, at = new Date()): Promise<number> {
  const { rows } = await db.query<{ user_id: string; equity: string; settled: string }>(
    `SELECT a.user_id,
            (a.cash_micro + COALESCE(SUM(CASE WHEN p.status = 'open'
               THEN floor(p.contracts_micro * COALESCE(CASE WHEN p.side = 'yes' THEN m.sell_yes_micro ELSE m.sell_no_micro END, 0) / 1000000)
               ELSE 0 END), 0))::numeric(39,0) AS equity,
            COUNT(*) FILTER (WHERE p.status IN ('won','lost','sold'))::text AS settled,
            a.fees_paid_micro, a.created_at
     FROM paper_accounts a
     LEFT JOIN paper_positions p ON p.account_id = a.id
     LEFT JOIN markets m ON m.market_id = p.market_id
     WHERE a.season_id = $1
     GROUP BY a.id
     ORDER BY 2 DESC, a.fees_paid_micro ASC, a.created_at ASC`,
    [season.id],
  );
  if (!rows.length) return 0;
  const sorted = rows.map((r) => ({ ...r, eq: big(r.equity) }));
  await db.tx(async (q) => {
    let rank = 0;
    for (const r of sorted) {
      rank++;
      await q.query(
        `INSERT INTO equity_snapshots (season_id, user_id, equity_micro, settled_trades, rank, taken_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT DO NOTHING`,
        [season.id, r.user_id, r.eq, Number(r.settled), rank, at.toISOString()],
      );
    }
  });
  return sorted.length;
}

export async function leaderboard(db: Db, userId?: string, limit = 50) {
  const season = await activeSeason(db);
  const latest = (await db.query<{ t: string | null }>('SELECT max(taken_at)::text AS t FROM equity_snapshots WHERE season_id = $1', [season.id])).rows[0].t;
  const start = big(season.starting_balance_micro);
  if (!latest) return { season: seasonView(season), takenAt: null, rows: [], me: null };
  type Row = { user_id: string; wallet_pubkey: string; display_name: string | null; equity_micro: string; settled_trades: number; rank: number; proven: boolean };
  const sel = `SELECT s.user_id, u.wallet_pubkey, u.display_name, s.equity_micro, s.settled_trades, s.rank,
                 EXISTS (SELECT 1 FROM badges b WHERE b.user_id = s.user_id AND b.kind = 'proven') AS proven
               FROM equity_snapshots s JOIN users u ON u.id = s.user_id
               WHERE s.season_id = $1 AND s.taken_at = $2`;
  const top = (await db.query<Row>(`${sel} ORDER BY s.rank LIMIT $3`, [season.id, latest, limit])).rows;
  const me = userId ? (await db.query<Row>(`${sel} AND s.user_id = $3`, [season.id, latest, userId])).rows[0] ?? null : null;
  const view = (r: Row) => ({
    rank: r.rank,
    name: r.display_name ?? `${r.wallet_pubkey.slice(0, 4)}…${r.wallet_pubkey.slice(-4)}`,
    equityMicro: big(r.equity_micro),
    pnlMicro: big(r.equity_micro) - start,
    settledTrades: Number(r.settled_trades),
    proven: r.proven,
    isMe: r.user_id === userId,
  });
  return { season: seasonView(season), takenAt: new Date(latest).toISOString(), rows: top.map(view), me: me ? view(me) : null };
}

function seasonView(s: SeasonRow) {
  return { id: s.id, name: s.name, startsAt: new Date(s.starts_at).toISOString(), endsAt: new Date(s.ends_at).toISOString(), startingBalanceMicro: big(s.starting_balance_micro) };
}

/**
 * Closes the active season when its time is up: settles what it can, takes the final
 * ranking, awards "proven" to anyone above their start with enough settled trades,
 * then opens the next season. Open positions on unresolved markets stay in the old
 * season's account and settle there later; they do not carry over.
 */
export async function rolloverIfDue(db: Db, now = new Date()): Promise<boolean> {
  const season = await activeSeason(db, now);
  if (new Date(season.ends_at).getTime() > now.getTime()) return false;
  await settleResolvedMarkets(db);
  await takeSnapshot(db, season, now);
  const start = big(season.starting_balance_micro);
  await db.tx(async (q) => {
    const finals = (
      await q.query<{ user_id: string; equity_micro: string; settled_trades: number }>(
        'SELECT user_id, equity_micro, settled_trades FROM equity_snapshots WHERE season_id = $1 AND taken_at = $2',
        [season.id, now.toISOString()],
      )
    ).rows;
    for (const f of finals) {
      if (big(f.equity_micro) > start && Number(f.settled_trades) >= config.paper.provenMinTrades) {
        await q.query(`INSERT INTO badges (user_id, season_id, kind) VALUES ($1,$2,'proven') ON CONFLICT DO NOTHING`, [f.user_id, season.id]);
      }
    }
    const top = finals.sort((a, b) => (big(b.equity_micro) > big(a.equity_micro) ? 1 : -1))[0];
    if (top && big(top.equity_micro) > start) {
      await q.query(`INSERT INTO badges (user_id, season_id, kind) VALUES ($1,$2,'champion') ON CONFLICT DO NOTHING`, [top.user_id, season.id]);
    }
    await q.query(`UPDATE seasons SET status = 'closed' WHERE id = $1`, [season.id]);
  });
  await activeSeason(db, now); // opens the next one
  return true;
}

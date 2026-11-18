import type { JupiterClient } from '../jupiter/client.js';
import type { Db } from '../lib/db.js';
import { upsertMarket } from '../services/markets.js';
import { activeSeason, settleResolvedMarkets } from '../services/paper.js';
import { rolloverIfDue, takeSnapshot } from '../services/seasons.js';

/** Pulls every Forecast round Jupiter lists (live and scheduled) into the cache. */
export async function syncForecastRounds(db: Db, jup: Pick<JupiterClient, 'allForecastMarkets'>): Promise<number> {
  const markets = await jup.allForecastMarkets();
  for (const m of markets) await upsertMarket(db, m);
  return markets.length;
}

/**
 * Markets that still have open paper positions but have dropped off the events list
 * (e.g. just closed) are refreshed one by one so they can settle.
 */
export async function refreshHeldMarkets(db: Db, jup: Pick<JupiterClient, 'market'>): Promise<number> {
  const { rows } = await db.query<{ market_id: string }>(
    `SELECT DISTINCT m.market_id FROM markets m JOIN paper_positions p ON p.market_id = m.market_id
     WHERE p.status = 'open' AND (m.status <> 'open' OR m.close_time < now() OR m.updated_at < now() - interval '30 seconds')
     LIMIT 25`,
  );
  let n = 0;
  for (const r of rows) {
    const m = await jup.market(r.market_id).catch(() => null);
    if (m) {
      await upsertMarket(db, m);
      n++;
    }
  }
  return n;
}

export async function settle(db: Db) {
  return settleResolvedMarkets(db);
}

export async function snapshot(db: Db) {
  return takeSnapshot(db, await activeSeason(db));
}

export async function rollover(db: Db) {
  return rolloverIfDue(db);
}

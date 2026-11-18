import type { Market } from '../jupiter/client.js';
import type { Queryable } from '../lib/db.js';
import { big } from '../lib/money.js';

export interface MarketRow {
  market_id: string;
  event_id: string;
  provider: string;
  title: string;
  side_label: string | null;
  tag: string | null;
  status: string;
  result: 'yes' | 'no' | null;
  tradable: boolean;
  open_time: Date | string | null;
  close_time: Date | string | null;
  buy_yes_micro: string | null;
  sell_yes_micro: string | null;
  buy_no_micro: string | null;
  sell_no_micro: string | null;
  updated_at: Date | string;
}

export async function upsertMarket(q: Queryable, m: Market): Promise<void> {
  await q.query(
    `INSERT INTO markets (market_id, event_id, provider, title, side_label, tag, status, result, tradable, open_time, close_time,
                          buy_yes_micro, sell_yes_micro, buy_no_micro, sell_no_micro, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
     ON CONFLICT (market_id) DO UPDATE SET
       status = EXCLUDED.status, result = EXCLUDED.result, tradable = EXCLUDED.tradable,
       open_time = COALESCE(EXCLUDED.open_time, markets.open_time), close_time = COALESCE(EXCLUDED.close_time, markets.close_time),
       buy_yes_micro = EXCLUDED.buy_yes_micro, sell_yes_micro = EXCLUDED.sell_yes_micro,
       buy_no_micro = EXCLUDED.buy_no_micro, sell_no_micro = EXCLUDED.sell_no_micro,
       title = EXCLUDED.title, tag = COALESCE(EXCLUDED.tag, markets.tag), updated_at = now()`,
    [
      m.marketId, m.eventId, m.provider, m.title, m.sideLabel, m.tag, m.status, m.result, m.tradable,
      m.openTime?.toISOString() ?? null, m.closeTime?.toISOString() ?? null,
      m.buyYes, m.sellYes, m.buyNo, m.sellNo,
    ],
  );
}

const optBig = (v: string | null) => (v === null ? null : big(v));
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

export function marketView(r: MarketRow) {
  return {
    marketId: r.market_id,
    eventId: r.event_id,
    title: r.title,
    side: r.side_label,
    status: r.status,
    result: r.result,
    tradable: r.tradable,
    openTime: iso(r.open_time),
    closeTime: iso(r.close_time),
    buyYesMicro: optBig(r.buy_yes_micro),
    sellYesMicro: optBig(r.sell_yes_micro),
    buyNoMicro: optBig(r.buy_no_micro),
    sellNoMicro: optBig(r.sell_no_micro),
  };
}

/** Current Forecast round (open now, earliest close) and the next scheduled one. */
export async function currentRounds(q: Queryable, now = new Date(), tag?: string) {
  const lookback = tag === '5m' ? '5 minutes' : '15 minutes';
  const tagFilter = tag ? ` AND tag = $2` : '';
  const params: unknown[] = [now.toISOString()];
  if (tag) params.push(tag);
  const { rows } = await q.query<MarketRow>(
    `SELECT * FROM markets WHERE provider = 'bisonfi' AND close_time > $1::timestamptz - interval '${lookback}'${tagFilter} ORDER BY close_time, side_label DESC`,
    params,
  );
  const byEvent = new Map<string, MarketRow[]>();
  for (const r of rows) byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), r]);
  const rounds = [...byEvent.entries()].map(([eventId, ms]) => ({
    eventId,
    openTime: iso(ms[0].open_time),
    closeTime: iso(ms[0].close_time),
    markets: ms.map(marketView),
  }));
  const t = now.getTime();
  const live = rounds.find((r) => r.openTime && r.closeTime && Date.parse(r.openTime) <= t && Date.parse(r.closeTime) > t) ?? null;
  const next = rounds.filter((r) => r.openTime && Date.parse(r.openTime) > t).sort((a, b) => Date.parse(a.openTime!) - Date.parse(b.openTime!))[0] ?? null;
  const recent = rounds.filter((r) => r.closeTime && Date.parse(r.closeTime) <= t).slice(-4);
  return { live, next, recent, serverTime: now.toISOString() };
}

/**
 * Run once against the real API before launch:  npm run probe  [optional: your wallet pubkey]
 * Checks that Jupiter's live responses parse, whether Forecast exposes an orderbook,
 * and (with a wallet) whether Jupiter's quoted fee matches our paper fee formula.
 * Read-only: it builds an order to read the quote but never signs or sends it.
 */
import { JupiterClient } from './jupiter/client.js';
import { tradingFeeMicro } from './engine/fees.js';
import { fmtUsd } from './lib/money.js';

const jup = new JupiterClient();
const owner = process.argv[2];

const markets = await jup.forecastMarkets();
console.log(`Forecast markets listed: ${markets.length}`);
for (const m of markets.slice(0, 6)) {
  console.log(`  ${m.marketId}  ${m.sideLabel}  ${m.status}${m.tradable ? ' tradable' : ''}  buy ${m.buyYes ?? '-'}  sell ${m.sellYes ?? '-'}  closes ${m.closeTime?.toISOString() ?? '?'}`);
}
const live = markets.find((m) => m.tradable && m.status === 'open');
if (!live) {
  console.log('No tradable round right now. Run again when one is open.');
  process.exit(0);
}
const book = await jup.orderbook(live.marketId);
console.log(book ? `Orderbook: ${book.yesBids.length} yes levels, ${book.noBids.length} no levels` : 'Orderbook: none for Forecast (paper fills use the quoted price + 1% slippage)');
console.log(`Trading active: ${await jup.tradingActive()}`);

if (owner) {
  const build = await jup.buildBuy({ owner, marketId: live.marketId, isYes: true, depositMicro: 10_000_000n });
  const c = build.order.contractsMicro ?? 0n;
  const avg = c > 0n && build.order.orderCostMicro ? (build.order.orderCostMicro * 1_000_000n) / c : 0n;
  console.log(`Quote for $10: ${c} micro-contracts, cost ${fmtUsd(build.order.orderCostMicro ?? 0n)}, model ${build.executionModel}`);
  console.log(`Fee: Jupiter ${fmtUsd(build.order.feeMicro ?? 0n)} vs our formula ${fmtUsd(tradingFeeMicro(c, avg))}`);
  console.log(`Context type: ${String(build.context.type)}`);
} else {
  console.log('Pass a wallet pubkey to also compare quoted fees with the paper fee formula.');
}

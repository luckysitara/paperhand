import { MICRO, ceilDiv } from '../lib/money.js';

const CENT = 10_000n;
const E18 = 10n ** 18n;

/**
 * Jupiter prediction trading fee: 0.07 x contracts x price x (1 - price), rounded UP to the cent.
 * Derived from Jupiter's published fee table (it matches every row); verify against
 * `estimatedTotalFeeUsd` on real builds before trusting it for live comparisons.
 *
 * contractsMicro: 1_000_000 = 1 contract. priceMicro: 1_000_000 = $1.
 */
export function tradingFeeMicro(contractsMicro: bigint, priceMicro: bigint): bigint {
  if (contractsMicro <= 0n || priceMicro <= 0n || priceMicro >= MICRO) return 0n;
  // fee_usd = 7/100 * (c/1e6) * (p/1e6) * ((1e6-p)/1e6); in cents: 7*c*p*(1e6-p) / 1e18
  const n = 7n * contractsMicro * priceMicro * (MICRO - priceMicro);
  return ceilDiv(n, E18) * CENT;
}

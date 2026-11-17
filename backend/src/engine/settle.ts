import { MICRO } from '../lib/money.js';
import type { Side } from './fill.js';

export type Outcome = { kind: 'won'; payoutMicro: bigint } | { kind: 'lost' } | { kind: 'refunded'; refundMicro: bigint };

/** A winning contract pays $1, so payout in micro-USD equals contracts in micro-contracts. No fee on settlement. */
export function settlePosition(
  pos: { side: Side; contractsMicro: bigint; costBasisMicro: bigint },
  market: { status: string; result: 'yes' | 'no' | null },
): Outcome | null {
  if (market.status === 'cancelled') return { kind: 'refunded', refundMicro: pos.costBasisMicro };
  if (market.status !== 'closed' || market.result === null) return null;
  return market.result === pos.side ? { kind: 'won', payoutMicro: pos.contractsMicro } : { kind: 'lost' };
}

/** Value an open position at the price you could actually exit at (the bid), never the mid. */
export function markToBid(contractsMicro: bigint, bidMicro: bigint | null): bigint {
  if (!bidMicro || bidMicro <= 0n) return 0n;
  return (contractsMicro * bidMicro) / MICRO;
}

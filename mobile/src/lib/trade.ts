import { api, newKey, type LiveBuild, type PaperOrder } from './api';
import type { Mode } from './theme';
import { signTransaction } from './wallet';

export type TradeResult = { mode: 'paper'; order: PaperOrder } | { mode: 'live'; signature: string | null };

/** Live trades: our server builds and checks the transaction, the wallet signs, the server relays. */
async function signAndExecute(wallet: string, build: LiveBuild) {
  const signed = await signTransaction(wallet, build.transaction);
  return api<{ signature: string | null }>('/live/execute', { body: { buildId: build.buildId, signedTransaction: signed } });
}

export async function buildLive(marketId: string, depositMicro: string) {
  return api<LiveBuild>('/live/orders', { body: { marketId, side: 'yes', depositMicro } });
}

export async function placeOrder(a: { mode: Mode; wallet: string; marketId: string; depositMicro: string; liveBuild?: LiveBuild }): Promise<TradeResult> {
  if (a.mode === 'paper') {
    const order = await api<PaperOrder>('/paper/orders', { body: { marketId: a.marketId, side: 'yes', depositMicro: a.depositMicro, idempotencyKey: newKey() } });
    return { mode: 'paper', order };
  }
  const build = a.liveBuild ?? (await buildLive(a.marketId, a.depositMicro));
  const r = await signAndExecute(a.wallet, build);
  return { mode: 'live', signature: r.signature };
}

export async function sellPaper(positionId: string) {
  return api<PaperOrder>(`/paper/positions/${positionId}/sell`, { body: { idempotencyKey: newKey() } });
}

export async function sellLive(wallet: string, positionPubkey: string) {
  const build = await api<LiveBuild>(`/live/positions/${positionPubkey}/sell`, { body: {} });
  return signAndExecute(wallet, build);
}

import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { JupiterClient, Market, OrderBuild } from '../src/jupiter/client.js';
import { migrate } from '../src/migrate.js';
import { upsertMarket } from '../src/services/markets.js';
import type { Simulator } from '../src/services/txguard.js';
import { createTestDb } from './pgliteDb.js';
import type { Db } from '../src/lib/db.js';

const C = (n: number) => BigInt(Math.round(n * 1e6));
const soon = (min: number) => new Date(Date.now() + min * 60_000);

function market(over: Partial<Market> = {}): Market {
  return {
    marketId: 'BISON-live-UP', eventId: 'ev-live', provider: 'bisonfi', title: 'BTC up', sideLabel: 'UP', status: 'open', result: null,
    tradable: true, openTime: soon(-5), closeTime: soon(10), buyYes: C(0.5), sellYes: C(0.48), buyNo: null, sellNo: null, ...over,
  };
}

function txFor(payer: PublicKey): string {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
    instructions: [SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64');
}

let db: Db;
let player: Keypair;
let builtFor: PublicKey | null;
let executed: string[];
let simCalls: bigint[];

function fakeJup(): JupiterClient {
  const build = (): OrderBuild => ({
    transaction: txFor(builtFor ?? player.publicKey),
    context: { type: 'bisonfi_swap', ownerPubkey: player.publicKey.toBase58() },
    executionModel: 'atomic_swap',
    requiredSigners: [player.publicKey.toBase58()],
    order: { positionPubkey: 'Pos1111111111111111111111111111111111111111', contractsMicro: C(19.6), orderCostMicro: C(9.8), feeMicro: C(0.18), payoutMicro: C(19.6), maxBuyPriceMicro: null, minSellPriceMicro: null },
  });
  return {
    market: async () => market(),
    orderbook: async () => null,
    tradingActive: async () => true,
    forecastMarkets: async () => [market()],
    buildBuy: async () => build(),
    buildSell: async () => build(),
    execute: async (signed: string) => {
      executed.push(signed);
      return { ok: true, signature: 'sig123', error: null };
    },
    positions: async () => [{ pubkey: 'Pos1111111111111111111111111111111111111111', marketId: 'BISON-live-UP', isYes: true, contractsMicro: C(19.6), costMicro: C(10), valueMicro: C(9.4), pnlAfterFeesMicro: C(-0.6), payoutMicro: C(19.6), claimable: false, title: 'BTC up' }],
  } as unknown as JupiterClient;
}

const sim: Simulator = { check: async (_tx, _o, max) => void simCalls.push(max) };
const NG = { 'cf-ipcountry': 'NG' };

async function setup(liveEnabled = true) {
  const app = buildApp({ db, jup: fakeJup(), sim, liveEnabled, keeperDelayMs: 0 });
  await app.ready();
  return app;
}

async function signIn(app: Awaited<ReturnType<typeof setup>>, kp = player) {
  const n = await app.inject({ method: 'POST', url: '/auth/nonce', payload: { wallet: kp.publicKey.toBase58() } });
  const { nonce, message } = n.json();
  const sig = nacl.sign.detached(new TextEncoder().encode(message), kp.secretKey);
  const v = await app.inject({ method: 'POST', url: '/auth/verify', payload: { wallet: kp.publicKey.toBase58(), nonce, signature: bs58.encode(sig) } });
  expect(v.statusCode).toBe(200);
  return { authorization: `Bearer ${v.json().token}` };
}

beforeEach(async () => {
  db = await createTestDb();
  await migrate(db);
  await upsertMarket(db, market());
  player = Keypair.generate();
  builtFor = null;
  executed = [];
  simCalls = [];
});

describe('sign-in', () => {
  it('accepts a real wallet signature once and rejects replays and forgeries', async () => {
    const app = await setup();
    const n = (await app.inject({ method: 'POST', url: '/auth/nonce', payload: { wallet: player.publicKey.toBase58() } })).json();
    const forged = nacl.sign.detached(new TextEncoder().encode(n.message), Keypair.generate().secretKey);
    const bad = await app.inject({ method: 'POST', url: '/auth/verify', payload: { wallet: player.publicKey.toBase58(), nonce: n.nonce, signature: bs58.encode(forged) } });
    expect(bad.statusCode).toBe(401);
    const good = nacl.sign.detached(new TextEncoder().encode(n.message), player.secretKey);
    const ok = await app.inject({ method: 'POST', url: '/auth/verify', payload: { wallet: player.publicKey.toBase58(), nonce: n.nonce, signature: Buffer.from(good).toString('base64') } });
    expect(ok.statusCode).toBe(200);
    const replay = await app.inject({ method: 'POST', url: '/auth/verify', payload: { wallet: player.publicKey.toBase58(), nonce: n.nonce, signature: bs58.encode(good) } });
    expect(replay.statusCode).toBe(401);
  });

  it('rejects tampered session tokens', async () => {
    const app = await setup();
    const h = await signIn(app);
    const t = h.authorization.slice(-3) === 'AAA' ? 'BBB' : 'AAA';
    const r = await app.inject({ method: 'GET', url: '/me', headers: { authorization: h.authorization.slice(0, -3) + t } });
    expect(r.statusCode).toBe(401);
  });
});

describe('paper over HTTP', () => {
  it('places an order and returns money as strings', async () => {
    const app = await setup();
    const h = await signIn(app);
    const r = await app.inject({ method: 'POST', url: '/paper/orders', headers: h, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000', idempotencyKey: 'order-0001' } });
    expect(r.statusCode).toBe(200);
    expect(typeof r.json().contractsMicro).toBe('string');
    const acct = (await app.inject({ method: 'GET', url: '/paper/account', headers: h })).json();
    expect(acct.positions).toHaveLength(1);
    const rounds = (await app.inject({ method: 'GET', url: '/rounds/current' })).json();
    expect(rounds.live.eventId).toBe('ev-live');
  });
});

describe('live mode gates', () => {
  async function enabled(app: Awaited<ReturnType<typeof setup>>) {
    const h = await signIn(app);
    expect((await app.inject({ method: 'PATCH', url: '/me', headers: h, payload: { ageConfirmed: true } })).statusCode).toBe(200);
    const r = await app.inject({ method: 'POST', url: '/me/live', headers: { ...h, ...NG }, payload: { enable: true, declaredCountry: 'NG', acceptRisk: true } });
    expect(r.statusCode).toBe(200);
    return h;
  }

  it('blocks US and unknown regions, and requires age + opt-in', async () => {
    const app = await setup();
    const h = await signIn(app);
    const body = { marketId: 'BISON-live-UP', depositMicro: '10000000' };
    expect((await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: body })).json().code).toBe('age_required');
    await app.inject({ method: 'PATCH', url: '/me', headers: h, payload: { ageConfirmed: true } });
    expect((await app.inject({ method: 'POST', url: '/me/live', headers: { ...h, 'cf-ipcountry': 'US' }, payload: { enable: true, declaredCountry: 'NG', acceptRisk: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/me/live', headers: { ...h, ...NG }, payload: { enable: true, declaredCountry: 'KR', acceptRisk: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: body })).json().code).toBe('live_not_enabled');
    await app.inject({ method: 'POST', url: '/me/live', headers: { ...h, ...NG }, payload: { enable: true, declaredCountry: 'NG', acceptRisk: true } });
    expect((await app.inject({ method: 'POST', url: '/live/orders', headers: h, payload: body })).json().code).toBe('region_blocked');
    expect((await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, 'cf-ipcountry': 'US' }, payload: body })).json().code).toBe('region_blocked');
  });

  it('kill switch turns live off', async () => {
    const app = await setup(false);
    const h = await enabled(app);
    const r = await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } });
    expect(r.statusCode).toBe(503);
  });

  it('builds, checks, and relays only the exact transaction the player signed', async () => {
    const app = await setup();
    const h = await enabled(app);
    const built = await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } });
    expect(built.statusCode).toBe(200);
    const { buildId, transaction, quote } = built.json();
    expect(quote.feeMicro).toBe('180000');
    expect(simCalls).toEqual([C(10)]);

    // A different transaction signed by the player is refused.
    const other = VersionedTransaction.deserialize(Buffer.from(txFor(player.publicKey), 'base64'));
    other.message.recentBlockhash = bs58.encode(Buffer.alloc(32, 9));
    other.sign([player]);
    const swapped = await app.inject({ method: 'POST', url: '/live/execute', headers: { ...h, ...NG }, payload: { buildId, signedTransaction: Buffer.from(other.serialize()).toString('base64') } });
    expect(swapped.json().code).toBe('tx_rejected');
    expect(executed).toHaveLength(0);

    // Build is single-use, so the honest retry needs a fresh quote.
    const b2 = (await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } })).json();
    const tx = VersionedTransaction.deserialize(Buffer.from(b2.transaction, 'base64'));
    tx.sign([player]);
    const ok = await app.inject({ method: 'POST', url: '/live/execute', headers: { ...h, ...NG }, payload: { buildId: b2.buildId, signedTransaction: Buffer.from(tx.serialize()).toString('base64') } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().signature).toBe('sig123');
    const again = await app.inject({ method: 'POST', url: '/live/execute', headers: { ...h, ...NG }, payload: { buildId: b2.buildId, signedTransaction: Buffer.from(tx.serialize()).toString('base64') } });
    expect(again.json().code).toBe('build_used');
    expect(executed).toHaveLength(1);
    void transaction;
  });

  it('refuses a transaction whose fee payer is not the player', async () => {
    const app = await setup();
    const h = await enabled(app);
    builtFor = Keypair.generate().publicKey;
    const r = await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } });
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe('tx_rejected');
  });

  it('enforces the daily spend limit', async () => {
    const app = await setup();
    const h = await enabled(app);
    await app.inject({ method: 'PATCH', url: '/me', headers: h, payload: { dailySpendLimitMicro: '15000000' } });
    const b = (await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } })).json();
    const tx = VersionedTransaction.deserialize(Buffer.from(b.transaction, 'base64'));
    tx.sign([player]);
    await app.inject({ method: 'POST', url: '/live/execute', headers: { ...h, ...NG }, payload: { buildId: b.buildId, signedTransaction: Buffer.from(tx.serialize()).toString('base64') } });
    const second = await app.inject({ method: 'POST', url: '/live/orders', headers: { ...h, ...NG }, payload: { marketId: 'BISON-live-UP', depositMicro: '10000000' } });
    expect(second.json().code).toBe('daily_limit');
  });
});

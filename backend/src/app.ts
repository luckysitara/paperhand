import cors from '@fastify/cors';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.js';
import type { JupiterClient } from './jupiter/client.js';
import { isWallet, issueNonce, readSession, signSession, verifyLogin, type Session } from './lib/auth.js';
import type { Db } from './lib/db.js';
import { RateLimiter } from './lib/ratelimit.js';
import { countryBlocked, regionFromHeaders } from './lib/region.js';
import { LiveError, buildLiveBuy, buildLiveSell, executeLive, liveHistory, livePositions, type LiveDeps } from './services/live.js';
import { currentRounds } from './services/markets.js';
import { getTicks } from './services/pricefeed.js';
import { PaperError, accountSummary, placePaperBuy, placePaperSell } from './services/paper.js';
import { leaderboard } from './services/seasons.js';
import type { Simulator } from './services/txguard.js';

export interface AppDeps {
  db: Db;
  jup: JupiterClient;
  sim: Simulator | null;
  liveEnabled?: boolean;
  keeperDelayMs?: number;
}

const micro = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
const idem = z.string().min(8).max(100);

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization'] }, trustProxy: true, bodyLimit: 256 * 1024 });

  // Money is bigint everywhere; send it as strings.
  app.setReplySerializer((payload) => JSON.stringify(payload, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));

  app.register(cors, { origin: false });

  const general = new RateLimiter(120, 60_000);
  const orders = new RateLimiter(20, 60_000);
  const login = new RateLimiter(10, 60_000);

  app.decorateRequest('session', null);
  app.addHook('onRequest', async (req, reply) => {
    const auth = req.headers.authorization;
    req.session = readSession(auth?.startsWith('Bearer ') ? auth.slice(7) : undefined);
    const key = req.session?.wallet ?? req.ip;
    if (!general.allow(key)) return reply.code(429).send({ code: 'rate_limited', message: 'Too many requests.' });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof PaperError || err instanceof LiveError) return reply.code(err.status).send({ code: err.code, message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ code: 'bad_request', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ code: 'bad_request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ code: 'internal', message: 'Something went wrong.' });
  });

  const need = (req: FastifyRequest, reply: FastifyReply): Session | null => {
    if (!req.session) {
      void reply.code(401).send({ code: 'unauthorized', message: 'Sign in first.' });
      return null;
    }
    return req.session;
  };
  const orderLimit = (s: Session, reply: FastifyReply) => {
    if (orders.allow(s.wallet)) return true;
    void reply.code(429).send({ code: 'rate_limited', message: 'Slow down a little.' });
    return false;
  };

  const liveDeps = (): LiveDeps => ({ db: deps.db, jup: deps.jup, sim: deps.sim, enabled: deps.liveEnabled });

  // ---------- public ----------
  app.get('/health', async () => ({ ok: true }));

  app.get('/config', async (req) => {
    const region = regionFromHeaders(req.headers);
    return {
      liveEnabled: deps.liveEnabled ?? config.liveEnabled,
      region,
      orderMinMicro: config.paper.minOrderMicro,
      orderMaxMicro: config.paper.maxOrderMicro,
      closeLockoutSec: config.paper.closeLockoutSec,
      provenMinTrades: config.paper.provenMinTrades,
    };
  });

  app.get('/btc/klines', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const hours = q.hours === '4' || q.hours === '24' ? Number(q.hours) : 1;
    const url = `https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=${hours / 24}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { prices: [] };
    const data = (await res.json()) as { prices: [number, number][] };
    return { prices: data.prices.map(([t, p]) => ({ t, p: Math.round(p * 100) / 100 })) };
  });

  app.get('/btc/ticks', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const from = q.from ? Number(q.from) : undefined;
    const to = q.to ? Number(q.to) : undefined;
    return { prices: getTicks(from, to) };
  });

  app.get('/rounds/current', async (req) => {
    const tag = req.query && typeof (req.query as Record<string, unknown>).tag === 'string' ? (req.query as Record<string, string>).tag : undefined;
    const validTag = tag === '5m' || tag === '15m' ? tag : undefined;
    return currentRounds(deps.db, new Date(), validTag);
  });

  app.get('/leaderboard', async (req) => leaderboard(deps.db, req.session?.userId));

  // ---------- auth ----------
  app.post('/auth/nonce', async (req, reply) => {
    if (!login.allow(req.ip)) return reply.code(429).send({ code: 'rate_limited', message: 'Too many attempts.' });
    const { wallet } = z.object({ wallet: z.string() }).parse(req.body);
    if (!isWallet(wallet)) return reply.code(400).send({ code: 'bad_wallet', message: 'Not a valid Solana address.' });
    return issueNonce(deps.db, wallet, process.env.SIWS_DOMAIN ?? 'paperhands.app');
  });

  app.post('/auth/verify', async (req, reply) => {
    const b = z.object({ wallet: z.string(), nonce: z.string(), signature: z.string() }).parse(req.body);
    const s = await verifyLogin(deps.db, b.wallet, b.nonce, b.signature);
    if (!s) return reply.code(401).send({ code: 'bad_signature', message: 'Sign-in failed. Please try again.' });
    return { token: signSession(s), wallet: s.wallet };
  });

  // ---------- profile ----------
  app.get('/me', async (req, reply) => {
    const s = need(req, reply);
    if (!s) return;
    const u = (await deps.db.query<Record<string, string | null>>('SELECT * FROM users WHERE id = $1', [s.userId])).rows[0];
    const badges = (await deps.db.query<{ kind: string; season_id: string; awarded_at: string }>('SELECT kind, season_id, awarded_at FROM badges WHERE user_id = $1 ORDER BY awarded_at DESC', [s.userId])).rows;
    return {
      wallet: s.wallet,
      displayName: u.display_name,
      ageConfirmed: !!u.age_confirmed_at,
      liveEnabled: !!u.live_enabled_at,
      declaredCountry: u.declared_country,
      dailySpendLimitMicro: u.daily_spend_limit_micro,
      region: regionFromHeaders(req.headers),
      badges: badges.map((b) => ({ kind: b.kind, seasonId: b.season_id, awardedAt: new Date(b.awarded_at).toISOString() })),
    };
  });

  app.patch('/me', async (req, reply) => {
    const s = need(req, reply);
    if (!s) return;
    const b = z
      .object({
        displayName: z.string().trim().min(2).max(20).regex(/^[\w .-]+$/).nullable().optional(),
        ageConfirmed: z.literal(true).optional(),
        dailySpendLimitMicro: micro.nullable().optional(),
      })
      .parse(req.body);
    if (b.displayName !== undefined) await deps.db.query('UPDATE users SET display_name = $2 WHERE id = $1', [s.userId, b.displayName]);
    if (b.ageConfirmed) await deps.db.query('UPDATE users SET age_confirmed_at = COALESCE(age_confirmed_at, now()) WHERE id = $1', [s.userId]);
    if (b.dailySpendLimitMicro !== undefined) await deps.db.query('UPDATE users SET daily_spend_limit_micro = $2 WHERE id = $1', [s.userId, b.dailySpendLimitMicro]);
    return { ok: true };
  });

  app.post('/me/live', async (req, reply) => {
    const s = need(req, reply);
    if (!s) return;
    const b = z.object({ enable: z.boolean(), declaredCountry: z.string().length(2).optional(), acceptRisk: z.boolean().optional() }).parse(req.body);
    if (!b.enable) {
      await deps.db.query('UPDATE users SET live_enabled_at = NULL WHERE id = $1', [s.userId]);
      return { liveEnabled: false };
    }
    const u = (await deps.db.query<{ age_confirmed_at: string | null }>('SELECT age_confirmed_at FROM users WHERE id = $1', [s.userId])).rows[0];
    if (!u.age_confirmed_at) return reply.code(403).send({ code: 'age_required', message: 'Confirm you are 18 or older first.' });
    if (!b.acceptRisk) return reply.code(400).send({ code: 'risk_required', message: 'Accept the risk notice to continue.' });
    const country = b.declaredCountry?.toUpperCase();
    if (countryBlocked(country) || !regionFromHeaders(req.headers).liveAllowed)
      return reply.code(403).send({ code: 'region_blocked', message: 'Live mode is not available in your region.' });
    await deps.db.query('UPDATE users SET live_enabled_at = now(), declared_country = $2 WHERE id = $1', [s.userId, country]);
    return { liveEnabled: true };
  });

  // ---------- paper ----------
  app.get('/paper/account', async (req, reply) => {
    const s = need(req, reply);
    if (!s) return;
    return accountSummary(deps.db, s.userId);
  });

  app.post('/paper/orders', async (req, reply) => {
    const s = need(req, reply);
    if (!s || !orderLimit(s, reply)) return;
    const b = z.object({ marketId: z.string().min(1).max(200), side: z.enum(['yes', 'no']).default('yes'), depositMicro: micro, idempotencyKey: idem }).parse(req.body);
    return placePaperBuy({ db: deps.db, jup: deps.jup, keeperDelayMs: deps.keeperDelayMs }, { userId: s.userId, marketId: b.marketId, side: b.side, depositMicro: b.depositMicro, idempotencyKey: `${s.userId}:${b.idempotencyKey}` });
  });

  app.post('/paper/positions/:id/sell', async (req, reply) => {
    const s = need(req, reply);
    if (!s || !orderLimit(s, reply)) return;
    const { id } = z.object({ id: z.string().regex(/^\d+$/) }).parse(req.params);
    const b = z.object({ contractsMicro: micro.optional(), idempotencyKey: idem }).parse(req.body);
    return placePaperSell({ db: deps.db, jup: deps.jup, keeperDelayMs: deps.keeperDelayMs }, { userId: s.userId, positionId: id, contractsMicro: b.contractsMicro, idempotencyKey: `${s.userId}:${b.idempotencyKey}` });
  });

  // ---------- live ----------
  app.post('/live/orders', async (req, reply) => {
    const s = need(req, reply);
    if (!s || !orderLimit(s, reply)) return;
    const b = z.object({ marketId: z.string().min(1).max(200), side: z.enum(['yes', 'no']).default('yes'), depositMicro: micro }).parse(req.body);
    return buildLiveBuy(liveDeps(), { userId: s.userId, region: regionFromHeaders(req.headers), marketId: b.marketId, isYes: b.side === 'yes', depositMicro: b.depositMicro });
  });

  app.post('/live/positions/:pubkey/sell', async (req, reply) => {
    const s = need(req, reply);
    if (!s || !orderLimit(s, reply)) return;
    const { pubkey } = z.object({ pubkey: z.string().min(32).max(44) }).parse(req.params);
    return buildLiveSell(liveDeps(), { userId: s.userId, region: regionFromHeaders(req.headers), positionPubkey: pubkey });
  });

  app.post('/live/execute', async (req, reply) => {
    const s = need(req, reply);
    if (!s || !orderLimit(s, reply)) return;
    const b = z.object({ buildId: z.string().regex(/^[0-9a-f]{32}$/), signedTransaction: z.string().min(100).max(4000) }).parse(req.body);
    return executeLive(liveDeps(), { userId: s.userId, region: regionFromHeaders(req.headers), buildId: b.buildId, signedTransaction: b.signedTransaction });
  });

  app.get('/live/positions', async (req, reply) => {
    const s = need(req, reply);
    if (!s) return;
    if (!regionFromHeaders(req.headers).liveAllowed) return { positions: [], history: [] };
    const [positions, history] = await Promise.all([livePositions(liveDeps(), s.wallet).catch(() => []), liveHistory(deps.db, s.userId)]);
    return { positions, history };
  });

  return app;
}

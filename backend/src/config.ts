import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Load backend/.env for local runs. Values already in the environment win.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env var ${name}`);
  return v;
}

export const config = {
  port: Number(env('PORT', '8080')),
  databaseUrl: env('DATABASE_URL', 'postgres://localhost:5432/paperhands'),
  jupiterBaseUrl: env('JUPITER_PREDICTION_URL', 'https://api.jup.ag/prediction/v1'),
  jupiterApiKey: process.env.JUPITER_API_KEY ?? '',
  /** Requests per second allowed against Jupiter for this key tier. Keyless is 0.5. */
  jupiterRps: Number(env('JUPITER_RPS', process.env.JUPITER_API_KEY ? '5' : '0.5')),
  solanaRpcUrl: env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
  /** HMAC secret for session tokens. Must be long and random in production. */
  sessionSecret: env('SESSION_SECRET', 'dev-only-change-me-dev-only-change-me'),
  /** Header set by your edge/CDN with the client's ISO country code (e.g. Cloudflare's CF-IPCountry). */
  countryHeader: env('COUNTRY_HEADER', 'cf-ipcountry').toLowerCase(),
  blockedCountries: env('BLOCKED_COUNTRIES', 'US,KR').split(',').map((s) => s.trim().toUpperCase()),
  /** Kill switch for real-money trading. */
  liveEnabled: env('LIVE_ENABLED', 'false') === 'true',
  usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  paper: {
    startingBalanceMicro: BigInt(env('PAPER_START_MICRO', '10000000000')), // 10,000 USDC
    seasonDays: Number(env('SEASON_DAYS', '14')),
    minOrderMicro: 5_000_000n,
    maxOrderMicro: 250_000_000n,
    closeLockoutSec: 60,
    keeperDelayMs: Number(env('PAPER_KEEPER_DELAY_MS', '2000')),
    maxSlippageBps: 500n,
    fallbackSlippageBps: 100n,
    provenMinTrades: 20,
  },
  live: {
    minOrderMicro: 5_000_000n,
    maxOrderMicro: 250_000_000n,
    buildTtlSec: 60,
  },
} as const;

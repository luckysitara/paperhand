import Constants from 'expo-constants';
import type { Micro } from './money';

export const API_URL: string =
  process.env.EXPO_PUBLIC_API_URL ?? (Constants.expoConfig?.extra?.apiUrl as string | undefined) ?? 'http://10.0.2.2:8080';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

let token: string | null = null;
let onUnauthorized: (() => void) | null = null;
export function setToken(t: string | null) {
  token = t;
}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers: {
        accept: 'application/json',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline', 'Can’t reach Paperhands. Check your connection and try again.');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized?.();
    throw new ApiError(res.status, String(data.code ?? 'error'), String(data.message ?? 'Something went wrong.'));
  }
  return data as T;
}

// ---------- response types ----------

export interface MarketView {
  marketId: string;
  eventId: string;
  title: string;
  side: 'UP' | 'DOWN' | null;
  status: string;
  result: 'yes' | 'no' | null;
  tradable: boolean;
  openTime: string | null;
  closeTime: string | null;
  buyYesMicro: Micro | null;
  sellYesMicro: Micro | null;
}
export interface Round {
  eventId: string;
  openTime: string | null;
  closeTime: string | null;
  markets: MarketView[];
}
export interface Rounds {
  live: Round | null;
  next: Round | null;
  recent: Round[];
  serverTime: string;
}
export interface AppConfig {
  liveEnabled: boolean;
  region: { country: string | null; liveAllowed: boolean };
  orderMinMicro: Micro;
  orderMaxMicro: Micro;
  closeLockoutSec: number;
  provenMinTrades: number;
}
export interface PaperPosition {
  id: string;
  marketId: string;
  title: string;
  sideLabel: 'UP' | 'DOWN' | null;
  side: 'yes' | 'no';
  status: 'open' | 'won' | 'lost' | 'sold' | 'refunded';
  contractsMicro: Micro;
  costBasisMicro: Micro;
  valueMicro: Micro;
  unrealizedPnlMicro: Micro;
  realizedPnlMicro: Micro;
  closeTime: string | null;
  marketStatus: string;
  openedAt: string;
}
export interface PaperAccount {
  season: { id: string; name: string; endsAt: string; startingBalanceMicro: Micro };
  cashMicro: Micro;
  equityMicro: Micro;
  pnlMicro: Micro;
  feesPaidMicro: Micro;
  settledTrades: number;
  wins: number;
  rank: number | null;
  positions: PaperPosition[];
}
export interface PaperOrder {
  id: string;
  contractsMicro: Micro;
  avgPriceMicro: Micro;
  feeMicro: Micro;
}
export interface LivePosition {
  pubkey: string;
  marketId: string;
  contractsMicro: Micro;
  costMicro: Micro;
  valueMicro: Micro | null;
  pnlAfterFeesMicro: Micro | null;
  payoutMicro: Micro;
  title: string;
}
export interface LiveHistory {
  kind: 'buy' | 'sell';
  marketId: string;
  depositMicro: Micro | null;
  status: string;
  signature: string | null;
  error: string | null;
  createdAt: string;
}
export interface LiveBuild {
  buildId: string;
  transaction: string;
  quote: { contractsMicro: Micro | null; costMicro: Micro | null; feeMicro: Micro | null; payoutMicro: Micro | null };
}
export interface Me {
  wallet: string;
  displayName: string | null;
  ageConfirmed: boolean;
  liveEnabled: boolean;
  declaredCountry: string | null;
  dailySpendLimitMicro: Micro | null;
  region: { country: string | null; liveAllowed: boolean };
  badges: { kind: string; seasonId: string; awardedAt: string }[];
}
export interface LeaderRow {
  rank: number;
  name: string;
  equityMicro: Micro;
  pnlMicro: Micro;
  settledTrades: number;
  proven: boolean;
  isMe: boolean;
}
export interface Leaderboard {
  season: { name: string; endsAt: string; startingBalanceMicro: Micro };
  takenAt: string | null;
  rows: LeaderRow[];
  me: LeaderRow | null;
}

export const newKey = () => {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

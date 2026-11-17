import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { PublicKey } from '@solana/web3.js';
import { config } from '../config.js';
import type { Db } from './db.js';

const b64url = (b: Buffer) => b.toString('base64url');
const NONCE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 7 * 86_400_000;

export interface Session {
  userId: string;
  wallet: string;
}

export function isWallet(s: string): boolean {
  try {
    return PublicKey.isOnCurve(new PublicKey(s).toBytes()) && new PublicKey(s).toBase58() === s;
  } catch {
    return false;
  }
}

/** Sign-In With Solana style message. The exact text is stored so verification needs no reconstruction. */
export async function issueNonce(db: Db, wallet: string, domain: string, now = new Date()) {
  const nonce = b64url(randomBytes(18));
  const exp = new Date(now.getTime() + NONCE_TTL_MS);
  const message = [
    `${domain} wants you to sign in with your Solana account:`,
    wallet,
    '',
    'Sign in to Paperhands. This request will not trigger a transaction or cost any fees.',
    '',
    `Nonce: ${nonce}`,
    `Issued At: ${now.toISOString()}`,
    `Expiration Time: ${exp.toISOString()}`,
  ].join('\n');
  await db.query('INSERT INTO auth_nonces (nonce, wallet_pubkey, message, expires_at) VALUES ($1,$2,$3,$4)', [nonce, wallet, message, exp.toISOString()]);
  return { nonce, message };
}

function decodeSig(sig: string): Uint8Array | null {
  try {
    const b = /^[1-9A-HJ-NP-Za-km-z]+$/.test(sig) && sig.length >= 80 && sig.length <= 90 ? bs58.decode(sig) : Buffer.from(sig, 'base64');
    return b.length === 64 ? new Uint8Array(b) : null;
  } catch {
    return null;
  }
}

export async function verifyLogin(db: Db, wallet: string, nonce: string, signature: string, now = new Date()): Promise<Session | null> {
  return db.tx(async (q) => {
    const row = (await q.query<{ message: string; wallet_pubkey: string; expires_at: string; used_at: string | null }>(
      'SELECT message, wallet_pubkey, expires_at, used_at FROM auth_nonces WHERE nonce = $1 FOR UPDATE', [nonce],
    )).rows[0];
    if (!row || row.used_at || row.wallet_pubkey !== wallet || new Date(row.expires_at) < now) return null;
    const sig = decodeSig(signature);
    if (!sig) return null;
    const ok = nacl.sign.detached.verify(new TextEncoder().encode(row.message), sig, new PublicKey(wallet).toBytes());
    if (!ok) return null;
    await q.query('UPDATE auth_nonces SET used_at = now() WHERE nonce = $1', [nonce]);
    const user = (await q.query<{ id: string }>(
      `INSERT INTO users (wallet_pubkey) VALUES ($1) ON CONFLICT (wallet_pubkey) DO UPDATE SET wallet_pubkey = EXCLUDED.wallet_pubkey RETURNING id`, [wallet],
    )).rows[0];
    return { userId: user.id, wallet };
  });
}

function mac(payload: string) {
  return createHmac('sha256', config.sessionSecret).update(payload).digest();
}

export function signSession(s: Session, now = Date.now()): string {
  const payload = b64url(Buffer.from(JSON.stringify({ u: s.userId, w: s.wallet, e: now + SESSION_TTL_MS })));
  return `${payload}.${b64url(mac(payload))}`;
}

export function readSession(token: string | undefined, now = Date.now()): Session | null {
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = mac(payload);
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u: string; w: string; e: number };
    if (typeof p.e !== 'number' || p.e < now) return null;
    return { userId: String(p.u), wallet: String(p.w) };
  } catch {
    return null;
  }
}

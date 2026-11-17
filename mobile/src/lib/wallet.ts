import { transact, type Web3MobileWallet } from '@solana-mobile/mobile-wallet-adapter-protocol-web3js';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import * as SecureStore from 'expo-secure-store';
import { api } from './api';

const APP_IDENTITY = { name: 'Paperhands', uri: 'https://paperhands.app', icon: 'favicon.png' };
const CHAIN = 'solana:mainnet';
const AUTH_KEY = 'mwa_auth_token';

export class WalletError extends Error {}

/** Wallet apps return MWA errors with varied shapes; turn the common ones into plain words. */
function friendly(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  if (/ERROR_WALLET_NOT_FOUND|no.*wallet|not found/i.test(msg)) throw new WalletError('No Solana wallet app found. Install Phantom, Solflare or Seed Vault and try again.');
  if (/declined|reject|cancel|ERROR_AUTHORIZATION_FAILED|USER_DECLINED/i.test(msg)) throw new WalletError('Request cancelled in your wallet.');
  throw new WalletError(msg);
}

async function authorize(wallet: Web3MobileWallet) {
  const stored = await SecureStore.getItemAsync(AUTH_KEY);
  const auth = await wallet
    .authorize({ chain: CHAIN, identity: APP_IDENTITY, auth_token: stored ?? undefined })
    .catch(() => wallet.authorize({ chain: CHAIN, identity: APP_IDENTITY }));
  await SecureStore.setItemAsync(AUTH_KEY, auth.auth_token);
  const raw = auth.accounts[0]?.address;
  if (!raw) throw new WalletError('Your wallet did not share an account.');
  return { address: raw, pubkey: new PublicKey(Buffer.from(raw, 'base64')) };
}

/**
 * One wallet session: connect, fetch a sign-in message from our server, sign it.
 * Signing a message costs nothing and proves the player owns the wallet.
 */
export async function signInWithWallet(): Promise<{ token: string; wallet: string }> {
  try {
    return await transact(async (wallet) => {
      const { address, pubkey } = await authorize(wallet);
      const owner = pubkey.toBase58();
      const { nonce, message } = await api<{ nonce: string; message: string }>('/auth/nonce', { body: { wallet: owner } });
      const [signed] = await wallet.signMessages({ addresses: [address], payloads: [new TextEncoder().encode(message)] });
      // Wallets return either the bare 64-byte signature or message + signature.
      const signature = signed.length === 64 ? signed : signed.slice(signed.length - 64);
      return api<{ token: string; wallet: string }>('/auth/verify', { body: { wallet: owner, nonce, signature: bs58.encode(signature) } });
    });
  } catch (e) {
    if (e instanceof WalletError) throw e;
    if (e && typeof e === 'object' && 'status' in e) throw e; // ApiError from our server
    return friendly(e);
  }
}

/** Asks the wallet to sign one transaction our server has already checked. Returns base64. */
export async function signTransaction(expectedOwner: string, txBase64: string): Promise<string> {
  const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, 'base64'));
  try {
    return await transact(async (wallet) => {
      const { pubkey } = await authorize(wallet);
      if (pubkey.toBase58() !== expectedOwner) throw new WalletError('Your wallet switched accounts. Sign in again with the account you play with.');
      const [signed] = await wallet.signTransactions({ transactions: [tx] });
      return Buffer.from(signed.serialize()).toString('base64');
    });
  } catch (e) {
    if (e instanceof WalletError) throw e;
    return friendly(e);
  }
}

export async function forgetWallet() {
  await SecureStore.deleteItemAsync(AUTH_KEY);
}

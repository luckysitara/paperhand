import { Connection, PublicKey, VersionedTransaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { config } from '../config.js';

/**
 * Checks every transaction Jupiter builds before the player is asked to sign it, and
 * checks the signed copy before we relay it. The API is trusted, but not blindly:
 * a compromised or buggy upstream must not be able to drain a player's wallet through us.
 */

const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const USDC = new PublicKey(config.usdcMint);
/** Fees plus rent for a couple of new token accounts. */
const MAX_SOL_OUT_LAMPORTS = 20_000_000n; // 0.02 SOL
/** Rounding tolerance on the USDC outflow. */
const USDC_TOLERANCE = 10_000n; // $0.01

export class TxRejected extends Error {}

export function usdcAta(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), USDC.toBuffer()], ATA_PROGRAM)[0];
}

export function decodeTx(b64: string): VersionedTransaction {
  try {
    return VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  } catch {
    throw new TxRejected('Transaction could not be decoded.');
  }
}

export function messageB64(tx: VersionedTransaction): string {
  return Buffer.from(tx.message.serialize()).toString('base64');
}

/** Static checks: the player pays the fee, and anyone else who must sign already has. */
export function checkSigners(tx: VersionedTransaction, owner: PublicKey): void {
  const keys = tx.message.staticAccountKeys;
  const n = tx.message.header.numRequiredSignatures;
  if (!keys[0]?.equals(owner)) throw new TxRejected('Fee payer is not the player.');
  const msg = tx.message.serialize();
  for (let i = 1; i < n; i++) {
    const sig = tx.signatures[i];
    if (keys[i].equals(owner)) continue;
    if (!sig || sig.every((b) => b === 0) || !nacl.sign.detached.verify(msg, sig, keys[i].toBytes()))
      throw new TxRejected(`Unexpected required signer ${keys[i].toBase58()}.`);
  }
}

function tokenAmount(data: Buffer | null): bigint {
  if (!data || data.length < 72) return 0n;
  return data.readBigUInt64LE(64);
}

export interface Simulator {
  check(tx: VersionedTransaction, owner: PublicKey, maxUsdcOutMicro: bigint): Promise<void>;
}

/**
 * Simulates against mainnet and compares the player's SOL and USDC before and after.
 * Buys may spend up to the deposit; sells must not spend USDC at all.
 */
export class RpcSimulator implements Simulator {
  private conn: Connection;
  constructor(rpcUrl = config.solanaRpcUrl) {
    this.conn = new Connection(rpcUrl, 'confirmed');
  }
  async check(tx: VersionedTransaction, owner: PublicKey, maxUsdcOutMicro: bigint): Promise<void> {
    const ata = usdcAta(owner);
    const [preOwner, preAta] = await this.conn.getMultipleAccountsInfo([owner, ata]);
    const sim = await this.conn.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { encoding: 'base64', addresses: [owner.toBase58(), ata.toBase58()] },
    });
    if (sim.value.err) throw new TxRejected(`Simulation failed: ${JSON.stringify(sim.value.err)}`);
    const [postOwner, postAta] = sim.value.accounts ?? [];
    const lamportsOut = BigInt(preOwner?.lamports ?? 0) - BigInt(postOwner?.lamports ?? 0);
    const postAtaData = postAta?.data ? Buffer.from(postAta.data[0], 'base64') : null;
    const usdcOut = tokenAmount(preAta?.data ?? null) - tokenAmount(postAtaData);
    if (lamportsOut > MAX_SOL_OUT_LAMPORTS) throw new TxRejected(`Transaction would spend ${lamportsOut} lamports of SOL.`);
    if (usdcOut > maxUsdcOutMicro + USDC_TOLERANCE) throw new TxRejected(`Transaction would move ${usdcOut} micro-USDC; expected at most ${maxUsdcOutMicro}.`);
  }
}

/** The signed copy must be byte-for-byte the message we checked, signed by the player. */
export function checkSigned(signedB64: string, expectedMessageB64: string, owner: PublicKey): VersionedTransaction {
  const tx = decodeTx(signedB64);
  if (messageB64(tx) !== expectedMessageB64) throw new TxRejected('Signed transaction does not match the one that was checked.');
  const idx = tx.message.staticAccountKeys.findIndex((k) => k.equals(owner));
  const sig = idx >= 0 ? tx.signatures[idx] : undefined;
  if (!sig || !nacl.sign.detached.verify(tx.message.serialize(), sig, owner.toBytes())) throw new TxRejected('Missing or invalid player signature.');
  return tx;
}

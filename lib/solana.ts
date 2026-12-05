"use client";
import {
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import type { ApiInstruction } from "./types";

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || process.env.NEXT_PUBLIC_ORBITFLARE_RPC || "https://api.mainnet-beta.solana.com";

type SignTx = <T extends VersionedTransaction>(tx: T) => Promise<T>;

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesToB64 = (bytes: Uint8Array) => {
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
};

/** Deserialize a base64 tx from Jupiter, have the wallet sign it, return base64 signed tx. */
export async function signBase64Tx(b64: string, signTransaction: SignTx): Promise<string> {
  const tx = VersionedTransaction.deserialize(b64ToBytes(b64));
  const signed = await signTransaction(tx);
  return bytesToB64(signed.serialize());
}

/** Sign a base64 tx and send it straight to the RPC (used for claims). */
export async function signAndSendBase64(connection: Connection, b64: string, signTransaction: SignTx) {
  const tx = VersionedTransaction.deserialize(b64ToBytes(b64));
  const signed = await signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
  await confirm(connection, sig);
  return sig;
}

/** Build a v0 tx from Phoenix server-built instructions, sign with the wallet, send and confirm. */
export async function sendPhoenixInstructions(
  connection: Connection,
  payer: PublicKey,
  ixs: ApiInstruction[],
  signTransaction: SignTx
) {
  const instructions = ixs.map(
    (ix) =>
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
        data: Buffer.from(ix.data),
      })
  );
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  const signed = await signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
  await confirm(connection, sig);
  return sig;
}

async function confirm(connection: Connection, sig: string) {
  const latest = await connection.getLatestBlockhash("confirmed");
  const res = await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  if (res.value.err) throw new Error(`Transaction failed: ${JSON.stringify(res.value.err)} (${sig})`);
}

export const solscan = (sig: string) => `https://solscan.io/tx/${sig}`;

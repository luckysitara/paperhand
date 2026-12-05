"use client";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { marketState, quoteSwap, minOutput } from "./pmamm-helpers";
import type { MarketAccount, SwapDirection } from "@pm-amm/sdk";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import bs58 from "bs58";

const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const MUSDC_DEVNET = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com";
const BURNER_KEY = "conviction.burner.v1";

let _resolvedRpc = "";
async function resolveDevnetRpc(): Promise<string> {
  if (_resolvedRpc) return _resolvedRpc;
  try {
    const r = await fetch("/api/pmamm?action=config");
    if (r.ok) {
      const data = await r.json();
      if (data.rpc) { _resolvedRpc = data.rpc; return _resolvedRpc; }
    }
  } catch {}
  _resolvedRpc = DEFAULT_DEVNET_RPC;
  return _resolvedRpc;
}

// ── Burner Wallet ──────────────────────────────────────────────────────

function loadBurnerKeypair(): Keypair | null {
  if (typeof window === "undefined") return null;
  const stored = localStorage.getItem(BURNER_KEY);
  if (!stored) return null;
  try {
    return Keypair.fromSecretKey(bs58.decode(stored));
  } catch {
    return null;
  }
}

function createBurnerKeypair(): Keypair {
  const kp = Keypair.generate();
  localStorage.setItem(BURNER_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function getBurnerWallet(): { keypair: Keypair; isNew: boolean } {
  const existing = loadBurnerKeypair();
  if (existing) return { keypair: existing, isNew: false };
  return { keypair: createBurnerKeypair(), isNew: true };
}

export async function fundBurner(walletPubkey: string): Promise<{ ok: boolean; error?: string }> {
  const r = await fetch("/api/pmamm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "faucet", wallet: walletPubkey }),
  });
  const data = await r.json();
  if (!r.ok) return { ok: false, error: data.error ?? "Faucet failed" };
  return { ok: true };
}

// ── pm-AMM Client ──────────────────────────────────────────────────────

let _devnetConn: Connection | null = null;
function getDevnetConnection(rpc?: string) {
  if (!_devnetConn) {
    _devnetConn = new Connection(rpc ?? DEFAULT_DEVNET_RPC, "confirmed");
  }
  return _devnetConn;
}

export function createPmAmmClient(keypair: Keypair): PmAmmClient {
  const conn = getDevnetConnection();
  const wallet = {
    publicKey: keypair.publicKey,
    signTransaction: async <T,>(tx: T): Promise<T> => {
      (tx as unknown as { sign: (signers: Keypair[]) => void }).sign([keypair]);
      return tx;
    },
    signAllTransactions: async <T,>(txs: T[]): Promise<T[]> => {
      for (const tx of txs) {
        (tx as unknown as { sign: (signers: Keypair[]) => void }).sign([keypair]);
      }
      return txs;
    },
  };

  const provider = {
    connection: conn,
    wallet,
    publicKey: keypair.publicKey,
  };

  return PmAmmClient.fromProvider(provider as Parameters<typeof PmAmmClient.fromProvider>[0], PROGRAM_ID, MUSDC_DEVNET);
}

// ── Market Operations ──────────────────────────────────────────────────

export async function createDegenMarket(
  client: PmAmmClient,
  asset: string,
  windowMinutes: number,
  seedUsdc: number = 50,
): Promise<{ marketPda: string; signature: string }> {
  const name = `${asset} up or down? ${windowMinutes}m round`;
  const result = await client.send.createMarket({
    name,
    durationSecs: windowMinutes * 60,
    initialPriceBps: 5000,
    depositUsdc: seedUsdc,
  });
  return {
    marketPda: result.marketPda.toString(),
    signature: result.signature,
  };
}

export async function swapOnMarket(
  client: PmAmmClient,
  marketPda: string,
  direction: "up" | "down",
  amountUsdc: number,
): Promise<{ signature: string; tokensOut: number }> {
  const pda = new PublicKey(marketPda);
  const market = await client.fetchMarket(pda);
  if (!market) throw new Error("Market not found");

  const rawAmount = Math.floor(amountUsdc * 1_000_000);
  const dir: SwapDirection = direction === "up" ? "usdcToYes" : "usdcToNo";

  const quote = quoteSwap(market, dir, rawAmount);
  const minOut = minOutput(quote, 200);

  const sig = await client.send.swap(pda, dir, rawAmount, minOut);
  return { signature: String(sig), tokensOut: quote.out / 1_000_000 };
}

export async function resolveDegenMarket(
  client: PmAmmClient,
  marketPda: string,
  winner: "yes" | "no",
): Promise<string> {
  const pda = new PublicKey(marketPda);
  const sig = await client.send.resolveMarket(pda, winner);
  return String(sig);
}

export async function claimMarketWinnings(
  client: PmAmmClient,
  marketPda: string,
): Promise<string> {
  const pda = new PublicKey(marketPda);
  const sig = await client.send.claimWinnings(pda);
  return String(sig);
}

// ── Market State Queries ───────────────────────────────────────────────

export async function getMarketState(marketPda: string) {
  const conn = getDevnetConnection();
  const client = PmAmmClient.readOnly(conn, PROGRAM_ID, MUSDC_DEVNET);
  const pda = new PublicKey(marketPda);
  const market = await client.fetchMarket(pda);
  if (!market) return null;
  return marketState(market);
}

export async function getMarketOdds(marketPda: string): Promise<{ yesPrice: number; noPrice: number } | null> {
  const state = await getMarketState(marketPda);
  if (!state) return null;
  return { yesPrice: state.price, noPrice: 1 - state.price };
}

// ── React Hook: Burner Wallet ──────────────────────────────────────────

export interface BurnerState {
  pubkey: string | null;
  balance: number;
  funded: boolean;
  loading: boolean;
  error: string | null;
  client: PmAmmClient | null;
  fund: () => Promise<void>;
}

export function useBurnerWallet(): BurnerState {
  const [pubkey, setPubkey] = useState<string | null>(null);
  const [balance, setBalance] = useState(0);
  const [funded, setFunded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const clientRef = useRef<PmAmmClient | null>(null);
  const kpRef = useRef<Keypair | null>(null);

  useEffect(() => {
    const init = async () => {
      const rpc = await resolveDevnetRpc();
      const { keypair, isNew } = getBurnerWallet();
      kpRef.current = keypair;
      setPubkey(keypair.publicKey.toString());
      _devnetConn = null;
      const conn = getDevnetConnection(rpc);
      clientRef.current = createPmAmmClient(keypair);

      const checkBalance = async () => {
        try {
          const sol = await conn.getBalance(keypair.publicKey);
          setBalance(sol / 1e9);
          setFunded(sol > 0);
          setLoading(false);
        } catch {
          setLoading(false);
        }
      };

      if (isNew) {
        const r = await fundBurner(keypair.publicKey.toString());
        if (!r.ok) setError(r.error ?? null);
        else setFunded(true);
        await checkBalance();
      } else {
        await checkBalance();
      }
    };
    init();
  }, []);

  const fund = useCallback(async () => {
    if (!kpRef.current) return;
    setLoading(true);
    setError(null);
    const r = await fundBurner(kpRef.current.publicKey.toString());
    if (!r.ok) setError(r.error ?? "Fund failed");
    else {
      setFunded(true);
      const conn = getDevnetConnection();
      const sol = await conn.getBalance(kpRef.current.publicKey);
      setBalance(sol / 1e9);
    }
    setLoading(false);
  }, []);

  return {
    pubkey,
    balance,
    funded,
    loading,
    error,
    client: clientRef.current,
    fund,
  };
}

// ── React Hook: pm-AMM Degen Trading ───────────────────────────────────

export interface PmAmmTrade {
  roundId: string;
  marketPda: string;
  side: "up" | "down";
  amountUsdc: number;
  tokensOut: number;
  signature: string;
  timestamp: number;
}

const TRADES_KEY = "conviction.pmamm.trades";

function loadTrades(): PmAmmTrade[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(TRADES_KEY) ?? "[]");
  } catch { return []; }
}

function saveTrade(trade: PmAmmTrade) {
  const trades = loadTrades();
  trades.unshift(trade);
  if (trades.length > 100) trades.length = 100;
  localStorage.setItem(TRADES_KEY, JSON.stringify(trades));
}

export function usePmAmmTrading() {
  const burner = useBurnerWallet();
  const [trades, setTrades] = useState<PmAmmTrade[]>([]);
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  useEffect(() => {
    setTrades(loadTrades());
  }, []);

  const placeBet = useCallback(async (
    roundId: string,
    marketPda: string,
    side: "up" | "down",
    amountUsdc: number,
  ) => {
    if (!burner.client || busy) return null;
    setBusy(true);
    setLastError(null);
    try {
      const result = await swapOnMarket(burner.client, marketPda, side, amountUsdc);
      const trade: PmAmmTrade = {
        roundId,
        marketPda,
        side,
        amountUsdc,
        tokensOut: result.tokensOut,
        signature: result.signature,
        timestamp: Date.now(),
      };
      saveTrade(trade);
      setTrades(loadTrades());
      return trade;
    } catch (e) {
      setLastError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, [burner.client, busy]);

  return {
    ...burner,
    trades,
    busy,
    lastError,
    placeBet,
  };
}

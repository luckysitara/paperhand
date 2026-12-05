import { NextRequest, NextResponse } from "next/server";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { marketState } from "@/lib/pmamm-helpers";

const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const MUSDC_DEVNET = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";

const DEVNET_PUBLIC = "https://api.devnet.solana.com";

function getDevnetRpc(): string {
  return process.env.DEVNET_RPC_URL || DEVNET_PUBLIC;
}

let _conn: Connection | null = null;
function getConnection() {
  if (!_conn) {
    _conn = new Connection(getDevnetRpc(), { commitment: "confirmed" });
  }
  return _conn;
}

let _client: PmAmmClient | null = null;
function getReadClient() {
  if (!_client) _client = PmAmmClient.readOnly(getConnection(), PROGRAM_ID, MUSDC_DEVNET);
  return _client;
}

// Track markets we created for degen rounds
const roundMarkets = new Map<string, string>();

export async function GET(req: NextRequest) {
  const action = req.nextUrl.searchParams.get("action");

  try {
    if (action === "stats") {
      return await getStats();
    }

    if (action === "markets") {
      return await getActiveMarkets();
    }

    if (action === "round-market") {
      const roundId = req.nextUrl.searchParams.get("roundId");
      if (!roundId) return NextResponse.json({ error: "roundId required" }, { status: 400 });
      const pda = roundMarkets.get(roundId);
      return NextResponse.json({ roundId, marketPda: pda ?? null });
    }

    if (action === "config") {
      return NextResponse.json({
        programId: PROGRAM_ID.toString(),
        collateralMint: MUSDC_DEVNET.toString(),
        rpc: getDevnetRpc(),
        faucetUrl: FAUCET_URL,
      });
    }

    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const action = body.action;

  try {
    if (action === "faucet") {
      const { wallet } = body;
      if (!wallet) return NextResponse.json({ error: "wallet required" }, { status: 400 });
      const r = await fetch(FAUCET_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return NextResponse.json({ error: data.error ?? "faucet failed", retryAfter: r.headers.get("Retry-After") }, { status: r.status });
      return NextResponse.json(data);
    }

    if (action === "register-market") {
      const { roundId, marketPda } = body;
      if (roundId && marketPda) {
        roundMarkets.set(roundId, marketPda);
      }
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

async function getStats() {
  const client = getReadClient();
  const markets = await client.fetchAllMarkets();

  let totalMarkets = 0;
  let activeMarkets = 0;
  let resolvedMarkets = 0;
  let totalVolumeRaw = 0;
  const traders = new Set<string>();

  for (const m of markets) {
    if (!m.account) continue;
    totalMarkets++;
    const s = marketState(m.account);
    if (s.resolved) resolvedMarkets++;
    else if (!s.expired) activeMarkets++;

    traders.add(m.account.authority.toString());
  }

  return NextResponse.json({
    totalMarkets,
    activeMarkets,
    resolvedMarkets,
    totalVolumeRaw,
    uniqueTraders: traders.size,
  }, { headers: { "Cache-Control": "public, max-age=30" } });
}

let _marketsCache: { data: unknown; ts: number } | null = null;
const MARKETS_TTL = 30_000;

async function getActiveMarkets() {
  if (_marketsCache && Date.now() - _marketsCache.ts < MARKETS_TTL) {
    return NextResponse.json(_marketsCache.data, { headers: { "Cache-Control": "public, max-age=10" } });
  }

  const client = getReadClient();
  const markets = await client.fetchAllMarkets();

  const active = markets
    .filter(m => m.account && !m.account.resolved)
    .map(m => {
      const s = marketState(m.account!);
      const name = Buffer.from(m.account!.name).toString("utf8").replace(/\0+$/, "");
      return {
        pda: m.publicKey.toString(),
        name,
        yesPrice: s.price,
        noPrice: 1 - s.price,
        secondsLeft: s.secondsLeft,
        expired: s.expired,
        endTs: m.account!.endTs.toNumber(),
      };
    })
    .filter(m => !m.expired && m.secondsLeft > 0)
    .sort((a, b) => a.secondsLeft - b.secondsLeft)
    .slice(0, 50);

  const result = { markets: active };
  _marketsCache = { data: result, ts: Date.now() };
  return NextResponse.json(result, { headers: { "Cache-Control": "public, max-age=10" } });
}

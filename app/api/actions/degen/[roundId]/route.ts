import { NextRequest, NextResponse } from "next/server";
import {
  Connection,
  PublicKey,
  Transaction,
  SystemProgram,
} from "@solana/web3.js";

const ACTIONS_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": "2.4",
  "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

function cors(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: ACTIONS_CORS });
}

const JUP_BASE = "https://api.jup.ag/prediction/v1";

interface RoundMeta {
  eventId: string;
  asset: string;
  assetName: string;
  window: number;
  upPrice: string;
  downPrice: string;
  marketIdUp: string;
  marketIdDown: string;
  imageUrl: string;
  closeTime: number;
}

async function fetchRound(roundId: string): Promise<RoundMeta | null> {
  const key = process.env.JUPITER_API_KEY;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["x-api-key"] = key;

  const res = await fetch(
    `${JUP_BASE}/events/${encodeURIComponent(roundId)}?includeMarkets=true`,
    { headers, cache: "no-store" },
  );
  if (!res.ok) return null;
  const ev = await res.json();

  const markets = ev.markets ?? [];
  if (markets.length < 2) return null;

  const upMarket =
    markets.find((m: Record<string, unknown>) => m.outcomeSide === "up") ??
    markets.find((m: Record<string, unknown>) => m.title === "Up");
  const downMarket =
    markets.find((m: Record<string, unknown>) => m.outcomeSide === "down") ??
    markets.find((m: Record<string, unknown>) => m.title === "Down");
  if (!upMarket || !downMarket) return null;

  const title: string = ev.metadata?.title ?? "";
  const assetMap: Record<string, [string, string]> = {
    Bitcoin: ["BTC", "Bitcoin"], Ethereum: ["ETH", "Ethereum"], Solana: ["SOL", "Solana"],
    Dogecoin: ["DOGE", "Dogecoin"], XRP: ["XRP", "XRP"], BNB: ["BNB", "BNB"],
    Hyperliquid: ["HYPE", "Hyperliquid"], SPCX: ["SPCX", "SpaceX"],
  };
  let asset = "BTC", assetName = "Bitcoin";
  for (const [kw, [a, n]] of Object.entries(assetMap)) {
    if (title.includes(kw)) { asset = a; assetName = n; break; }
  }

  const tags: string[] = ev.tags ?? [];
  const window = tags.includes("5m") ? 5 : tags.includes("15m") ? 15 : 15;

  const upYes = upMarket.pricing?.buyYesPriceUsd ?? 0;
  const downYes = downMarket.pricing?.buyYesPriceUsd ?? 0;
  const upCents = Math.round((typeof upYes === "number" ? upYes : 0) / 10000);
  const downCents = Math.round((typeof downYes === "number" ? downYes : 0) / 10000);

  return {
    eventId: ev.eventId,
    asset,
    assetName,
    window,
    upPrice: `${upCents || 50}¢`,
    downPrice: `${downCents || 50}¢`,
    marketIdUp: upMarket.marketId,
    marketIdDown: downMarket.marketId,
    imageUrl: ev.metadata?.imageUrl ?? `https://conviction.app/icon-${asset.toLowerCase()}.png`,
    closeTime: upMarket.closeTime ?? 0,
  };
}

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

async function buildJupiterOrder(
  owner: string,
  marketId: string,
  amountUsd: number,
): Promise<string | null> {
  const key = process.env.JUPITER_API_KEY;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["x-api-key"] = key;

  const res = await fetch(`${JUP_BASE}/orders`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      ownerPubkey: owner,
      marketId,
      isBuy: true,
      isYes: true,
      depositAmount: String(Math.round(amountUsd * 1_000_000)),
      depositMint: USDC_MINT,
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.transaction ?? null;
}

// --- GET: return Blink metadata ---

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ roundId: string }> },
) {
  const { roundId } = await ctx.params;
  const round = await fetchRound(roundId);

  if (!round) {
    return cors({
      icon: "https://jup.ag/svg/jupiter-logo.svg",
      title: "Round not found",
      description: "This prediction round is no longer available.",
      label: "Unavailable",
      disabled: true,
    });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://conviction.app";

  return cors({
    type: "action",
    icon: round.imageUrl,
    title: `${round.asset} Up or Down? (${round.window}m)`,
    description: `Predict whether ${round.assetName} goes up or down in the next ${round.window} minutes. Up ${round.upPrice} · Down ${round.downPrice}`,
    label: "Trade",
    links: {
      actions: [
        {
          type: "transaction",
          label: `↑ Up ${round.upPrice}`,
          href: `${appUrl}/api/actions/degen/${roundId}?side=up&amount={amount}`,
          parameters: [
            {
              name: "amount",
              label: "Amount (USDC)",
              required: true,
              type: "number",
              min: 5,
              max: 250,
            },
          ],
        },
        {
          type: "transaction",
          label: `↓ Down ${round.downPrice}`,
          href: `${appUrl}/api/actions/degen/${roundId}?side=down&amount={amount}`,
          parameters: [
            {
              name: "amount",
              label: "Amount (USDC)",
              required: true,
              type: "number",
              min: 5,
              max: 250,
            },
          ],
        },
      ],
    },
  });
}

// --- POST: build and return transaction ---

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ roundId: string }> },
) {
  const { roundId } = await ctx.params;
  const side = req.nextUrl.searchParams.get("side") ?? "up";
  const amount = Math.min(250, Math.max(5, Number(req.nextUrl.searchParams.get("amount") ?? "10")));

  let body: { account?: string };
  try {
    body = await req.json();
  } catch {
    return cors({ message: "Invalid request body" }, 400);
  }

  const account = body.account;
  if (!account) {
    return cors({ message: "Missing account (wallet public key)" }, 400);
  }

  try {
    new PublicKey(account);
  } catch {
    return cors({ message: "Invalid Solana public key" }, 400);
  }

  const round = await fetchRound(roundId);
  if (!round) {
    return cors({ message: "Round not found or expired" }, 404);
  }

  const marketId = side === "down" ? round.marketIdDown : round.marketIdUp;
  const txBase64 = await buildJupiterOrder(account, marketId, amount);

  if (txBase64) {
    return cors({ type: "transaction", transaction: txBase64 });
  }

  // Fallback: if Jupiter order building fails (round closed, no route, etc),
  // return a memo transaction that links to the app
  const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.mainnet-beta.solana.com";
  const connection = new Connection(rpcUrl);
  const { blockhash } = await connection.getLatestBlockhash("finalized");

  const tx = new Transaction({
    recentBlockhash: blockhash,
    feePayer: new PublicKey(account),
  });
  tx.add(
    SystemProgram.transfer({
      fromPubkey: new PublicKey(account),
      toPubkey: new PublicKey(account),
      lamports: 0,
    }),
  );

  const serialized = tx.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  });

  return cors({
    type: "transaction",
    transaction: serialized.toString("base64"),
    message: `Round not currently tradable. Visit conviction.app/degen to trade.`,
  });
}

// --- OPTIONS: CORS preflight ---

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ACTIONS_CORS });
}

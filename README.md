# Conviction: predict it or perp it

**One view, two ways to trade it.** Conviction shows each prediction market next to a perp on the same asset. A user who thinks "SOL closes above $200 on Friday" can:

- buy a **fixed-risk prediction** (Jupiter Prediction API; liquidity from Polymarket/Kalshi), or
- open a **leveraged perp** (Phoenix perpetuals on Solana),

and see the payoffs side by side before committing. The comparison shows the dollar payout of each, the price move the perp needs to match the prediction's payout, and the adverse move that liquidates it.

Built for the Solana Foundation **Perps and Prediction Markets** hackathon (Dec 2026).

## Features

- **Discover:** trending, live, new and upcoming events across crypto, economics, tech, politics, sports and culture, with search. Each event is auto-linked to a Phoenix perp when its title names a listed asset (BTC, SOL, NVDA, gold, …).
- **Side-by-side tickets:** one stake drives both tickets so the comparison stays like-for-like.
- **Paper mode (default):** $10,000 of fake money, real live prices, real market resolution, P&L and win streaks. Nothing touches your wallet.
- **Live mode:**
  - Predictions: `POST /orders` → wallet signs → `POST /execute` → poll `/orders/status`. Sell and claim from Portfolio.
  - Perps: Phoenix server-built isolated market order instructions (`/v1/ix/place-isolated-market-order`) → v0 transaction → wallet signs → RPC. Close with a reduce-only order.
- **Portfolio:** paper or live positions across both venues.

## Prerequisites

- **Node.js** >= 18 (tested on v22)
- **npm** >= 9

## Environment Variables

Create a `.env.local` file in the project root with:

```env
# Required for live data
JUPITER_API_KEY=         # Required — get from developers.jup.ag/portal
PYTH_API_KEY=            # Required — Pyth Lazer key from app.pyth.com (real-time price feeds)

# Optional — mainnet RPC (only needed for live wallet trading, not paper mode)
NEXT_PUBLIC_RPC_URL=     # Solana mainnet RPC (e.g. Helius, OrbitFlare). Falls back to public RPC.

# Optional — OrbitFlare mainnet RPC (hackathon sponsor, free dev plan)
NEXT_PUBLIC_ORBITFLARE_RPC=  # OrbitFlare mainnet RPC (e.g. http://ny.rpc.orbitflare.com)
ORBITFLARE_API_KEY=          # OrbitFlare license key (e.g. ORBIT-XXXXX-XXXXXX-XXXXXX)

# Optional extras
PHOENIX_API_URL=         # Phoenix perps API base URL (defaults to https://perp-api.phoenix.trade)
COINGECKO_API_KEY=       # CoinGecko Pro key for fallback prices
```

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Set up environment variables
cp .env.example .env.local
# Edit .env.local and fill in your API keys

# 3. Start the development server
npm run dev
# App runs at http://localhost:3000

# Or specify a custom port:
npm run dev -- -p 3002
# App runs at http://localhost:3002
```

## Other Commands

```bash
npm run build      # Production build
npm start          # Start production server (run build first)
npm run typecheck  # TypeScript type checking
```

## Troubleshooting

If you see a **blank white page / 500 error** after editing code:

```bash
# Clear the Next.js build cache and restart
rm -rf .next
npm run dev
```

If the port is already in use:

```bash
# Kill the process on the port and restart
fuser -k 3000/tcp    # or 3002/tcp if using custom port
npm run dev
```

## Deploy

Any Next.js host works (Vercel, Railway, etc). Set the same env vars from `.env.local` in your host's environment settings.

## Architecture

```
app/
  page.tsx                 Discover feed
  event/[id]/page.tsx      Event: markets list, payoff comparison, both tickets
  portfolio/page.tsx       Paper + live positions
  api/jup/[...path]        Server proxy → api.jup.ag/prediction/v1 (adds x-api-key, route allowlist)
  api/phoenix/[...path]    Server proxy → perp-api.phoenix.trade (route allowlist)
components/                Providers (wallet, mode, Phoenix price polling), tickets, header
lib/
  api.ts                   Typed client for both proxies
  pairs.ts                 Event → perp matching
  paper.ts                 localStorage paper ledger
  solana.ts                Sign/send helpers (Jupiter base64 txs, Phoenix instructions)
  mock.ts                  Fixtures for MOCK_APIS=1
```

The Jupiter API key never reaches the browser. Both proxies only forward an explicit allowlist of routes.

## Things to verify with real funds (day-one checklist)

1. **Jupiter:** a $5 USDC buy on a liquid market fills, and sell/claim work. Jupiter blocks US and South Korea IPs, so check where your server runs (a US Vercel region would be blocked).
2. **Phoenix access:** Phoenix perps were in private beta. Confirm your wallet can trade, or register it at phoenix.trade.
3. **Phoenix `transferAmount` units:** the code assumes USDC quote lots of 1e-6 (`lib/api.ts`). Confirm with a ~$1 test.
4. **Closing isolated perps:** reduce-only market orders are used to close. Confirm they hit the isolated subaccount; if not, pass `positionAuthority`/`pdaIndex`.

## Disclaimer

Experimental hackathon software. Prediction markets and leveraged perps can lose your entire stake. Not financial advice.

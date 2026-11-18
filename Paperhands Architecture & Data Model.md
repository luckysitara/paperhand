# Paperhands: Architecture & Data Model

Nov 3, 2026 · @Precious Udoessien

## Overview

Paperhands is a mobile prediction game built on Jupiter's Prediction API. Players trade real markets with fake USDC in seasonal paper leagues. When they're ready, they switch to live mode and trade the same markets with real USDC from their own wallet. The MVP covers only Jupiter Forecast's 15-minute BTC up/down rounds, in both modes, plus a season leaderboard and a "proven" badge.

|  | Paper mode | Live mode |
| --- | --- | --- |
| Money | Fake USDC, 10,000 per season | User's USDC from their wallet (Forecast accepts USDC only) |
| Prices | Live Jupiter prices and orderbook | Same |
| Who fills orders | Your backend simulates the fill | Jupiter builds the order, the user signs, Jupiter keepers fill it |
| Settlement | Your worker, using the market's result | Jupiter. Forecast settles automatically; other markets need a claim or are auto-claimed after 24 hours |
| Order size | $5 minimum, to mirror live | $5 minimum; Forecast through the Prediction API is $5 to $250 |
| Region | Everywhere | Not available in the US or South Korea |

All amounts are stored in micro units (1,000,000 = $1.00), matching the API, so paper and live numbers use the same math.

## System architecture

One backend serves both modes, and only live orders ever leave it.

&#91;embedded content: system architecture · 7 components\]

A paper order stops at the paper engine and is recorded in Postgres. A live order is built by the API server, signed in the user's wallet, then sent back through the API server to Jupiter's `/execute`. The workers keep the market cache, settlement, and leaderboard current.

## Data model

Postgres holds everything for paper mode. For live mode it holds only a mirror for history and the UI; Jupiter's positions endpoint stays the source of truth. Paper balances are never stored as a single number. They're the sum of an append-only ledger, so every balance can be audited and rebuilt.

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | `id`, `wallet_pubkey` (unique), `display_name`, `age_confirmed_at`, `created_at` | One row per wallet, created on Sign-In With Solana |
| `seasons` | `id`, `name`, `starts_at`, `ends_at`, `starting_balance_micro`, `status` (upcoming / active / closed) | Two-week seasons to start |
| `paper_accounts` | `id`, `user_id`, `season_id`, `cash_micro`, `fees_paid_micro` | Unique on (`user_id`, `season_id`); `cash_micro` is a cached sum of the ledger, with a `CHECK (cash_micro >= 0)` |
| `ledger_entries` | `id`, `account_id`, `kind` (grant / buy / sell / fee / payout / refund), `amount_micro` (signed), `order_id`, `position_id`, `created_at` | Append-only; never updated or deleted |
| `paper_orders` | `id`, `account_id`, `market_id`, `side` (yes / no), `direction` (buy / sell), `deposit_micro`, `contracts_micro`, `avg_price_micro`, `fee_micro`, `status` (filled / partial / rejected), `reject_reason`, `book_snapshot` (jsonb), `idempotency_key` (unique), `created_at` | Snapshot of the book used, so any fill can be replayed and disputed |
| `paper_positions` | `id`, `account_id`, `market_id`, `side`, `contracts_micro`, `cost_basis_micro`, `realized_pnl_micro`, `status` (open / won / lost / refunded / sold), `settled_at` | Unique on (`account_id`, `market_id`, `side`) |
| `markets` | `market_id`, `event_id`, `provider`, `title`, `status`, `result`, `close_time`, the four prices in micro, `updated_at` | Cache filled by the market-sync worker |
| `live_orders` | `order_pubkey`, `position_pubkey`, `user_id`, `market_id`, `side`, `deposit_micro`, `status`, `signature`, `created_at` | Mirror only, for history and push notifications |
| `equity_snapshots` | `season_id`, `user_id`, `equity_micro`, `rank`, `taken_at` | Feeds the leaderboard and P&L charts |
| `badges` | `user_id`, `season_id`, `kind`, `awarded_at`, `mint_address` (nullable) | `mint_address` is filled if you later mint the badge as a compressed NFT |

Use `NUMERIC(39,0)` for any `*_micro` contract column. Jupiter returns micro-contract values as strings that can exceed a 64-bit safe integer in JavaScript, so parse them with `BigInt` and never with `Number`.

## Paper-fill simulation

Every paper order is filled on the server against a fresh copy of the real orderbook, at the price the user would actually get, minus the real fee. If paper results don't match what live mode would return, the proven badge is meaningless.

**Reading the book.** `GET /orderbook/{marketId}` returns only bids, as `yes_dollars` and `no_dollars`, sorted from lowest to highest price. A YES ask is the mirror of a NO bid:

- Buying YES fills against NO bids, at a YES price of 1 − (NO bid). Walk `no_dollars` from the highest bid down.
- Buying NO fills against YES bids, at 1 − (YES bid). Walk `yes_dollars` from the highest bid down.
- Selling YES hits YES bids directly; selling NO hits NO bids. Walk from the highest bid down.

**Fees.** Jupiter's published fee table matches this formula exactly at every listed price (for example, 100 contracts at $0.25 gives $1.32), with the result rounded up to the next cent:

```latex
\text{fee} = \left\lceil 0.07 \times C \times P \times (1 - P) \right\rceil_{\$0.01}
```

Here C is the number of contracts and P is the average fill price. This is derived from the table, not documented, so treat it as an assumption. Check it against `estimatedTotalFeeUsd` from a few real `POST /orders` responses before launch, and confirm whether Forecast uses the same schedule.

**Buy algorithm.**

1. Reject if the market isn't `open`, if `GET /trading-status` says trading is off, or if the round closes within 60 seconds.
2. Reject if the deposit is under $5 or more than the account's cash.
3. Fetch the book fresh. Reject if the fetch is more than 2 seconds old.
4. Walk the levels, buying contracts until cost plus fee would exceed the deposit. Floor the total to 0.01 contracts, since Jupiter rounds live fills down the same way.
5. Reject if the average price is more than 5% worse than the best level (slippage guard), or if the book can't fill at least $5.
6. In one database transaction: write the order with its book snapshot, upsert the position (add contracts and cost), and append ledger entries for the buy and the fee.

```
function fillBuy(book, side, depositMicro):
  levels = side == YES ? reverse(book.no_dollars) : reverse(book.yes_dollars)
  contracts = 0; cost = 0
  for (bidPrice, qty) in levels:
    price = 1 - bidPrice
    take = qty
    while take > 0 and cost + take*price + fee(contracts + take, avg) > deposit:
      take = shrink(take)          // binary search to the 0.01 step
    contracts += take; cost += take * price
    if take < qty: break           // budget used up
  contracts = floorTo(contracts, 0.01)
  return { contracts, avgPrice: cost / contracts, fee: fee(contracts, avgPrice) }
```

**Selling before settlement** uses the same walk on the matching bids. Proceeds minus the fee go to cash, and realized P&L is proceeds minus the share of cost basis sold.

**Settlement.** When a market's `status` is `closed` and `result` is set, each winning position is credited $1 per contract and each losing one gets nothing. Settlement charges no fee. If the market is `cancelled`, refund the cost basis.

**Equity for the leaderboard** is cash plus each open position valued at its current sell price (the bid), not the mid-price. Valuing at the bid stops players from inflating their rank with positions they couldn't actually exit at that value.

**Stopping latency games.** On 15-minute BTC rounds, a player watching a faster BTC feed could try to trade a book that hasn't caught up. Three things block this: the 60-second close lockout, fetching a fresh book on every order, and a 2-second simulated keeper delay. After the delay, the order fills at the worse of the two books.

## Live mode

In live mode the user's wallet signs every trade, and your backend never holds keys or funds. The backend's job is to gate access, build orders with your API key, check the transaction, and relay it.

1. The app sends `POST /live/orders` with `marketId`, `isYes`, and `depositMicro`.
2. The backend checks the session, the age confirmation, the region, and the $5 to $250 Forecast limit.
3. The backend calls Jupiter `POST /orders` with the user's wallet as `ownerPubkey` and USDC as `depositMint`. The response holds an unsigned transaction plus `orderCostUsd` and `estimatedTotalFeeUsd`.
4. The backend simulates the transaction and checks that the user is the fee payer, only expected programs are called, and the only outflow is the deposit. If anything else shows up, reject it.
5. The app shows cost, fee, and maximum payout, then asks the wallet to sign through Mobile Wallet Adapter.
6. The app returns the signed transaction. The backend submits it to `POST /execute` with the build's `execution.context`, then polls `GET /orders/status/{orderPubkey}` until it's `filled` or `failed`.
7. To sell early, use `DELETE /positions/{positionPubkey}`, which returns a sell transaction signed the same way.

**Payouts.** Forecast rounds settle automatically, with no claim step. For other markets later, show a Claim button when `claimable` is true and call `POST /positions/{positionPubkey}/claim`. Jupiter's keepers claim on the winner's behalf after 24 hours if the user doesn't.

**Region gating is your job.** Jupiter blocks US and South Korean IPs. Because your backend makes the calls, Jupiter sees your server's IP, not the user's. You have to check the user's IP yourself before step 3, and host the backend outside the blocked regions. IP checks can be beaten with a VPN, so also require the user to confirm their country in the terms they accept before enabling live mode.

**Responsible-use basics.** Add an 18+ confirmation, a clear risk notice on the first live trade, optional daily loss limits, and a visible switch back to paper mode. Paper credits can never be bought, sold, or converted to anything of value.

## Workers and jobs

Five background jobs keep paper mode in step with the real markets. Run them in one worker process to start. Keep all Jupiter calls behind one rate-limited client, because keyless calls are capped at 0.5 per second and your key's tier has its own limit.

| Job | Runs | What it does |
| --- | --- | --- |
| Round watcher | Every 15 s | Finds the current and next Forecast round (`provider=bisonfi`, `tag=15m`) and caches them for the app |
| Market sync | Every 5 s for markets with open positions or viewers; every 60 s otherwise | Refreshes prices, `status`, and `result` in `markets` |
| Paper settlement | Every 30 s | Settles open paper positions on markets that are `closed` with a result, or `cancelled` |
| Equity snapshots | Every 5 min | Values each account at the bid and writes `equity_snapshots` and ranks |
| Season rollover | At season end | Freezes trading, takes the final ranking, awards badges, opens the next season |

**The proven badge** goes to players who finish the season above their starting balance, with at least 20 settled trades. The trade minimum stops a few lucky early bets from earning it. Live order status is polled on demand after each submit, so it doesn't need a scheduled job.

## Security checklist

- [ ] Jupiter API key lives only on the server; never in the APK, never in client logs; rotation plan ready
- [ ] Sign-In With Solana through Mobile Wallet Adapter, with a nonce and expiry; short-lived session tokens
- [ ] Per-wallet and per-IP rate limits on every proxy endpoint
- [ ] Every Jupiter transaction simulated and checked before the user is asked to sign (fee payer, program list, token outflows)
- [ ] Paper fills happen only on the server; the client sends intent (market, side, amount), never prices
- [ ] Idempotency key on every order, so retries can't double-fill
- [ ] Ledger is append-only; balances are derived; `CHECK (cash_micro >= 0)` enforced in the database
- [ ] Paper and live ledgers fully separate, with no path from one to the other
- [ ] Sybil resistance for any prize season: minimum wallet age or SOL balance to rank, or Seeker-only leaderboards
- [ ] Response-shape tests on the Jupiter adapter, with an alert when the beta API changes

## Build order

Paper mode ships first and live mode sits behind a feature flag until the checks above pass. That's about four weeks for one developer.

1. **Week 1:** backend skeleton, Jupiter adapter, round watcher, and market sync. Record real orderbooks to disk for tests.
2. **Week 2:** paper engine (fills, fees, settlement) and the ledger, tested by replaying the recorded books.
3. **Week 3:** Expo app with wallet sign-in, the round screen, paper trading, positions, and the leaderboard.
4. **Week 4:** live mode behind the flag, with region and age gates and transaction checks. Then submit to the dApp Store.

## Open questions

- Does `GET /orderbook` return depth for Forecast (`bisonfi`) markets? If not, paper fills use the buy price from `GET /markets/{marketId}` plus a fixed slippage estimate.
- Does Forecast use the same fee schedule as the Polymarket and Kalshi markets?
- What request rate does your API key tier allow?
- What are the rules for real-money prediction products in the countries you'll launch live mode in? Check this with someone qualified before enabling it.
- How long should a season run? Two weeks is the working assumption.

## Sources

- [Jupiter Prediction Market API overview](https://developers.jup.ag/docs/prediction/index.md): endpoints, fees table, settlement, regions
- [How to build a prediction market app on Solana](https://developers.jup.ag/docs/guides/how-to-build-a-prediction-market-app-on-solana.md): order, position, and market response shapes
- [Events & Markets](https://developers.jup.ag/docs/prediction/events-and-markets.md): orderbook format and trading status
- [Jupiter Forecast](https://developers.jup.ag/docs/prediction/forecast): 15-minute BTC rounds and the $5 to $250 order limit

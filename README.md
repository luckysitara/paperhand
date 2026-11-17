# Paperhands

A mobile game for the Solana dApp Store. Players call whether Bitcoin closes up or down in Jupiter Forecast's 15-minute rounds. Paper mode uses 10,000 fake USDC per season with a leaderboard. Live mode trades the same rounds with real USDC, signed in the player's own wallet.

```
paperhands/
  backend/   Node 22 + Fastify + Postgres. Paper engine, Jupiter proxy, workers.
  mobile/    Expo SDK 58 (React Native 0.88) Android app with Mobile Wallet Adapter.
  docker-compose.yml
```

## How it fits together

- **Paper orders** never leave the server. The engine fetches the real Jupiter price (and orderbook, if the market has one), waits 2 seconds like a keeper would, prices again, and fills at whichever price was worse for the player. It charges Jupiter's fee curve and writes everything to an append-only ledger.
- **Live orders** are built by Jupiter through our server (the API key never ships in the APK). The server checks the transaction (player pays the fee, no unexpected signers, and a mainnet simulation shows the wallet spends no more than the deposit) before the player signs. After signing, the server relays only the exact message it checked.
- **Workers** sync rounds every 10 s, settle paper positions every 30 s, snapshot the leaderboard every 5 min, and roll the season over when it ends (awarding "proven" and "champion" badges).

## Run it locally

### Backend

```bash
cd backend
cp .env.example .env          # add JUPITER_API_KEY and a SESSION_SECRET
cd .. && docker compose up --build
curl localhost:8080/health
```

Without Docker: run Postgres yourself, then `npm install`, `npm run dev` (API) and `npm run dev:worker` in a second terminal. The server applies migrations on start.

Before launch, run the probe once with your key (from a machine outside the US and South Korea):

```bash
npm run probe -- <your wallet pubkey>
```

It confirms Jupiter's live responses parse, reports whether Forecast markets have an orderbook, and compares Jupiter's quoted fee with the paper fee formula. It never signs or sends anything.

Tests: `npm test` (44 tests: fee table, fills, settlement, ledger, sign-in, live-mode gates and transaction checks).

### Mobile

MWA needs native code, so use a development build, not Expo Go.

```bash
cd mobile
npm install
EXPO_PUBLIC_API_URL=http://<your-computer-ip>:8080 npx expo run:android   # needs Android SDK
# or build in the cloud:
npx eas-cli@latest build -p android --profile development
npx expo start --dev-client
```

Test on a Seeker, Saga or any Android phone with a mobile wallet (Phantom, Solflare, Seed Vault). An emulator has no wallet to connect.

## Deploy

1. **Backend.** Deploy the Docker image twice from one build: the API (`node dist/server.js`) and one worker (`node dist/worker.js`). Use managed Postgres. Host it outside the US and South Korea; Jupiter blocks those IPs and it sees your server's IP.
2. **Put the API behind Cloudflare** (or another CDN that adds the player's country header). Live mode refuses requests with no country header.
3. **Set production env:** `SESSION_SECRET`, `JUPITER_API_KEY`, a paid `SOLANA_RPC_URL`, `NODE_ENV=production`. Leave `LIVE_ENABLED=false` at first.
4. **Build the APK:** set `EXPO_PUBLIC_API_URL` in `mobile/eas.json`, then
   ```bash
   npx eas-cli@latest build -p android --profile dapp-store
   ```
   Use a release signing key that is separate from any test builds, and back it up. Losing it means you can't ship updates to the same listing.
5. **Submit to the dApp Store** through Solana Mobile's publishing flow ([docs](https://docs.solanamobile.com/dapp-publishing/policy)). `mobile/assets/store-icon-512.png` is the listing icon; you'll also need screenshots, a privacy policy URL, and a short description that says plainly which mode uses real money.

## Before turning on live mode

- [ ] Get qualified advice on real-money prediction products in each country you'll allow.
- [ ] Run `npm run probe` with a funded test wallet and compare fees.
- [ ] Place a few $5 live orders end to end on a real phone and wallet.
- [ ] Confirm the RPC used for simulation is reliable; if simulation can't run, live orders fail closed.
- [ ] Then set `LIVE_ENABLED=true`. Set it back to `false` to stop all live trading instantly.

## Known limits

- Jupiter's Prediction API is in beta. All parsing lives in `backend/src/jupiter/client.ts`, so a breaking change is a one-file fix.
- The paper fee formula (7% × contracts × price × (1 − price), rounded up to the cent) is derived from Jupiter's published table and matches every row; Forecast may use a different schedule. The probe checks this.
- Only Forecast BTC rounds are wired into the app. The engine and data model already handle general YES/NO markets.
- The rate limiter is in memory, which is fine for one API instance. Move it to Redis if you run several.
- Open paper positions don't carry into a new season; they settle into the old season's account.

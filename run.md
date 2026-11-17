I'll read the actual config files first so the steps match what's in the project.

# Paperhands: setup, run, build, and test on your Android phone

This guide assumes you're starting from `paperhands.zip`. Parts 1–4 run the backend on your computer. Parts 5–6 expose it to your phone through a Cloudflare tunnel. Parts 7–9 get the app onto your phone and test it.

I couldn't run these steps end to end in this sandbox. They're written from the project's own config files, so the first run is the real test. If something fails, send me the exact error and the step number.

---

## Part 0: What you need

| Item | Why | Get it |
|---|---|---|
| Computer (macOS, Windows, or Linux) | Runs the backend and builds the app | — |
| Docker Desktop (easiest) **or** Node 22 + Postgres 17 | Database and API | docker.com/products/docker-desktop, or nodejs.org |
| Node.js 22 | Runs the mobile tooling | nodejs.org (LTS 22.x) |
| Jupiter API key | Market data for rounds | developers.jup.ag/portal (free sign-up) |
| Expo account (free) | Cloud builds of the APK | expo.dev/signup |
| cloudflared | Public HTTPS address for your computer | Part 5 |
| Android phone (Android 8+) | Test device | — |
| Solana wallet app on the phone | Signing in | Phantom, Solflare, or Seed Vault (Seeker) |

Paper mode needs no SOL and no real money. Live mode stays off for all of this.

---

## Part 1: Unzip and get the keys

1. Unzip `paperhands.zip`. You should see `backend/`, `mobile/`, `docker-compose.yml`, and `README.md`.
2. Open a terminal in the unzipped `paperhands` folder. Every command below assumes that folder unless it says otherwise.
3. Copy the environment template:

   ```bash
   cd backend
   cp .env.example .env
   ```

   On Windows PowerShell, use `Copy-Item .env.example .env`.

4. Open `backend/.env` in a text editor and set these two values:

   - `JUPITER_API_KEY=` paste your key from developers.jup.ag/portal.
   - `SESSION_SECRET=` paste a random string of at least 32 characters. Generate one with `openssl rand -hex 32` on macOS/Linux, or use any password generator on Windows.

   Leave everything else as it is. In particular, keep `LIVE_ENABLED=false`.

5. Go back to the project root:

   ```bash
   cd ..
   ```

---

## Part 2: Start the backend (Option A: Docker, recommended)

1. Make sure Docker Desktop is running.
2. From the project root:

   ```bash
   docker compose up --build
   ```

   The first build takes a few minutes. It starts three containers: `db` (Postgres), `api` (port 8080), and `worker` (syncs rounds every 10 seconds and settles positions). Migrations run automatically when the API starts.

3. Leave this terminal open. Open a second terminal for the checks below.

**If port 5432 or 8080 is already in use**, stop whatever is using it, or change the left-hand port in `docker-compose.yml` (for example `"8081:8080"`).

**Changing `backend/.env` later**: restart the API with `docker compose up -d --build api worker`.

### Option B: without Docker

Only use this if Docker won't run.

1. Start a local Postgres 17 with user `paperhands`, password `paperhands`, and database `paperhands`. Set `DATABASE_URL=postgres://paperhands:paperhands@localhost:5432/paperhands` in `backend/.env`. The `.env.example` already has this value.
2. In a terminal:

   ```bash
   cd backend
   npm install
   npm run dev
   ```

3. In a second terminal, start the worker:

   ```bash
   cd backend
   npm run dev:worker
   ```

---

## Part 3: Check the backend works

In a third terminal:

```bash
curl http://localhost:8080/health
# expect: {"ok":true}

curl http://localhost:8080/config
# expect: liveEnabled false, orderMinMicro 5000000, orderMaxMicro 250000000 ...

curl http://localhost:8080/rounds/current
# expect: a list of BTC rounds after about 10-20 seconds
```

If `/rounds/current` comes back empty, the worker is not syncing. Check the worker's logs:

- `docker compose logs worker` for Docker, or the worker terminal for Option B.
- Errors about the API key mean `JUPITER_API_KEY` is wrong or missing in `backend/.env`. Restart the containers after fixing it.
- Blocked or 403 responses from Jupiter mean your computer's IP is in a restricted region. Jupiter blocks US and South Korea. Nigeria is not blocked.

---

## Part 4: Run the tests (optional, but good to confirm the build)

```bash
cd backend
npm install        # skip if you already did this in Part 2 Option B
npm test
```

Expected: **44 passing tests**. The tests use an in-memory Postgres, so they don't touch your real database.

Typecheck:

```bash
npm run typecheck
```

Expected: no output. Then check the app code:

```bash
cd ../mobile
npm install
npm run typecheck
```

Expected: no output.

---

## Part 5: Open a public address with cloudflared

Your phone can't reach `localhost`, so the tunnel gives your computer a public HTTPS address. Cloudflare's "quick tunnel" needs no account. The address changes each time you start it, which is fine for testing.

### 5a. Install cloudflared

- **macOS** (Homebrew): `brew install cloudflared`
- **Windows** (PowerShell): `winget install --id Cloudflare.cloudflared`
- **Linux** (Debian/Ubuntu): download the `.deb` from github.com/cloudflare/cloudflared/releases, then run `sudo dpkg -i cloudflared-linux-amd64.deb`

Check it installed:

```bash
cloudflared --version
```

If Windows says the command isn't found, close and reopen the terminal.

### 5b. Start the tunnel

Keep the backend running (Part 2), then in a new terminal:

```bash
cloudflared tunnel --url http://localhost:8080
```

After a few seconds it prints a box like this:

```
Your quick Tunnel has been created! Visit it at:
https://random-words-1234.trycloudflare.com
```

**Copy that `https://…trycloudflare.com` address.** This is your `API_URL` for the rest of the guide. Keep this terminal open. If you close it, the address stops working.

### 5c. Test the tunnel

From any terminal, replacing the address with yours:

```bash
curl https://random-words-1234.trycloudflare.com/health
# expect: {"ok":true}
```

If this works, your phone can reach the backend. If the tunnel prints an error about connecting to `localhost:8080`, the backend isn't running yet. Go back to Part 2.

---

## Part 6: Set up the phone

1. On the phone, open **Settings → Developer options** and turn on **USB debugging** if you plan to use a cable. This isn't required for the APK install below.
2. Install a Solana wallet app if you don't have one: Phantom or Solflare from the Play Store, or use Seed Vault on a Seeker. Create or import a wallet in that app. You don't need any SOL for paper mode.
3. Make sure the phone and your computer are on the **same Wi-Fi network**. Metro (the development server) needs this.

---

## Part 7: Log in to EAS and build the test app

The app runs as a **development build**. That's a normal Android app that loads its JavaScript from your computer. You build it once, then reuse it.

Note on Expo's build system: it builds the Android app in the cloud, not on your computer. You don't need the Android SDK.

From the `mobile` folder:

```bash
cd mobile
npx eas-cli@latest login
```

Sign in with your Expo account. Then:

```bash
npx eas-cli@latest build -p android --profile development
```

What to expect:

- It asks whether to create a new Android keystore. Answer **yes**. Expo stores it for you.
- It uploads the project, builds for about 10–20 minutes, and prints a download link. You can watch progress at expo.dev.
- When it's done, it shows a QR code and a link.

### Install the APK on your phone

1. Open the build link on the phone (or scan the QR code with the phone's camera).
2. Download the APK.
3. Open the downloaded file. Android will ask you to allow installs from this source. Allow it, then tap **Install**.
4. Open the app once so it's registered. It may show a connection error until Part 8 is running. That's expected.

Do this once. You only rebuild if you change native code or the build config. JavaScript changes don't need a rebuild.

---

## Part 8: Run the app and connect it to your backend

Keep the backend and the tunnel running (Parts 2 and 5). Then, in the `mobile` folder:

**macOS / Linux:**

```bash
cd mobile
EXPO_PUBLIC_API_URL=https://random-words-1234.trycloudflare.com npx expo start --dev-client -c
```

**Windows PowerShell:**

```powershell
cd mobile
$env:EXPO_PUBLIC_API_URL="https://random-words-1234.trycloudflare.com"
npx expo start --dev-client -c
```

Replace the address with yours. `-c` clears Metro's cache so the new address is picked up.

Metro prints a QR code and a `exp://` address.

### Load the app on the phone

1. Open the **Paperhands** app you installed in Part 7. It shows the Expo dev client screen.
2. Tap **Scan QR code** (or enter the `exp://` address Metro printed, if your version asks for it).
3. Scan the QR code from the terminal. The app downloads the JavaScript from your computer and opens.

**If it can't find the Metro server**, the phone isn't on the same Wi-Fi as the computer, or Windows Firewall is blocking Node. Allow Node.js on private networks when Windows asks, or see Troubleshooting below.

---

## Part 9: Test the app

Work through this list in order.

### Sign in
1. The app opens on the sign-in screen. Tap **Sign in with wallet**.
2. Your wallet app opens. Approve the sign-in message.
3. You should land on the Play screen.

Sign-in failures:
- *"Sign-in failed"* usually means the wallet signed a message that expired. Tap again. Nonces expire after 5 minutes.
- If sign-in never returns to the app, check that the wallet app is installed and not in another mode.

### Rounds and the dial
4. The Play screen shows a round dial with the time left and Up/Down odds.
5. The odds should update every few seconds.
6. If the screen says there are no rounds, see Troubleshooting. Check the worker is running.

### Paper trading
7. Pick **Up** or **Down**, choose a stake between $5 and $100, and tap to place the bet.
8. The Positions tab shows the open position.
9. Tap **Sell now** on a position. It should close and return cash.
10. The balance starts at 10,000 paper USDC.
11. Wait for a round to end. The position settles and the result shows in Positions.
12. Check the Leaderboard tab. Your name appears after the first snapshot (every 5 minutes).

### Profile and live mode
13. The Profile tab shows your progress toward the proven badge (20 settled trades in the season).
14. Live mode should show as **unavailable**. `LIVE_ENABLED=false` is intentional. Don't turn it on for this test.

### Backend-side check
15. In the terminal running the API, you should see request logs as you use the app.

---

## Part 10: Daily routine when you come back

You don't need to rebuild the APK each time. Just start three things:

1. Backend: `docker compose up` (or `npm run dev` and `npm run dev:worker`).
2. Tunnel: `cloudflared tunnel --url http://localhost:8080`. **It prints a new address each time.**
3. App: `EXPO_PUBLIC_API_URL=<new address> npx expo start --dev-client -c` in `mobile/`.

Then scan the QR code in the Paperhands app again.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| App says "Network request failed" or can't reach the server | Metro started without the tunnel address, or the tunnel is closed | Restart Metro with the current `EXPO_PUBLIC_API_URL` and `-c`. Check `curl <tunnel>/health` works. |
| Scanning the QR code does nothing or times out | Phone is not on the same Wi-Fi, or firewall blocks Metro | Match Wi-Fi networks. On Windows, allow Node.js through the firewall on private networks. |
| Rounds list is empty | Worker not running, bad API key, or Jupiter blocks your IP | `docker compose logs worker`. Check `JUPITER_API_KEY`. Confirm your computer is not in US or South Korea. |
| `/health` works locally but not through the tunnel | Tunnel pointed at the wrong port | Use `--url http://localhost:8080` exactly. |
| Sign-in returns "Sign-in failed" every time | Wrong system clock on the phone or computer, or `SESSION_SECRET` changed after sign-in | Sync the clocks. Sign out and sign in again. |
| Too many attempts (429) | Rate limit: 10 sign-in attempts per minute per IP | Wait a minute. |
| Port 5432 is already in use | Local Postgres running | Stop it, or change the port in `docker-compose.yml`. |
| Change to `backend/.env` has no effect | Container still running old config | `docker compose up -d --build api worker` |
| No wallet app opens on sign-in | No Solana wallet installed on the phone | Install Phantom or Solflare. |
| Expo asks you to log in or fails with an auth error | Not logged in to Expo | `npx eas-cli@latest login` |
| APK won't install | "Install unknown apps" blocked for your browser or file manager | Allow it in Settings for that app, then retry. |
| App shows old behaviour after a code change | Metro cache | Restart with `-c`. |

For any Jupiter issue, run the probe from a machine outside US and South Korea. It checks the live responses and fee formula:

```bash
cd backend
JUPITER_API_KEY=your-key npm run probe -- YOUR_WALLET_ADDRESS
```

It never signs or sends anything. Send me the output if the rounds, fees, or orderbook look wrong, since the parsing hasn't been tested against the live API yet.

---

## Optional: a standalone preview APK (no Metro)

Use this when you want an APK that doesn't need your computer running Metro. It bakes the API address into the build, so **you must rebuild whenever the address changes**.

1. Edit `mobile/eas.json` and change the `preview` profile's `EXPO_PUBLIC_API_URL` to your tunnel address (or a permanent domain).
2. Build it:

   ```bash
   cd mobile
   npx eas-cli@latest build -p android --profile preview
   ```

3. Install from the link it prints, as in Part 7. The app still needs your backend running and reachable, so the tunnel must stay up.

Use the development build for day-to-day testing. Use the preview build for showing the app to someone else.

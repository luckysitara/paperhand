interface Tick { t: number; p: number }

const MAX_AGE_MS = 20 * 60 * 1000;
const POLL_MS = 3_000;

let ticks: Tick[] = [];
let timer: ReturnType<typeof setInterval> | null = null;

async function seed() {
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=0.0417', { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return;
    const data = (await res.json()) as { prices: [number, number][] };
    ticks = data.prices.map(([t, p]) => ({ t, p: Math.round(p * 100) / 100 }));
  } catch { /* will fill from polls */ }
}

async function poll() {
  try {
    const res = await fetch('https://api.mexc.com/api/v3/ticker/price?symbol=BTCUSDT', { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return;
    const data = (await res.json()) as { price: string };
    const now = Date.now();
    const price = Math.round(parseFloat(data.price) * 100) / 100;
    ticks.push({ t: now, p: price });
    const cutoff = now - MAX_AGE_MS;
    ticks = ticks.filter((t) => t.t >= cutoff);
  } catch { /* network hiccup, skip */ }
}

export function startPriceFeed() {
  if (timer) return;
  void seed().then(() => void poll());
  timer = setInterval(() => void poll(), POLL_MS);
}

export function stopPriceFeed() {
  if (timer) { clearInterval(timer); timer = null; }
}

export function getTicks(from?: number, to?: number): Tick[] {
  let result = ticks;
  if (from != null) result = result.filter((t) => t.t >= from);
  if (to != null) result = result.filter((t) => t.t <= to);
  return result;
}

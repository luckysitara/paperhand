/** All amounts arrive from the API as micro-unit strings (1_000_000 = $1 or 1 contract). */
export type Micro = string;

const M = 1_000_000n;

export function toMicro(dollars: number): Micro {
  return String(Math.round(dollars * 100) * 10_000);
}

export function usd(micro: Micro | bigint | null | undefined, opts: { sign?: boolean; cents?: boolean } = {}): string {
  if (micro === null || micro === undefined) return '–';
  const v = BigInt(micro);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const cents = (a + 5_000n) / 10_000n;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (cents % 100n).toString().padStart(2, '0');
  const body = opts.cents === false ? `$${whole}` : `$${whole}.${frac}`;
  if (neg) return `−${body}`;
  return opts.sign && v > 0n ? `+${body}` : body;
}

/** Price in micro-USD as cents, e.g. 520000 -> "52¢". */
export function cents(micro: Micro | bigint | null | undefined): string {
  if (micro === null || micro === undefined) return '–';
  return `${Math.round(Number(BigInt(micro)) / 10_000)}¢`;
}

export function contracts(micro: Micro | bigint): string {
  const v = BigInt(micro);
  const whole = v / M;
  const frac = ((v % M) / 10_000n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
}

/** Jupiter's fee curve, for previews only; the server computes the real fill. */
export function estimateBuy(depositDollars: number, priceMicro: Micro | null) {
  if (!priceMicro) return null;
  const p = Number(priceMicro) / 1e6;
  if (p <= 0 || p >= 1) return null;
  // Solve c*p + ceil_cents(0.07*c*p*(1-p)) <= deposit, approximately.
  let c = Math.floor((depositDollars / (p * (1 + 0.07 * (1 - p)))) * 100) / 100;
  const fee = (n: number) => Math.ceil(0.07 * n * p * (1 - p) * 100) / 100;
  while (c > 0 && c * p + fee(c) > depositDollars) c = Math.round((c - 0.01) * 100) / 100;
  return { contracts: c, fee: fee(c), payout: c, profitIfRight: c - depositDollars };
}

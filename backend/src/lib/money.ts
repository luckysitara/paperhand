export const MICRO = 1_000_000n;

/** Parse any numeric API/DB value into bigint micro units without float loss. */
export function big(v: unknown): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error(`expected integer, got ${v}`);
    return BigInt(v);
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  throw new Error(`cannot parse ${String(v)} as integer`);
}

/** "0.0100" dollars -> 10000 micro. Exact decimal parse, no floats. */
export function dollarsToMicro(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6})\d*)?$/.exec(s.trim());
  if (!m) throw new Error(`bad dollar string ${s}`);
  const frac = (m[2] ?? '').padEnd(6, '0');
  return BigInt(m[1]) * MICRO + BigInt(frac);
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error('divisor must be positive');
  if (a <= 0n) return -((-a) / b);
  return (a + b - 1n) / b;
}

export function fmtUsd(micro: bigint): string {
  const neg = micro < 0n;
  const a = neg ? -micro : micro;
  const cents = (a + 5_000n) / 10_000n;
  return `${neg ? '-' : ''}$${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

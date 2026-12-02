export const microToUsd = (v: number | string | null | undefined) =>
  v === null || v === undefined || v === "" ? null : Number(v) / 1_000_000;

export function usd(n: number | null | undefined, digits = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function pct(n: number | null | undefined, digits = 1) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export function cents(priceUsd: number | null | undefined) {
  if (priceUsd === null || priceUsd === undefined) return "—";
  return `${Math.round(priceUsd * 100)}¢`;
}

export function compactUsd(micro: string | number | undefined) {
  const v = microToUsd(micro ?? null);
  if (v === null) return "—";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

const THUMB_COLORS = ["#C7F284", "#00BEF0", "#F25F5C", "#A78BFA", "#F59E0B", "#3FD17F", "#FB7185", "#38BDF8"];
export function thumbBg(title: string) {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = ((h << 5) - h + title.charCodeAt(i)) | 0;
  return THUMB_COLORS[Math.abs(h) % THUMB_COLORS.length];
}

export function timeLeft(unixSec: number) {
  const s = unixSec - Date.now() / 1000;
  if (s <= 0) return "closed";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 7) {
    const dt = new Date(unixSec * 1000);
    const mo = dt.toLocaleString(undefined, { month: "short" });
    const yr = dt.getFullYear();
    return yr > new Date().getFullYear() ? `${mo} ${yr}` : mo;
  }
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

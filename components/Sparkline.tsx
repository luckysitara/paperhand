"use client";
import { useEffect, useState } from "react";
import { marketPriceHistory, type PricePoint } from "@/lib/api";

export default function Sparkline({ marketId, height = 40 }: { marketId: string; height?: number }) {
  const [pts, setPts] = useState<PricePoint[] | null>(null);

  useEffect(() => {
    let alive = true;
    marketPriceHistory(marketId, "1d")
      .then((d) => alive && setPts(d))
      .catch(() => {});
    return () => { alive = false; };
  }, [marketId]);

  if (!pts || pts.length < 2) return null;

  const prices = pts.map((p) => p.p);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 0.01;
  const w = 120;
  const h = height;
  const pad = 2;

  const toX = (i: number) => (i / (pts.length - 1)) * w;
  const toY = (p: number) => pad + (h - pad * 2) - ((p - min) / range) * (h - pad * 2);

  const up = pts[pts.length - 1].p >= pts[0].p;
  const stroke = up ? "var(--green)" : "var(--red)";
  const fillStop = up ? "rgba(63,209,127," : "rgba(242,95,92,";

  // Smooth bezier path
  let d = `M${toX(0).toFixed(1)},${toY(prices[0]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const x0 = toX(i - 1), y0 = toY(prices[i - 1]);
    const x1 = toX(i), y1 = toY(prices[i]);
    const cx = (x0 + x1) / 2;
    d += ` C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }

  const area = d + ` L${w},${h} L0,${h} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="sparkline" preserveAspectRatio="none">
      <defs>
        <linearGradient id={`sg-${marketId}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={`${fillStop}0.3)`} />
          <stop offset="100%" stopColor={`${fillStop}0)`} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg-${marketId})`} />
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

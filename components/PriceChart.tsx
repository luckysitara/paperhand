"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { marketPriceHistory, type PricePoint } from "@/lib/api";

const RANGES = ["1h", "6h", "1d", "1w", "all"] as const;
type Range = (typeof RANGES)[number];

const W = 600;
const H = 280;
const PAD_T = 12;
const PAD_B = 28;
const PAD_L = 44;
const PAD_R = 8;
const CHART_H = H - PAD_T - PAD_B;
const CHART_W = W - PAD_L - PAD_R;

function fmt(ts: number, range: Range) {
  const d = new Date(ts * 1000);
  if (range === "1h" || range === "6h" || range === "1d")
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function toXFor(len: number) {
  return (i: number) => PAD_L + (i / (len - 1)) * CHART_W;
}

export default function PriceChart({ marketId }: { marketId: string }) {
  const [range, setRange] = useState<Range>("1d");
  const [pts, setPts] = useState<PricePoint[] | null>(null);
  const [hover, setHover] = useState<{ x: number; idx: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    let alive = true;
    setPts(null);
    marketPriceHistory(marketId, range)
      .then((d) => alive && setPts(d))
      .catch(() => alive && setPts([]));
    return () => { alive = false; };
  }, [marketId, range]);

  const onMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement> | React.TouchEvent<SVGSVGElement>) => {
      if (!pts?.length || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
      const pxX = clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, (pxX / rect.width * W - PAD_L) / CHART_W));
      const idx = Math.max(0, Math.min(pts.length - 1, Math.round(ratio * (pts.length - 1))));
      const toX = toXFor(pts.length);
      setHover({ x: toX(idx), idx });
    },
    [pts]
  );

  if (!pts) {
    return (
      <div className="chart-wrap">
        <div className="chart-ranges">
          {RANGES.map((r) => (
            <button key={r} className={r === range ? "on" : ""} onClick={() => setRange(r)}>{r.toUpperCase()}</button>
          ))}
        </div>
        <div className="chart-skeleton" />
      </div>
    );
  }
  if (!pts.length) return null;

  const prices = pts.map((p) => p.p);
  const minP = Math.max(0, Math.min(...prices) - 0.03);
  const maxP = Math.min(1, Math.max(...prices) + 0.03);
  const pRange = maxP - minP || 0.01;

  const toX = toXFor(pts.length);
  const toY = (p: number) => PAD_T + CHART_H - ((p - minP) / pRange) * CHART_H;

  // Bezier curve path for smooth line
  let linePath = `M${toX(0).toFixed(1)},${toY(pts[0].p).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const x0 = toX(i - 1), y0 = toY(pts[i - 1].p);
    const x1 = toX(i), y1 = toY(pts[i].p);
    const cx = (x0 + x1) / 2;
    linePath += ` C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  const areaPath = linePath + `L${toX(pts.length - 1).toFixed(1)},${H - PAD_B}L${PAD_L},${H - PAD_B}Z`;

  const last = pts[pts.length - 1];
  const first = pts[0];
  const up = last.p - first.p >= 0;
  const stroke = up ? "var(--green)" : "var(--red)";
  const fillId = up ? "chart-grad-up" : "chart-grad-down";

  const hPt = hover ? pts[hover.idx] : null;

  // Y-axis labels at smart intervals
  const yTicks: number[] = [];
  const step = pRange > 0.5 ? 0.25 : pRange > 0.2 ? 0.1 : 0.05;
  const start = Math.ceil(minP / step) * step;
  for (let v = start; v <= maxP; v += step) {
    if (v > minP + 0.01 && v < maxP - 0.01) yTicks.push(v);
  }

  // Time axis labels
  const ticks = 5;
  const timeLabels: Array<{ x: number; label: string }> = [];
  for (let i = 0; i < ticks; i++) {
    const idx = Math.round((i / (ticks - 1)) * (pts.length - 1));
    timeLabels.push({ x: toX(idx), label: fmt(pts[idx].t, range) });
  }

  return (
    <div className="chart-wrap">
      <div className="chart-head">
        <div className="chart-hover-info">
          {hPt ? (
            <>
              <span className="chart-hover-pct">{Math.round(hPt.p * 100)}%</span>
              <span className="chart-hover-date">{fmt(hPt.t, range)}</span>
            </>
          ) : (
            <>
              <span className="chart-hover-pct">{Math.round(last.p * 100)}%</span>
              <span className="chart-hover-date">current</span>
            </>
          )}
        </div>
        <div className="chart-ranges">
          {RANGES.map((r) => (
            <button key={r} className={r === range ? "on" : ""} onClick={() => setRange(r)}>
              {r.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="chart-svg"
        onMouseMove={onMove}
        onTouchMove={onMove}
        onMouseLeave={() => setHover(null)}
        onTouchEnd={() => setHover(null)}
      >
        <defs>
          <linearGradient id="chart-grad-up" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--green)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--green)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="chart-grad-down" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--red)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--red)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Y-axis grid + labels */}
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W - PAD_R} y1={toY(v)} y2={toY(v)} stroke="var(--line)" strokeWidth="0.5" strokeDasharray="4,4" />
            <text x={PAD_L - 8} y={toY(v) + 3.5} textAnchor="end" fill="var(--muted-2)" fontSize="10" fontFamily="inherit">
              {Math.round(v * 100)}%
            </text>
          </g>
        ))}

        <path d={areaPath} fill={`url(#${fillId})`} />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />

        {hover && hPt && (
          <>
            <line x1={hover.x} x2={hover.x} y1={PAD_T} y2={H - PAD_B} stroke="var(--muted-2)" strokeWidth="0.5" strokeDasharray="3,3" />
            <circle cx={hover.x} cy={toY(hPt.p)} r="4" fill={stroke} stroke="var(--bg)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </>
        )}

        {timeLabels.map((tl, i) => (
          <text key={i} x={tl.x} y={H - 6} textAnchor="middle" fill="var(--muted-2)" fontSize="10" fontFamily="inherit">
            {tl.label}
          </text>
        ))}
      </svg>
    </div>
  );
}

"use client";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Suspense, useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { listEvents, searchEvents, listDegenRounds, type DegenRound, getMarket, livePositions, phoenixPositions, buildClosePosition, executeSigned, buildClaim, buildPerpMarketOrder } from "@/lib/api";
import { findPerpForEvent, baseOf } from "@/lib/pairs";
import { usePerps, useMode } from "@/components/Providers";
import { usePaper, paperBuyPrediction, paperOpenPerp, paperClosePerp, paperClosePrediction, paperReset, paperAddFunds, paperWithdraw, perpPnl, STARTING_BALANCE, type PaperPrediction } from "@/lib/paper";
import { sendPhoenixInstructions, signAndSendBase64, signBase64Tx, solscan } from "@/lib/solana";
import { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { cents, compactUsd, microToUsd, pct, timeLeft, usd } from "@/lib/format";
import type { JupMarket, JupPosition, PhoenixPosition } from "@/lib/types";
import { useWatchlist, toggleWatch, removeWatch } from "@/lib/watchlist";
import Sparkline from "@/components/Sparkline";
import TokenIcon from "@/components/TokenIcon";
import { usePythPrices, useOpenPrices } from "@/lib/pyth";
import { usePmAmmTrading } from "@/lib/pmamm";
import type { Category, JupEvent, PhoenixMarket, PhoenixStats } from "@/lib/types";

const TVChart = dynamic(() => import("@/components/TVChart"), { ssr: false });
const WalletMultiButton = dynamic(() => import("@solana/wallet-adapter-react-ui").then(m => m.WalletMultiButton), { ssr: false });

const CATEGORIES: Category[] = ["all", "crypto", "economics", "tech", "politics", "sports", "culture", "esports", "finance", "weather", "mentions"];
type Feed = "trending" | "live" | "new" | "degen" | "perps" | "portfolio";
type TimeFilter = "live" | "daily" | "weekly" | "monthly" | "yearly";

interface TradeEntry {
  id: string;
  asset: string;
  side: "up" | "down" | "yes" | "no";
  action: "bought" | "sold";
  amount: number;
  price: number;
  wallet: string;
  time: number;
  market: string;
  imageUrl?: string;
}

function DegenCountdown({ to }: { to: number }) {
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(iv);
  }, []);
  const left = Math.max(0, to - now);
  if (left <= 0) return <span className="degen-cd" style={{ color: "var(--muted)" }}>Ended</span>;
  const m = Math.floor(left / 60);
  const s = Math.floor(left % 60);
  return <span className={`degen-cd ${left < 30 ? "urgent" : ""}`}>{m}:{s.toString().padStart(2, "0")}</span>;
}

function ago(ts: number) {
  const s = Math.floor(Date.now() / 1000 - ts);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

function fmtPrice(n: number): string {
  if (n >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 5 });
}

const ASSET_COLORS: Record<string, string> = {
  BTC: "#f7931a", ETH: "#8b5cf6", SOL: "#00d2be", XRP: "#00aaee",
  BNB: "#f0b90b", HYPE: "#6366f1", JUP: "#c7f284", DOGE: "#c3a634",
};

const chartHistoryCache: Record<string, { t: number; p: number }[]> = {};

function LiveChart({ asset, price, priceToBeat }: { asset: string; price: number | null; priceToBeat?: number | null }) {
  const color = ASSET_COLORS[asset] ?? "#00d2be";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  if (!chartHistoryCache[asset]) chartHistoryCache[asset] = [];
  const rangeRef = useRef<{ lo: number; hi: number } | null>(null);
  const lastPriceRef = useRef<number | null>(null);
  const beatRef = useRef<number | null>(null);

  if (price && price > 0) lastPriceRef.current = price;
  beatRef.current = priceToBeat ?? null;

  useEffect(() => {
    const iv = setInterval(() => {
      const p = lastPriceRef.current;
      if (p == null) return;
      chartHistoryCache[asset].push({ t: Date.now(), p });
      const cutoff = Date.now() - 65_000;
      chartHistoryCache[asset] = chartHistoryCache[asset].filter(h => h.t > cutoff);
    }, 1000);
    return () => clearInterval(iv);
  }, [asset]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf: number;
    const cr = parseInt(color.slice(1, 3), 16);
    const cg = parseInt(color.slice(3, 5), 16);
    const cb = parseInt(color.slice(5, 7), 16);

    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) { raf = requestAnimationFrame(draw); return; }
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) { raf = requestAnimationFrame(draw); return; }
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const priceToBeat = beatRef.current;

      const now = Date.now();
      const lp = lastPriceRef.current;
      const stored = chartHistoryCache[asset] ?? [];
      const pts = lp != null ? [...stored, { t: now, p: lp }] : stored;
      const rightPad = 56;
      const topPad = 10;
      const bottomPad = 20;
      const chartW = w - rightPad;
      const chartH = h - topPad - bottomPad;

      if (pts.length < 2) {
        ctx.fillStyle = "rgba(255,255,255,0.25)";
        ctx.font = "11px Inter, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Waiting for data...", w / 2, h / 2);
        raf = requestAnimationFrame(draw);
        return;
      }

      const timeSpan = 20_000;
      const minT = now - timeSpan;

      const visible = pts.filter(p => p.t >= minT);
      const prices = (visible.length > 1 ? visible : pts).map(p => p.p);
      let targetLo = Math.min(...prices);
      let targetHi = Math.max(...prices);
      if (priceToBeat) {
        targetLo = Math.min(targetLo, priceToBeat);
        targetHi = Math.max(targetHi, priceToBeat);
      }
      const mid = (targetHi + targetLo) / 2;
      const minRange = mid * 0.001;
      const rawRange = targetHi - targetLo;
      const paddedRange = Math.max(rawRange * 1.6, minRange);
      targetLo = mid - paddedRange / 2;
      targetHi = mid + paddedRange / 2;

      if (!rangeRef.current) {
        rangeRef.current = { lo: targetLo, hi: targetHi };
      } else {
        const ease = 0.06;
        rangeRef.current.lo += (targetLo - rangeRef.current.lo) * ease;
        rangeRef.current.hi += (targetHi - rangeRef.current.hi) * ease;
      }
      const { lo, hi } = rangeRef.current;

      const toX = (t: number) => ((t - minT) / timeSpan) * chartW;
      const toY = (p: number) => topPad + (1 - (p - lo) / (hi - lo)) * chartH;

      const mapped = pts.map(pt => ({ x: toX(pt.t), y: toY(pt.p) }));

      // MonotoneX (Fritsch-Carlson) — solid line, no overshoot
      const drawMonotone = (ctx: CanvasRenderingContext2D, points: { x: number; y: number }[]) => {
        if (points.length < 2) return;
        ctx.moveTo(points[0].x, points[0].y);
        if (points.length === 2) { ctx.lineTo(points[1].x, points[1].y); return; }
        const n = points.length;
        const dx: number[] = [], dy: number[] = [], m: number[] = [];
        for (let i = 0; i < n - 1; i++) {
          dx.push(points[i + 1].x - points[i].x);
          dy.push(points[i + 1].y - points[i].y);
          m.push(dy[i] / (dx[i] || 1));
        }
        const tg: number[] = [m[0]];
        for (let i = 1; i < n - 1; i++) tg.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
        tg.push(m[n - 2]);
        for (let i = 0; i < n - 1; i++) {
          if (Math.abs(m[i]) < 1e-12) { tg[i] = 0; tg[i + 1] = 0; continue; }
          const a = tg[i] / m[i], b = tg[i + 1] / m[i], s = a * a + b * b;
          if (s > 9) { const f = 3 / Math.sqrt(s); tg[i] = f * a * m[i]; tg[i + 1] = f * b * m[i]; }
        }
        for (let i = 0; i < n - 1; i++) {
          const d = dx[i] / 3;
          ctx.bezierCurveTo(points[i].x + d, points[i].y + tg[i] * d, points[i + 1].x - d, points[i + 1].y - tg[i + 1] * d, points[i + 1].x, points[i + 1].y);
        }
      };

      const lastPt = pts[pts.length - 1];
      const lastX = toX(lastPt.t);
      const lastY = toY(lastPt.p);

      // Gradient fill
      const grad = ctx.createLinearGradient(0, topPad, 0, topPad + chartH);
      grad.addColorStop(0, `rgba(${cr},${cg},${cb},0.20)`);
      grad.addColorStop(0.6, `rgba(${cr},${cg},${cb},0.06)`);
      grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.beginPath();
      drawMonotone(ctx, mapped);
      ctx.lineTo(lastX, topPad + chartH);
      ctx.lineTo(mapped[0].x, topPad + chartH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Solid price line
      ctx.beginPath();
      drawMonotone(ctx, mapped);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();

      // Price-to-beat: dashed horizontal line
      if (priceToBeat) {
        const beatY = toY(priceToBeat);
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.5)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, beatY);
        ctx.lineTo(chartW, beatY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Live dot
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(lastX, lastY, 6, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.3)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Horizontal dash from dot to y-axis label
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},0.25)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      ctx.lineTo(chartW, lastY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Y-axis labels
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.font = "10px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      for (let i = 0; i <= 4; i++) {
        const p = lo + (i / 4) * (hi - lo);
        ctx.fillText(`$${fmtPrice(p)}`, chartW + 4, toY(p) + 3);
      }

      // X-axis time labels
      ctx.fillStyle = "rgba(255,255,255,0.3)";
      ctx.textAlign = "center";
      for (let i = 0; i <= 4; i++) {
        const t = minT + (i / 4) * timeSpan;
        const d = new Date(t);
        const hh = d.getHours(); const h12 = hh % 12 || 12;
        ctx.fillText(`${h12}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")} ${hh >= 12 ? "PM" : "AM"}`, toX(t), h - 4);
      }

      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvasRef} className="degen-live-chart" />;
}

function DegenRoundCard({ round, currentPrice, priceToBeat, onClick }: {
  round: DegenRound;
  currentPrice: number | null;
  priceToBeat: number | null;
  onClick?: () => void;
}) {
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(iv);
  }, []);
  const expired = now >= round.closeTime;
  const diff = currentPrice && priceToBeat ? currentPrice - priceToBeat : null;
  const isUp = diff !== null ? diff >= 0 : null;
  const upPct = Math.round(round.upPrice * 100);
  const downPct = Math.round(round.downPrice * 100);
  const noLiquidity = (upPct === 100 && downPct === 0) || (upPct === 0 && downPct === 100);

  return (
    <div className={`degen-round-card ${expired ? "degen-round-expired" : ""}`} onClick={onClick} style={onClick ? { cursor: "pointer" } : undefined}>
      <div className="drc-head">
        <div className="drc-head-left">
          <TokenIcon symbol={round.asset} size={28} />
          <span className="drc-title">{round.asset} Up or Down {round.window}m</span>
        </div>
        <div className="drc-head-right">
          <DegenCountdown to={round.closeTime} />
          <span className={`jup-window-badge w${round.window}`}>{round.window}m</span>
        </div>
      </div>
      {expired && diff !== null ? (
        <div className="dd-result-card">
          <span className={`dd-result-outcome ${isUp ? "up" : "down"}`}>
            Outcome: {isUp ? "▲ Up" : "▼ Down"}
          </span>
          <span className="dd-result-label">
            Final: ${currentPrice ? fmtPrice(currentPrice) : "—"} (beat: ${priceToBeat ? fmtPrice(priceToBeat) : "—"})
          </span>
        </div>
      ) : currentPrice ? (
        <div className="drc-prices">
          <div className="drc-price-col">
            <span className="drc-label" title="Pyth price when this round opened">Price to beat ⓘ</span>
            <span className="drc-val">{priceToBeat ? fmtPrice(priceToBeat) : "—"}</span>
          </div>
          <div className="drc-price-col right">
            <span className="drc-label">
              Current price
              {diff !== null && (
                <span className={`jup-diff ${isUp ? "pos" : "neg"}`}>
                  {" "}{isUp ? "▲" : "▼"} ${Math.abs(diff).toFixed(Math.abs(diff) >= 1 ? 2 : 4)}
                </span>
              )}
            </span>
            <span className="drc-val current" style={{ color: ASSET_COLORS[round.asset] ?? "var(--text)" }}>{fmtPrice(currentPrice)}</span>
          </div>
        </div>
      ) : null}
      <div className="drc-actions">
        {noLiquidity && !expired ? (
          <span className="dd-no-liq" style={{ gridColumn: "1 / -1", textAlign: "center" }}>No liquidity</span>
        ) : (
          <>
            <button className="jup-btn up" disabled={expired}>Up {upPct}¢</button>
            <button className="jup-btn down" disabled={expired}>Down {downPct}¢</button>
          </>
        )}
      </div>
    </div>
  );
}

function DegenDetailCountdown({ to }: { to: number }) {
  const [left, setLeft] = useState(Math.max(0, to - Date.now() / 1000));
  useEffect(() => {
    const iv = setInterval(() => setLeft(Math.max(0, to - Date.now() / 1000)), 1000);
    return () => clearInterval(iv);
  }, [to]);
  const m = Math.floor(left / 60);
  const s = Math.floor(left % 60);
  return (
    <div className="dd-countdown">
      <span className="dd-cd-num">{m.toString().padStart(2, "0")}</span>
      <div className="dd-cd-unit">MIN</div>
      <span className="dd-cd-num">{s.toString().padStart(2, "0")}</span>
      <div className="dd-cd-unit">SECS</div>
    </div>
  );
}

function DegenDetail({ round, stats, perpMarkets, onBack }: {
  round: DegenRound;
  stats: Record<string, { mark_price: number; oracle_price?: number; prev_day_mark_price: number }>;
  perpMarkets: { symbol: string }[];
  onBack: () => void;
}) {
  const [betAmount, setBetAmount] = useState<number | "">(100);
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [tradeMode, setTradeMode] = useState<"paper" | "onchain">("paper");
  const paper = usePaper();
  const pmamm = usePmAmmTrading();
  const [ammMarketPda, setAmmMarketPda] = useState<string | null>(null);
  const [ammCreating, setAmmCreating] = useState(false);
  const [ammStatus, setAmmStatus] = useState<string | null>(null);

  const detailAssets = useMemo(() => [round.asset], [round.asset]);
  const pyth = usePythPrices(detailAssets);
  const detailRounds = useMemo(() => [round], [round]);
  const openPricesDetail = useOpenPrices(detailRounds);

  const price = useMemo(() => {
    if (pyth[round.asset]) return pyth[round.asset];
    for (const pm of perpMarkets) {
      const base = baseOf(pm.symbol);
      const s = stats[pm.symbol];
      if (base === round.asset && s) return s.oracle_price ?? s.mark_price ?? null;
    }
    return null;
  }, [perpMarkets, stats, round.asset, pyth]);

  const priceToBeat = openPricesDetail[round.roundId] ?? null;

  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(iv);
  }, []);
  const expired = now >= round.closeTime;

  const diff = price && priceToBeat ? price - priceToBeat : null;
  const isUp = diff !== null ? diff >= 0 : null;
  const openDate = new Date(round.openTime * 1000);
  const closeDate = new Date(round.closeTime * 1000);
  const fmt12 = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  const upPct = Math.round(round.upPrice * 100);
  const downPct = Math.round(round.downPrice * 100);
  const noLiquidity = (upPct === 100 && downPct === 0) || (upPct === 0 && downPct === 100);
  const amt = typeof betAmount === "number" ? betAmount : 0;

  const placeBet = async (side: "up" | "down") => {
    if (amt <= 0) return;
    if (tradeMode === "onchain") {
      if (!pmamm.client || !ammMarketPda) {
        setAmmStatus("No market available. Create one first.");
        return;
      }
      setAmmStatus(`Placing ${side} bet on-chain...`);
      const trade = await pmamm.placeBet(round.roundId, ammMarketPda, side, amt / 100);
      if (trade) {
        setAmmStatus(`Traded! ${trade.tokensOut.toFixed(2)} tokens. Sig: ${trade.signature.slice(0, 8)}...`);
      } else {
        setAmmStatus(pmamm.lastError ?? "Trade failed");
      }
      return;
    }
    try {
      paperBuyPrediction({
        marketId: round.roundId, eventId: round.roundId,
        title: `${round.asset} Up or Down ${round.window}m`,
        isYes: side === "up", entryPrice: side === "up" ? round.upPrice : round.downPrice,
        usd: amt / 100,
      });
    } catch {}
  };

  const createAmmMarket = async () => {
    if (!pmamm.client || ammCreating) return;
    setAmmCreating(true);
    setAmmStatus("Creating pm-AMM market on devnet...");
    try {
      const { createDegenMarket } = await import("@/lib/pmamm");
      const result = await createDegenMarket(pmamm.client, round.asset, round.window, 50);
      setAmmMarketPda(result.marketPda);
      setAmmStatus(`Market created! ${result.marketPda.slice(0, 8)}...`);
      await fetch("/api/pmamm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "register-market", roundId: round.roundId, marketPda: result.marketPda }),
      });
    } catch (e) {
      setAmmStatus(`Failed: ${(e as Error).message}`);
    }
    setAmmCreating(false);
  };

  return (
    <div className="degen-detail">
      <button className="degen-detail-back" onClick={onBack}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
        Back
      </button>

      <div className="dd-grid">
        {/* LEFT: header + chart + buttons */}
        <div className="dd-left">
          <div className="degen-detail-header">
            <TokenIcon symbol={round.asset} size={36} />
            <div className="dd-header-text">
              <h2 className="degen-detail-title">{round.asset} Up or Down {round.window}m</h2>
              <span className="degen-detail-sub">
                {openDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, {fmt12(openDate)}-{fmt12(closeDate)}
              </span>
            </div>
            <span className={`jup-window-badge w${round.window}`}>{round.window}m</span>
            {expired ? (
              <span className="dd-expired-badge">Ended</span>
            ) : (
              <span className="degen-detail-live-badge"><span className="srt-live-dot" /> Live</span>
            )}
          </div>

          <div className="dd-price-row">
            <div>
              <span className="drc-label" title="Pyth price when this round opened. The market settles on Chainlink, which can differ by a few cents.">Price to beat ⓘ</span>
              <span className="drc-val">{priceToBeat ? fmtPrice(priceToBeat) : "—"}</span>
            </div>
            <div style={{ textAlign: "right" }}>
              <span className="drc-label">
                Current price
                {diff !== null && (
                  <span className={`jup-diff ${isUp ? "pos" : "neg"}`}>
                    {" "}{isUp ? "▲" : "▼"} ${Math.abs(diff).toFixed(diff > 100 ? 2 : 4)}
                  </span>
                )}
              </span>
              <span className="drc-val current" style={{ color: ASSET_COLORS[round.asset] ?? "var(--text)" }}>
                {price ? fmtPrice(price) : "—"}
              </span>
            </div>
            <DegenDetailCountdown to={round.closeTime} />
          </div>

          <div className="degen-detail-chart">
            <LiveChart asset={round.asset} price={price} priceToBeat={priceToBeat} />
          </div>

          {expired && diff !== null ? (
            <div className="dd-result-card">
              <span className={`dd-result-outcome ${isUp ? "up" : "down"}`}>
                Outcome: {isUp ? "▲ Up" : "▼ Down"}
              </span>
              <span className="dd-result-label">
                Final: ${price ? fmtPrice(price) : "—"} vs beat: ${priceToBeat ? fmtPrice(priceToBeat) : "—"}
              </span>
            </div>
          ) : noLiquidity ? (
            <div className="dd-result-card">
              <span className="dd-result-label">No liquidity — spread unavailable</span>
            </div>
          ) : (
            <div className="degen-detail-actions">
              <button className="jup-btn up large" onClick={() => placeBet("up")} disabled={expired}>Up {upPct}¢</button>
              <button className="jup-btn down large" onClick={() => placeBet("down")} disabled={expired}>Down {downPct}¢</button>
            </div>
          )}
        </div>

        {/* RIGHT: trade panel (Jupiter-style) */}
        <div className="dd-panel">
          <div className="dd-panel-head">
            <TokenIcon symbol={round.asset} size={24} />
            <div>
              <div className="dd-panel-title">{round.asset} Up or Down {round.window}m</div>
              <div className="dd-panel-side">Buy {tradeMode === "onchain" ? "on pm-AMM" : "Paper"}</div>
            </div>
          </div>

          {/* Paper / On-chain toggle */}
          <div className="dd-mode-toggle">
            <button className={tradeMode === "paper" ? "dd-mode-btn active" : "dd-mode-btn"} onClick={() => setTradeMode("paper")}>Paper</button>
            <button className={tradeMode === "onchain" ? "dd-mode-btn active" : "dd-mode-btn"} onClick={() => setTradeMode("onchain")}>On-chain (Devnet)</button>
          </div>

          {tradeMode === "onchain" && (
            <div className="dd-amm-info">
              <div className="dd-amm-wallet">
                <span className="dd-amm-label">Burner Wallet</span>
                <span className="dd-amm-val">{pmamm.pubkey ? `${pmamm.pubkey.slice(0, 4)}...${pmamm.pubkey.slice(-4)}` : "..."}</span>
                {!pmamm.funded && <button className="dd-amm-fund-btn" onClick={pmamm.fund} disabled={pmamm.loading}>Fund 1,000 mUSDC</button>}
                {pmamm.funded && <span className="dd-amm-funded">Funded</span>}
              </div>
              {!ammMarketPda && (
                <button className="dd-amm-create-btn" onClick={createAmmMarket} disabled={ammCreating || !pmamm.funded}>
                  {ammCreating ? "Creating..." : "Create pm-AMM Market"}
                </button>
              )}
              {ammMarketPda && (
                <div className="dd-amm-market">
                  <span className="dd-amm-label">Market</span>
                  <a href={`https://solscan.io/account/${ammMarketPda}?cluster=devnet`} target="_blank" rel="noopener" className="dd-amm-link">
                    {ammMarketPda.slice(0, 6)}...{ammMarketPda.slice(-4)}
                  </a>
                </div>
              )}
              {ammStatus && <div className="dd-amm-status">{ammStatus}</div>}
            </div>
          )}

          <div className="dd-panel-tabs">
            <button className={orderType === "market" ? "dd-tab active" : "dd-tab"} onClick={() => setOrderType("market")}>Market</button>
            <button className={orderType === "limit" ? "dd-tab active" : "dd-tab"} onClick={() => setOrderType("limit")}>Limit</button>
            <div className="dd-panel-amount-box">
              <input
                type="number" value={betAmount} onChange={e => setBetAmount(e.target.value === "" ? "" : Number(e.target.value))}
                min={1} className="dd-panel-amount-input" placeholder="100"
              />
              <span className="dd-panel-cent">¢</span>
            </div>
          </div>

          <div className="dd-panel-pay">
            <div className="dd-panel-pay-label">You&apos;re paying <span className="muted">
              {tradeMode === "onchain"
                ? (pmamm.funded ? "1,000 mUSDC (devnet)" : "Fund wallet first")
                : (paper.balance > 0 ? `◎ ${(paper.balance / 100).toFixed(0)} USDC` : "")}
            </span></div>
            <div className="dd-panel-pay-row">
              <div className="dd-panel-token">
                <svg width="18" height="18" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#2775CA"/><text x="16" y="21" textAnchor="middle" fill="#fff" fontSize="14" fontWeight="700">$</text></svg>
                {tradeMode === "onchain" ? "mUSDC" : "USDC"}
              </div>
              <span className="dd-panel-pay-val">{(amt / 100).toFixed(2)}</span>
            </div>
          </div>

          <div className="dd-panel-odds">
            <span>Odds</span>
            <span>{upPct}¢</span>
          </div>

          <button className="dd-panel-submit" onClick={() => placeBet("up")} disabled={amt <= 0 || expired || (tradeMode === "onchain" && (!ammMarketPda || pmamm.busy))}>
            {expired ? "Round Ended"
              : pmamm.busy ? "Sending tx..."
              : tradeMode === "onchain" && !ammMarketPda ? "Create Market First"
              : amt > 0 ? `Buy Up · ${(amt / 100).toFixed(2)} ${tradeMode === "onchain" ? "mUSDC" : "USDC"}` : "Enter Amount"}
          </button>

          {tradeMode === "onchain" && pmamm.trades.length > 0 && (
            <div className="dd-panel-related">
              <div className="dd-panel-related-title">Recent On-chain Trades</div>
              {pmamm.trades.slice(0, 5).map(t => (
                <div key={t.signature} className="dd-panel-event">
                  <span className={t.side === "up" ? "pos" : "neg"}>{t.side.toUpperCase()}</span>{" "}
                  {t.amountUsdc.toFixed(2)} mUSDC → {t.tokensOut.toFixed(2)} tokens{" "}
                  <a href={`https://solscan.io/tx/${t.signature}?cluster=devnet`} target="_blank" rel="noopener" style={{ color: "var(--cyan)", fontSize: 11 }}>tx</a>
                </div>
              ))}
            </div>
          )}

          {tradeMode === "paper" && (
            <div className="dd-panel-related">
              <div className="dd-panel-related-title">Related Events</div>
              {["What price will Bitcoin hit in 2026?", "What price will Ethereum hit in 2026?", "What price will Solana hit in 2026?"].map(e => (
                <div key={e} className="dd-panel-event">{e}</div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DegenSections({ rounds, stats, perpMarkets, onSelectRound }: {
  rounds: DegenRound[];
  stats: Record<string, { mark_price: number; oracle_price?: number; prev_day_mark_price: number }>;
  perpMarkets: { symbol: string }[];
  onSelectRound?: (round: DegenRound) => void;
}) {
  const roundAssets = useMemo(() => [...new Set(rounds.map(r => r.asset))], [rounds]);
  const pyth = usePythPrices(roundAssets);
  const openPrices = useOpenPrices(rounds);

  const assetPriceMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const pm of perpMarkets) {
      const base = baseOf(pm.symbol);
      const s = stats[pm.symbol];
      if (s) m[base] = s.oracle_price ?? s.mark_price;
    }
    for (const [a, p] of Object.entries(pyth)) m[a] = p;
    return m;
  }, [perpMarkets, stats, pyth]);

  const assets = useMemo(() => {
    const seen = new Set(rounds.map(r => r.asset));
    const priority = ["BTC", "SOL", "ETH"];
    const ordered = priority.filter(a => seen.has(a));
    for (const a of seen) if (!priority.includes(a)) ordered.push(a);
    return ordered;
  }, [rounds]);

  if (rounds.length === 0) {
    return <div className="muted" style={{ padding: 24 }}>No active rounds.</div>;
  }

  return (
    <div className="degen-sections">
      {assets.map(asset => {
        const assetRounds = rounds.filter(r => r.asset === asset);
        const r5 = assetRounds.find(r => r.window === 5 && r.status === "live") ?? assetRounds.find(r => r.window === 5);
        const r15 = assetRounds.find(r => r.window === 15 && r.status === "live") ?? assetRounds.find(r => r.window === 15);
        const price = assetPriceMap[asset] ?? null;
        const name = ({ BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana", HYPE: "Hyperliquid", JUP: "Jupiter", XRP: "XRP", BNB: "BNB", DOGE: "Dogecoin" } as Record<string,string>)[asset] ?? asset;

        return (
          <div key={asset} className="degen-asset-section">
            <div className="degen-asset-label">
              <TokenIcon symbol={asset} size={22} />
              <span>{name}</span>
              <span className="degen-asset-line" style={{ background: ASSET_COLORS[asset] ?? "var(--lime)" }} />
            </div>
            <div className="degen-asset-row">
              <div className="degen-chart-col">
                <LiveChart asset={asset} price={price} priceToBeat={r5 ? (openPrices[r5.roundId] ?? null) : r15 ? (openPrices[r15.roundId] ?? null) : null} />
              </div>
              <div className="degen-cards-col">
                {r5 && <DegenRoundCard round={r5} currentPrice={price} priceToBeat={openPrices[r5.roundId] ?? null} onClick={onSelectRound ? () => onSelectRound(r5) : undefined} />}
                {r15 && <DegenRoundCard round={r15} currentPrice={price} priceToBeat={openPrices[r15.roundId] ?? null} onClick={onSelectRound ? () => onSelectRound(r15) : undefined} />}
                {!r5 && !r15 && <div className="muted" style={{ padding: 16 }}>No rounds for {asset}</div>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function useLiveTrades(): TradeEntry[] {
  const [trades, setTrades] = useState<TradeEntry[]>([]);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/jup/trades", { cache: "no-store" })
        .then(r => (r.ok ? r.json() : null))
        .then((body: { data?: JupTrade[] } | null) => {
          if (!alive || !body?.data) return;
          setTrades(body.data.slice(0, 30).map(toTradeEntry));
        })
        .catch(() => {});
    load();
    const iv = setInterval(load, 5000);
    return () => { alive = false; clearInterval(iv); };
  }, []);

  return trades;
}

interface JupTrade {
  id: string; ownerPubkey: string; marketId: string; timestamp: number;
  action: "buy" | "sell"; side: "yes" | "no";
  eventTitle: string; marketTitle: string; amountUsd: string; priceUsd: string; eventImageUrl?: string;
}

function toTradeEntry(t: JupTrade): TradeEntry {
  let price = Number(t.priceUsd);
  let amountUsd = Number(t.amountUsd);
  if (price > 1) { price /= 1_000_000; amountUsd /= 1_000_000; }
  const mt = (t.marketTitle ?? "").trim().toLowerCase();
  const side: TradeEntry["side"] =
    mt === "up" ? (t.side === "yes" ? "up" : "down")
    : mt === "down" ? (t.side === "yes" ? "down" : "up")
    : t.side;
  const ts = t.timestamp > 1e12 ? t.timestamp / 1000 : t.timestamp;
  const w = t.ownerPubkey ?? "";
  return {
    id: t.id,
    asset: "",
    side,
    action: t.action === "sell" ? "sold" : "bought",
    amount: price > 0 ? amountUsd / price : 0,
    price,
    wallet: w.length > 8 ? `${w.slice(0, 3)}...${w.slice(-3)}` : w,
    time: ts,
    market: t.eventTitle && t.marketTitle && !["up", "down", "yes", "no"].includes(mt) ? `${t.eventTitle} · ${t.marketTitle}` : t.eventTitle,
    imageUrl: t.eventImageUrl,
  };
}

function PerpsView({
  perpMarkets,
  stats,
  query,
  degenRounds,
}: {
  perpMarkets: PhoenixMarket[];
  stats: Record<string, PhoenixStats>;
  query: string;
  degenRounds: DegenRound[];
}) {
  const CRYPTO_SYMBOLS = ["SOL-USD", "BTC-USD", "ETH-USD", "ZEC-USD", "HYPE-USD", "JUP-USD", "NEAR-USD", "BNB-USD"];
  const STOCK_SYMBOLS = ["ANT-USD", "SNDK-USD", "SPCX-USD", "SKHYNIX-USD"];
  const PERP_SYMBOLS = [...CRYPTO_SYMBOLS, ...STOCK_SYMBOLS];
  const JLP_MARKETS = new Set(["SOL-USD", "BTC-USD", "ETH-USD"]);
  const DEFAULT_MAX_LEV: Record<string, number> = {
    "SOL-USD": 250, "BTC-USD": 250, "ETH-USD": 250,
    "ZEC-USD": 50, "HYPE-USD": 25, "JUP-USD": 20,
    "NEAR-USD": 50, "BNB-USD": 50,
    "ANT-USD": 20, "SNDK-USD": 20, "SPCX-USD": 20, "SKHYNIX-USD": 20,
  };
  const [selected, setSelected] = useState<string>("SOL-USD");
  const [perpFilter, setPerpFilter] = useState<"all" | "favourite" | "crypto" | "stock">("all");
  const [favourites, setFavourites] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try { return new Set(JSON.parse(localStorage.getItem("perp-favs") || "[]")); } catch { return new Set(); }
  });
  const [tradeSide, setTradeSide] = useState<"long" | "short">("long");
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [tradeAmount, setTradeAmount] = useState("");
  const [leverage, setLeverage] = useState(5);
  const [posTab, setPosTab] = useState<"positions" | "orders" | "history" | "funding">("positions");
  const [lockLeverage, setLockLeverage] = useState(false);
  const [showTpSl, setShowTpSl] = useState(false);
  const [showPredictions, setShowPredictions] = useState(true);
  const [perpQuery, setPerpQuery] = useState("");
  const { mode } = useMode();
  const paper = usePaper();
  const isPaper = mode === "paper";

  const filtered = useMemo(() => {
    let syms = PERP_SYMBOLS;
    if (perpFilter === "crypto") syms = CRYPTO_SYMBOLS;
    else if (perpFilter === "stock") syms = STOCK_SYMBOLS;
    const sq = perpQuery.toLowerCase();
    if (sq) syms = syms.filter(s => s.toLowerCase().includes(sq));
    if (perpFilter === "favourite") syms = syms.filter(s => favourites.has(s));
    syms = syms.filter(s => CRYPTO_SYMBOLS.includes(s) || stats[s]?.mark_price);
    return syms.map(s => {
      const m = perpMarkets.find(pm => pm.symbol === s);
      return { symbol: s, displayName: m?.displayName, marketStatus: "active", leverageTiers: m?.leverageTiers, metadata: m?.metadata } as PhoenixMarket;
    });
  }, [perpMarkets, perpQuery, perpFilter, favourites, stats]);

  const sel = stats[selected];
  const selMarket = perpMarkets.find(m => m.symbol === selected);
  const maxLev = selMarket?.leverageTiers?.[0]?.maxLeverage ?? selMarket?.leverageTiers?.[0]?.max_leverage ?? DEFAULT_MAX_LEV[selected] ?? 20;
  const base = baseOf(selected);

  const degenForWidget = useMemo(() => {
    const live = degenRounds.filter(r => r.status === "live");
    const seen = new Set<string>();
    const diverse: DegenRound[] = [];
    const baseFirst = live.find(r => r.asset === base);
    if (baseFirst) { diverse.push(baseFirst); seen.add(base); }
    for (const r of live) {
      if (diverse.length >= 3) break;
      if (!seen.has(r.asset)) { diverse.push(r); seen.add(r.asset); }
    }
    if (diverse.length < 3) {
      for (const r of live) {
        if (diverse.length >= 3) break;
        if (!diverse.includes(r)) diverse.push(r);
      }
    }
    return diverse;
  }, [base, degenRounds]);

  const toggleFav = useCallback((sym: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavourites(prev => {
      const next = new Set(prev);
      if (next.has(sym)) next.delete(sym); else next.add(sym);
      try { localStorage.setItem("perp-favs", JSON.stringify([...next])); } catch {}
      return next;
    });
  }, []);

  const dayHigh = sel ? Math.max(sel.mark_price, sel.prev_day_mark_price) * 1.003 : 0;
  const dayLow = sel ? Math.min(sel.mark_price, sel.prev_day_mark_price) * 0.997 : 0;

  const amt = parseFloat(tradeAmount) || 0;
  const entryPrice = sel?.mark_price ?? 0;
  const liqPrice = tradeSide === "long"
    ? entryPrice * (1 - 1 / leverage)
    : entryPrice * (1 + 1 / leverage);

  return (
    <div className="perps-view">
      {/* Full-width stats bar (Jupiter-style) */}
      <div className="perps-topbar">
        <div className="perps-tb-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input placeholder="Search markets" value={perpQuery} onChange={e => setPerpQuery(e.target.value)} />
        </div>
        <div className="perps-tb-sep" />
        <div className="perps-tb-market">
          <TokenIcon symbol={base} title={base} size={24} />
          <span className="perps-tb-name">{base}</span>
          <span className={`perps-tb-badge ${JLP_MARKETS.has(selected) ? "jlp" : "beta"}`}>{JLP_MARKETS.has(selected) ? "JLP" : "Beta"}</span>
          <span className="perps-tb-badge">{maxLev}x</span>
        </div>
        {sel && (
          <div className="perps-tb-stats">
            <div className="perps-tb-stat">
              <span className="perps-tb-label">Mark Price</span>
              <span className={`perps-tb-val ${sel.mark_price >= sel.prev_day_mark_price ? "pos" : "neg"}`}>${fmtPrice(sel.mark_price)}</span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">24H Change</span>
              <span className={`perps-tb-val ${sel.mark_price >= sel.prev_day_mark_price ? "pos" : "neg"}`}>
                {pct(((sel.mark_price - sel.prev_day_mark_price) / sel.prev_day_mark_price) * 100)}
              </span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">24H Vol</span>
              <span className="perps-tb-val">{compactUsd(sel.day_volume_usd * 1e6)}</span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">24H High</span>
              <span className="perps-tb-val">${fmtPrice(dayHigh)}</span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">24H Low</span>
              <span className="perps-tb-val">${fmtPrice(dayLow)}</span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">Available Liq.</span>
              <span className="perps-tb-val">{compactUsd(sel.mark_price * (sel.open_interest ?? 0))}</span>
            </div>
            <div className="perps-tb-stat">
              <span className="perps-tb-label">Borrow Rate</span>
              <span className="perps-tb-val">{(Math.abs(sel.current_funding_rate) * 100).toFixed(4)}% / hr</span>
            </div>
          </div>
        )}
        <button className="perps-tb-more" title="More options">⋮</button>
      </div>

      {/* Left: Market list */}
      <div className="perps-list-panel">
        <div className="perps-list-filters">
          {(["all", "favourite", "crypto", "stock"] as const).map(f => (
            <button key={f} className={perpFilter === f ? "cat on" : "cat"} onClick={() => setPerpFilter(f)}>
              {f === "all" ? "All" : f === "favourite" ? "Favourite" : f === "crypto" ? "Crypto" : "Stock"}
            </button>
          ))}
        </div>
        <div className="perps-list-head">
          <span>Market / 24h vol</span>
          <span>Price / 24h change</span>
        </div>
        <div className="perps-list-scroll">
          {filtered.map(m => {
            const s = stats[m.symbol];
            const price = s?.mark_price;
            const chg = s && s.prev_day_mark_price ? ((s.mark_price - s.prev_day_mark_price) / s.prev_day_mark_price) * 100 : null;
            const b = baseOf(m.symbol);
            const ml = m.leverageTiers?.[0]?.maxLeverage ?? m.leverageTiers?.[0]?.max_leverage ?? DEFAULT_MAX_LEV[m.symbol] ?? 20;
            return (
              <div
                key={m.symbol}
                className={`perps-list-row ${selected === m.symbol ? "active" : ""}`}
                onClick={() => setSelected(m.symbol)}
                role="button"
                tabIndex={0}
              >
                <div className="perps-list-left">
                  <TokenIcon symbol={b} title={b} size={28} />
                  <div>
                    <div className="perps-list-name">{b}</div>
                    <div className="perps-list-meta">
                      <span className="perps-list-badge">{ml}x</span>
                      <span className={`perps-list-badge ${JLP_MARKETS.has(m.symbol) ? "jlp" : "beta"}`}>{JLP_MARKETS.has(m.symbol) ? "JLP" : "Beta"}</span>
                      <span className="muted">{compactUsd((s?.day_volume_usd ?? 0) * 1e6)}</span>
                    </div>
                  </div>
                </div>
                <div className="perps-list-right">
                  <div className="perps-list-price">{price ? `$${fmtPrice(price)}` : "—"}</div>
                  <div className={`perps-list-chg ${(chg ?? 0) >= 0 ? "pos" : "neg"}`}>
                    {chg !== null ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "—"}
                  </div>
                </div>
                <button className={`perps-fav ${favourites.has(m.symbol) ? "on" : ""}`} onClick={(e) => toggleFav(m.symbol, e)} title="Favourite">
                  {favourites.has(m.symbol) ? "★" : "☆"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Center: Chart (fills height) */}
      <div className="perps-chart-panel">
        <TVChart symbol={selected} />
      </div>

      {/* Positions drawer — spans market list + chart columns */}
      <div className="perps-pos-section">
        <div className="perps-pos-bar">
          <div className="perps-pos-tabs">
            {(["positions", "orders", "history", "funding"] as const).map(t => (
              <button key={t} className={posTab === t ? "perps-pos-tab active" : "perps-pos-tab"} onClick={() => setPosTab(t)}>
                {t === "positions" ? `Positions${isPaper && paper.perps.length > 0 ? ` (${paper.perps.length})` : ""}` : t === "orders" ? "Open Orders" : t === "history" ? "History" : "Funding History"}
              </button>
            ))}
          </div>
          <div className="perps-pos-toggles">
            <label className="perps-pos-check"><input type="checkbox" /> Positions on chart</label>
            <label className="perps-pos-check"><input type="checkbox" /> Trade Markers</label>
          </div>
        </div>
        {posTab === "positions" && (
          <div className="perps-pos-table">
            <div className="perps-pos-header">
              <span>Position</span>
              <span>Value (Ex. Fees)</span>
              <span>Entry / Mark Price</span>
              <span>Liq. Price</span>
              <span>Size</span>
              <span>Collateral</span>
              <span>TP / SL</span>
              <span>Close All</span>
            </div>
            {isPaper && paper.perps.length > 0 ? (
              <div>
                {paper.perps.map(p => {
                  const curPrice = stats[p.symbol]?.mark_price ?? p.entryPrice;
                  const pnl = p.side === "long" ? (curPrice - p.entryPrice) * p.size : (p.entryPrice - curPrice) * p.size;
                  return (
                    <div key={p.id} className="perps-pos-row">
                      <span><span className={`perps-pos-side ${p.side}`}>{p.side.toUpperCase()}</span> {baseOf(p.symbol)}-PERP</span>
                      <span>${(p.entryPrice * p.size).toFixed(2)}</span>
                      <span>${fmtPrice(p.entryPrice)} / ${fmtPrice(curPrice)}</span>
                      <span>${fmtPrice(p.side === "long" ? p.entryPrice * (1 - 1 / p.leverage) : p.entryPrice * (1 + 1 / p.leverage))}</span>
                      <span>{p.size.toFixed(4)}</span>
                      <span>${p.margin.toFixed(2)}</span>
                      <span>—</span>
                      <span><button className="perps-pos-close-btn" onClick={() => paperClosePerp(p.id, curPrice)}>Close</button></span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="perps-pos-body">
                <div className="perps-pos-empty-state">
                  <p>{isPaper ? "No open positions — place a trade to get started" : "Connect your wallet to see your trades"}</p>
                  {!isPaper && <button className="perps-pos-connect">Connect</button>}
                </div>
              </div>
            )}
          </div>
        )}
        {posTab !== "positions" && (
          <div className="perps-pos-body">
            <div className="perps-pos-empty-state">
              <p>{isPaper ? `No ${posTab === "orders" ? "open orders" : posTab === "history" ? "trade history" : "funding history"} yet` : `Connect your wallet to see your ${posTab === "orders" ? "open orders" : posTab === "history" ? "trade history" : "funding history"}`}</p>
              {!isPaper && <button className="perps-pos-connect">Connect</button>}
            </div>
          </div>
        )}
      </div>

      {/* Right: Trade panel */}
      <div className="perps-trade-panel">
        {/* Long/Short toggle */}
        <div className="perps-trade-sides">
          <button className={`perps-trade-side ${tradeSide === "long" ? "active-long" : ""}`} onClick={() => setTradeSide("long")}>Long/Buy</button>
          <button className={`perps-trade-side ${tradeSide === "short" ? "active-short" : ""}`} onClick={() => setTradeSide("short")}>Short/Sell</button>
        </div>

        {/* Market/Limit toggle */}
        <div className="perps-order-types">
          <button className={orderType === "market" ? "perps-ot active" : "perps-ot"} onClick={() => setOrderType("market")}>Market</button>
          <button className={orderType === "limit" ? "perps-ot active" : "perps-ot"} onClick={() => setOrderType("limit")}>Limit</button>
        </div>

        {/* Amount input */}
        <div className="perps-trade-field">
          <div className="perps-trade-field-head">
            <span>Amount</span>
            <span className="muted">0 {base}</span>
          </div>
          <div className="perps-trade-input-wrap">
            <input
              type="number"
              className="perps-trade-input"
              placeholder="0.00"
              value={tradeAmount}
              onChange={e => setTradeAmount(e.target.value)}
            />
            <span className="perps-trade-token">{base}</span>
          </div>
          <div className="perps-amount-actions">
            <button className="perps-amt-btn" onClick={() => { if (isPaper && sel) setTradeAmount(((paper.balance * 0.5 / sel.mark_price) * leverage).toFixed(4)); }}>HALF</button>
            <button className="perps-amt-btn" onClick={() => { if (isPaper && sel) setTradeAmount(((paper.balance * 0.95 / sel.mark_price) * leverage).toFixed(4)); }}>MAX</button>
          </div>
          {isPaper && <div className="perps-available">Available: <b>{usd(paper.balance)}</b></div>}
        </div>

        {/* Leverage slider */}
        <div className="perps-leverage">
          <div className="perps-leverage-head">
            <span className="perps-leverage-icon">⚡</span>
            <input
              type="range"
              min={1}
              max={maxLev}
              value={leverage}
              onChange={e => setLeverage(Number(e.target.value))}
              className="perps-leverage-slider"
            />
            <input
              type="number"
              className="perps-lev-input"
              min={1}
              max={maxLev}
              value={leverage}
              onChange={e => {
                const v = Math.min(maxLev, Math.max(1, Number(e.target.value) || 1));
                setLeverage(v);
              }}
            />
            <span className="perps-lev-suffix">x</span>
          </div>
          <div className="perps-leverage-marks">
            {Array.from(new Set([1, ...[0.2, 0.4, 0.6, 0.8, 1].map(p => Math.round(maxLev * p))])).map(v => (
              <button key={v} className={leverage === v ? "perps-lm active" : "perps-lm"} onClick={() => setLeverage(v)}>{v}x</button>
            ))}
          </div>
          <div className="perps-toggles">
            <label className="perps-toggle-row">
              <span>Lock leverage</span>
              <span className={lockLeverage ? "topbar-toggle on" : "topbar-toggle"} onClick={() => setLockLeverage(!lockLeverage)}>
                <span className="knob" />
              </span>
            </label>
            <label className="perps-toggle-row">
              <span>Add TP/SL</span>
              <span className={showTpSl ? "topbar-toggle on" : "topbar-toggle"} onClick={() => setShowTpSl(!showTpSl)}>
                <span className="knob" />
              </span>
            </label>
          </div>
        </div>

        {/* Trade button */}
        <button
          className={`perps-trade-btn ${tradeSide}`}
          disabled={!amt}
          onClick={() => {
            if (isPaper && amt > 0 && sel) {
              const margin = (amt * sel.mark_price) / leverage;
              paperOpenPerp({ symbol: selected, side: tradeSide, entryPrice: sel.mark_price, margin, leverage });
              setTradeAmount("");
            }
          }}
        >
          {tradeSide === "long" ? "Long/Buy" : "Short/Sell"}
        </button>

        {/* Trade details */}
        <div className="perps-trade-details">
          <div className="perps-td-row">
            <span>Entry Price</span>
            <span>{entryPrice ? `$${fmtPrice(entryPrice)}` : "—"}</span>
          </div>
          <div className="perps-td-row">
            <span>Liquidation Price</span>
            <span>{amt > 0 ? `$${fmtPrice(liqPrice)}` : "—"}</span>
          </div>
          <div className="perps-td-row">
            <span>Slippage</span>
            <span className="perps-slippage-edit">Max 1% <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></span>
          </div>
          <div className="perps-td-row">
            <span>Total Fees</span>
            <span>—</span>
          </div>
          <div className="perps-td-row sub">
            <span>borrow fees due:</span>
            <span>-</span>
          </div>
        </div>
        <div className="perps-td-expand">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m9 18 6-6-6-6" /></svg>
        </div>

        {/* Prediction Markets widget */}
        {degenForWidget.length > 0 && showPredictions && (
          <div className="perps-predict-widget">
            <div className="perps-predict-head">
              <span>Prediction Markets</span>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Link href="/degen" className="perps-predict-link">View all →</Link>
                <button className="perps-predict-close" onClick={() => setShowPredictions(false)} title="Dismiss">×</button>
              </div>
            </div>
            {degenForWidget.map(r => {
              const up = Math.round(r.upPrice * 100);
              const dn = Math.round(r.downPrice * 100);
              const total = up + dn;
              return (
                <Link key={r.roundId} href="/degen" className="perps-predict-row">
                  <TokenIcon symbol={r.asset} title={r.asset} size={20} />
                  <span className="perps-predict-name">{r.asset}</span>
                  <span className="perps-predict-live">Live · {r.window}m</span>
                  <div className="perps-predict-odds">
                    <span className="pos">Up {up}%</span>
                    <span className="neg">Down {dn}%</span>
                  </div>
                  <div className="perps-predict-bar">
                    <div className="perps-predict-bar-up" style={{ width: `${total > 0 ? (up / total) * 100 : 50}%` }} />
                  </div>
                  <span className="perps-predict-chevron">›</span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

type PortfolioTab = "overview" | "positions" | "transfer" | "watchlist";

function PortfolioView({ stats, perpMarkets, switchFeed, activeTab, setActiveTab }: { stats: Record<string, PhoenixStats>; perpMarkets: PhoenixMarket[]; switchFeed: (f: Feed) => void; activeTab: PortfolioTab; setActiveTab: (t: PortfolioTab) => void }) {
  const { mode } = useMode();
  const paper = usePaper();
  const wallet = useWallet();
  const { connection } = useConnection();
  const [markets, setMarkets] = useState<Record<string, JupMarket>>({});
  const [preds, setPreds] = useState<JupPosition[] | null>(null);
  const [perps, setPerps] = useState<PhoenixPosition[] | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; link?: string } | null>(null);
  const owner = wallet.publicKey?.toBase58();
  const isPaper = mode === "paper";

  useEffect(() => {
    if (!isPaper) return;
    let alive = true;
    const ids = [...new Set(paper.predictions.map(p => p.marketId))];
    Promise.all(ids.map(id => getMarket(id).catch(() => null))).then(list => {
      if (!alive) return;
      const m: Record<string, JupMarket> = {};
      list.forEach(x => x && (m[x.marketId] = x));
      setMarkets(m);
    });
    return () => { alive = false; };
  }, [isPaper, paper.predictions]);

  const refresh = useCallback(() => {
    if (!owner || isPaper) return;
    livePositions(owner).then(setPreds).catch(e => setErr(`Predictions: ${e.message}`));
    phoenixPositions(owner).then(setPerps).catch(() => setPerps([]));
    connection.getBalance(new PublicKey(owner)).then(l => setSolBalance(l / 1e9)).catch(() => {});
  }, [owner, isPaper, connection]);

  useEffect(() => { refresh(); const t = setInterval(refresh, 15000); return () => clearInterval(t); }, [refresh]);

  const predExit = (p: PaperPrediction): number | null => {
    const m = markets[p.marketId]; if (!m) return null;
    if (m.result) return (m.result === "yes") === p.isYes ? 1 : 0;
    return microToUsd(p.isYes ? m.pricing?.sellYesPriceUsd : m.pricing?.sellNoPriceUsd);
  };
  const predValue = paper.predictions.reduce((a, p) => a + p.contracts * (predExit(p) ?? p.entryPrice), 0);
  const perpValue = paper.perps.reduce((a, p) => { const mark = stats[p.symbol]?.mark_price; return a + p.margin + (mark ? Math.max(perpPnl(p, mark), -p.margin) : 0); }, 0);
  const equity = paper.balance + predValue + perpValue;
  const totalPnl = equity - STARTING_BALANCE;

  async function run(fn: () => Promise<string | undefined>, label: string) {
    setErr(null);
    try { const sig = await fn(); setNote({ text: `${label} done.`, link: sig ? solscan(sig) : undefined }); setTimeout(refresh, 3000); } catch (e) { setErr((e as Error).message); }
  }

  const truncAddr = owner ? `${owner.slice(0, 4)}…${owner.slice(-4)}` : "";

  return (
    <div className="pv">
      {/* Header: wallet identity + tab row */}
      <div className="pv-identity">
        <div className="pv-avatar">{owner ? owner.slice(0, 2).toUpperCase() : "?"}</div>
        <div className="pv-addr-col">
          <div className="pv-addr">{isPaper ? "Paper Account" : truncAddr}
            {!isPaper && owner && <button className="pv-copy" onClick={() => { navigator.clipboard.writeText(owner); setNote({ text: "Copied!" }); }} title="Copy address"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>}
          </div>
          <span className={`pv-badge ${isPaper ? "paper" : "live"}`}>{isPaper ? "Paper" : "Connected"}</span>
        </div>
      </div>

      <div className="pv-tabs">
        {(["overview", "positions", "transfer", "watchlist"] as PortfolioTab[]).map(t => (
          <button key={t} className={activeTab === t ? "pv-tab active" : "pv-tab"} onClick={() => setActiveTab(t)}>{t.charAt(0).toUpperCase() + t.slice(1)}</button>
        ))}
      </div>

      {err && <div className="pv-toast err">{err} <button onClick={() => setErr(null)}>&times;</button></div>}
      {note && <div className="pv-toast ok">{note.text} {note.link && <a href={note.link} target="_blank" rel="noreferrer">View tx ↗</a>} <button onClick={() => setNote(null)}>&times;</button></div>}

      {/* ===== OVERVIEW ===== */}
      {activeTab === "overview" && (
        <div className="pv-overview">
          <div className="pv-networth-card">
            <div className="pv-nw-left">
              <div className="pv-nw-label">Net Worth <span className="pv-nw-range">24h</span></div>
              <div className="pv-nw-value">{usd(isPaper ? equity : (solBalance ?? 0) * (stats["SOL-USD"]?.mark_price ?? 0))}</div>
              {isPaper && <div className="pv-nw-sub">{((equity - STARTING_BALANCE) / STARTING_BALANCE * 100).toFixed(2)}% all time</div>}
              {!isPaper && solBalance !== null && <div className="pv-nw-sub">{solBalance.toFixed(5)} SOL</div>}
              <div className={`pv-nw-change ${totalPnl >= 0 ? "pos" : "neg"}`}>{totalPnl >= 0 ? "▲" : "▼"} {usd(Math.abs(isPaper ? totalPnl : 0))} ({pct(isPaper ? (totalPnl / STARTING_BALANCE) * 100 : 0)})</div>
            </div>
            <div className="pv-nw-actions">
              <button className="pv-action-btn" onClick={() => setActiveTab("transfer")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>Receive</button>
              <button className="pv-action-btn" onClick={() => setActiveTab("transfer")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>Send</button>
              <button className="pv-action-btn" onClick={() => switchFeed("perps")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 3v18h18"/><path d="m7 16 4-8 4 4 5-6"/></svg>Trade</button>
              <button className="pv-action-btn" onClick={() => switchFeed("trending")}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>Predict</button>
            </div>
          </div>

          {/* Holdings table */}
          <div className="pv-section-row">
            <div className="pv-holdings-card">
              <div className="pv-card-head">
                <span>Top Holdings</span>
                <button className="pv-text-link" onClick={() => setActiveTab("positions")}>View all</button>
              </div>
              {isPaper ? (
                <div className="pv-table">
                  <div className="pv-table-head"><span>Position</span><span>Balance</span><span>Value</span></div>
                  <div className="pv-table-row"><span className="pv-table-asset"><span className="pv-cash-icon">$</span> Cash</span><span>{usd(paper.balance)}</span><span>{usd(paper.balance)}</span></div>
                  {paper.predictions.length > 0 && <div className="pv-table-row"><span className="pv-table-asset"><span className="pv-pred-icon">P</span> Predictions</span><span>{paper.predictions.length} pos</span><span>{usd(predValue)}</span></div>}
                  {paper.perps.length > 0 && <div className="pv-table-row"><span className="pv-table-asset"><span className="pv-perp-icon">F</span> Perps</span><span>{paper.perps.length} pos</span><span>{usd(perpValue)}</span></div>}
                </div>
              ) : (
                <div className="pv-table">
                  <div className="pv-table-head"><span>Position</span><span>Balance</span><span>Price/24h</span><span>Value</span></div>
                  {solBalance !== null && <div className="pv-table-row"><span className="pv-table-asset"><TokenIcon symbol="SOL" size={20} /> SOL</span><span>{solBalance.toFixed(5)} SOL</span><span>{usd(stats["SOL-USD"]?.mark_price)}</span><span>{usd(solBalance * (stats["SOL-USD"]?.mark_price ?? 0))}</span></div>}
                  {!owner && <div className="pv-table-empty">Connect wallet to view holdings</div>}
                </div>
              )}
            </div>

            {/* Insights sidebar */}
            <div className="pv-insights-card">
              <div className="pv-card-head"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/></svg> Insights</div>
              <div className="pv-insight-row" onClick={() => switchFeed("perps")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 3v18h18"/><path d="m7 16 4-8 4 4 5-6"/></svg><span>Trade the move with <b>Perps</b></span></div>
              <div className="pv-insight-row" onClick={() => switchFeed("trending")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg><span><b>Predict</b> an outcome</span></div>
              <div className="pv-insight-row" onClick={() => switchFeed("degen")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M16 8l-8 8"/></svg><span>Quick bets in <b>Degen</b></span></div>
            </div>
          </div>

          {isPaper && paper.closed.length > 0 && (
            <div className="pv-history-card">
              <div className="pv-card-head">Recent Activity</div>
              {paper.closed.slice(0, 5).map(c => (
                <div key={c.id} className="pv-history-row">
                  <span className="pv-history-label">{c.label}</span>
                  <span className={`pv-history-pnl ${c.pnl >= 0 ? "pos" : "neg"}`}>{c.pnl >= 0 ? "+" : ""}{usd(c.pnl)}</span>
                  <span className="pv-history-time">{new Date(c.closedAt).toLocaleDateString()}</span>
                </div>
              ))}
            </div>
          )}

          {isPaper && <button className="pv-reset" onClick={() => confirm("Reset paper account?") && paperReset()}>Reset paper account</button>}
        </div>
      )}

      {/* ===== POSITIONS ===== */}
      {activeTab === "positions" && (
        <div className="pv-positions">
          {isPaper ? (
            <>
              <div className="pv-pos-filters">
                <button className="pv-pos-filter active">All <span className="pv-pos-filter-val">{usd(equity)}</span></button>
                <button className="pv-pos-filter">Holdings <span className="pv-pos-filter-val">{usd(paper.balance)}</span></button>
              </div>
              <div className="pv-pos-table">
                <div className="pv-pos-table-head"><span>Position</span><span>Balance</span><span>Entry</span><span>P&L (all time)</span><span>Value</span><span>Actions</span></div>
                {paper.predictions.map(p => {
                  const exit = predExit(p); const value = exit !== null ? p.contracts * exit : null; const pnlVal = value !== null ? value - p.cost : null; const resolved = !!markets[p.marketId]?.result;
                  return (
                    <div key={p.id} className="pv-pos-table-row">
                      <span className="pv-pos-name"><span className={`pv-pos-side ${p.isYes ? "pos" : "neg"}`}>{p.isYes ? "YES" : "NO"}</span> {p.title}</span>
                      <span>{p.contracts.toFixed(2)}</span>
                      <span>{cents(p.entryPrice)}</span>
                      <span className={pnlVal !== null && pnlVal >= 0 ? "pos" : "neg"}>{usd(pnlVal)}</span>
                      <span>{usd(value)}</span>
                      <span><button className="pv-trade-btn" disabled={exit === null} onClick={() => exit !== null && paperClosePrediction(p.id, exit)}>{resolved ? "Settle" : "Sell"}</button></span>
                    </div>
                  );
                })}
                {paper.perps.map(p => {
                  const mark = stats[p.symbol]?.mark_price; const pnlVal = mark ? Math.max(perpPnl(p, mark), -p.margin) : null;
                  return (
                    <div key={p.id} className="pv-pos-table-row">
                      <span className="pv-pos-name"><span className={`pv-pos-side ${p.side === "long" ? "pos" : "neg"}`}>{p.side === "long" ? "Long" : "Short"}</span> {p.symbol} {p.leverage}x</span>
                      <span>{usd(p.margin)}</span>
                      <span>{usd(p.entryPrice)}</span>
                      <span className={pnlVal !== null && pnlVal >= 0 ? "pos" : "neg"}>{usd(pnlVal)} {pnlVal !== null ? pct((pnlVal / p.margin) * 100) : ""}</span>
                      <span>{usd(p.margin + (pnlVal ?? 0))}</span>
                      <span><button className="pv-trade-btn" disabled={!mark} onClick={() => mark && paperClosePerp(p.id, mark)}>Close</button></span>
                    </div>
                  );
                })}
                {paper.predictions.length === 0 && paper.perps.length === 0 && <div className="pv-pos-empty">No open positions. <button className="portfolio-link" onClick={() => switchFeed("trending")}>Find a market →</button></div>}
              </div>
            </>
          ) : (
            <>
              {!owner && <div className="pv-pos-empty">Connect a wallet to see positions.</div>}
              {owner && (
                <div className="pv-pos-table">
                  <div className="pv-pos-table-head"><span>Position</span><span>Balance</span><span>Entry</span><span>P&L</span><span>Value</span><span>Actions</span></div>
                  {preds?.map(p => {
                    const pnlVal = microToUsd(p.pnlUsd);
                    return (
                      <div key={p.pubkey} className="pv-pos-table-row">
                        <span className="pv-pos-name"><span className={`pv-pos-side ${p.isYes ? "pos" : "neg"}`}>{p.isYes ? "YES" : "NO"}</span> {p.eventMetadata?.title ?? p.marketId}</span>
                        <span>{p.contractsDecimal ?? p.contracts}</span>
                        <span>{cents(microToUsd(p.avgPriceUsd))}</span>
                        <span className={pnlVal !== null && pnlVal >= 0 ? "pos" : "neg"}>{usd(pnlVal)} {pct(p.pnlUsdPercent)}</span>
                        <span>{usd(microToUsd(p.valueUsd))}</span>
                        <span>{p.claimable && !p.claimed ? <button className="pv-trade-btn lime" onClick={() => run(async () => { const built = await buildClaim(p.pubkey, owner); return signAndSendBase64(connection, built.transaction, wallet.signTransaction!); }, "Claim")}>Claim</button> : <button className="pv-trade-btn" disabled={p.markPriceUsd === null} onClick={() => run(async () => { const built = await buildClosePosition(p.pubkey, owner); const signed = await signBase64Tx(built.transaction, wallet.signTransaction!); const res = await executeSigned(signed, built.execution?.context); if (res.status !== "Success") throw new Error(res.error ?? "Sell failed"); return res.signature; }, "Sell")}>Sell</button>}</span>
                      </div>
                    );
                  })}
                  {perps?.map((p, i) => {
                    const qty = Number(p.basePositionUnits ?? 0); const entry = Number(p.entryPriceUsd ?? 0); const mark = stats[p.symbol]?.mark_price; const pnlVal = mark && entry ? (mark - entry) * qty : null;
                    return (
                      <div key={`${p.symbol}-${i}`} className="pv-pos-table-row">
                        <span className="pv-pos-name"><span className={`pv-pos-side ${qty >= 0 ? "pos" : "neg"}`}>{qty >= 0 ? "Long" : "Short"}</span> {p.symbol}</span>
                        <span>{Math.abs(qty).toFixed(4)}</span>
                        <span>{usd(entry)}</span>
                        <span className={pnlVal !== null && pnlVal >= 0 ? "pos" : "neg"}>{usd(pnlVal)}</span>
                        <span>{usd(Math.abs(qty) * (mark ?? entry))}</span>
                        <span><button className="pv-trade-btn" onClick={() => run(async () => { const ixs = await buildPerpMarketOrder({ authority: owner, symbol: p.symbol, side: qty > 0 ? "sell" : "buy", quantity: Math.abs(qty), reduceOnly: true }); return sendPhoenixInstructions(connection, wallet.publicKey!, ixs, wallet.signTransaction!); }, "Close")}>Close</button></span>
                      </div>
                    );
                  })}
                  {preds?.length === 0 && perps?.length === 0 && <div className="pv-pos-empty">No open positions.</div>}
                  {preds === null && <div className="pv-pos-empty">Loading…</div>}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ===== TRANSFER ===== */}
      {activeTab === "transfer" && (
        <TransferTab mode={mode} paper={paper} owner={owner} connection={connection} wallet={wallet} solBalance={solBalance} setSolBalance={setSolBalance} setErr={setErr} setNote={setNote} />
      )}

      {/* ===== WATCHLIST ===== */}
      {activeTab === "watchlist" && (
        <WatchlistTab stats={stats} perpMarkets={perpMarkets} switchFeed={switchFeed} />
      )}
    </div>
  );
}

function TransferTab({ mode, paper, owner, connection, wallet, solBalance, setSolBalance, setErr, setNote }: {
  mode: string; paper: { balance: number }; owner: string | undefined;
  connection: ReturnType<typeof useConnection>["connection"]; wallet: ReturnType<typeof useWallet>;
  solBalance: number | null; setSolBalance: (n: number | null) => void;
  setErr: (e: string | null) => void; setNote: (n: { text: string; link?: string } | null) => void;
}) {
  const [action, setAction] = useState<"receive" | "send">("receive");
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [sending, setSending] = useState(false);
  const [recentTxs, setRecentTxs] = useState<Array<{ sig: string; time: number }>>([]);

  useEffect(() => {
    if (!owner || mode !== "live") return;
    let alive = true;
    connection.getSignaturesForAddress(new PublicKey(owner), { limit: 10 }).then(sigs => {
      if (!alive) return;
      setRecentTxs(sigs.map(s => ({ sig: s.signature, time: (s.blockTime ?? 0) * 1000 })));
    }).catch(() => {});
    return () => { alive = false; };
  }, [owner, mode, connection]);

  function handlePaperTransfer(type: "deposit" | "withdraw") {
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) { setErr("Enter a valid amount"); return; }
    try {
      if (type === "deposit") paperAddFunds(val); else paperWithdraw(val);
      setNote({ text: `${type === "deposit" ? "Deposited" : "Withdrew"} ${usd(val)} paper funds.` });
      setAmount("");
    } catch (e) { setErr((e as Error).message); }
  }

  async function handleSolSend() {
    if (!owner || !wallet.publicKey || !wallet.signTransaction) { setErr("Connect wallet first"); return; }
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) { setErr("Enter a valid amount"); return; }
    if (!recipient.trim()) { setErr("Enter a recipient address"); return; }
    setSending(true); setErr(null);
    try {
      const toPubkey = new PublicKey(recipient.trim());
      const lamports = Math.floor(val * 1e9);
      const ix = SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey, lamports });
      const { blockhash } = await connection.getLatestBlockhash("confirmed");
      const msg = new TransactionMessage({ payerKey: wallet.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message();
      const tx = new VersionedTransaction(msg);
      const signed = await wallet.signTransaction(tx);
      const sig = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
      const latest = await connection.getLatestBlockhash("confirmed");
      await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
      setNote({ text: `Sent ${val} SOL`, link: solscan(sig) }); setAmount(""); setRecipient("");
      const newBal = await connection.getBalance(wallet.publicKey); setSolBalance(newBal / 1e9);
    } catch (e) { setErr((e as Error).message); }
    setSending(false);
  }

  if (mode === "paper") {
    return (
      <div className="pv-transfer">
        <div className="pv-transfer-sides">
          <div className="pv-transfer-nav">
            <button className={action === "receive" ? "active" : ""} onClick={() => setAction("receive")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg> Deposit</button>
            <button className={action === "send" ? "active" : ""} onClick={() => setAction("send")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg> Withdraw</button>
          </div>
          <div className="pv-transfer-main">
            <h3>{action === "receive" ? "Add Paper Funds" : "Withdraw Paper Funds"}</h3>
            <p className="muted" style={{ fontSize: 13 }}>Paper balance: <b>{usd(paper.balance)}</b></p>
            <div className="pv-transfer-step"><span className="pv-step-num">1</span> Amount</div>
            <div className="pv-transfer-input-wrap">
              <span className="pv-transfer-$">$</span>
              <input className="pv-transfer-input" type="number" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} />
            </div>
            <div className="pv-transfer-presets">
              {[100, 500, 1000, 5000].map(v => <button key={v} onClick={() => setAmount(String(v))}>{usd(v)}</button>)}
              {action === "send" && <button onClick={() => setAmount(String(Math.floor(paper.balance * 100) / 100))}>Max</button>}
            </div>
            <button className="pv-transfer-submit" onClick={() => handlePaperTransfer(action === "receive" ? "deposit" : "withdraw")} disabled={!amount || parseFloat(amount) <= 0}>
              {action === "receive" ? "Add funds" : "Withdraw"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pv-transfer">
      <div className="pv-transfer-sides">
        <div className="pv-transfer-nav">
          <button className={action === "receive" ? "active" : ""} onClick={() => setAction("receive")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg> Receive</button>
          <button className={action === "send" ? "active" : ""} onClick={() => setAction("send")}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg> Send</button>
        </div>
        <div className="pv-transfer-main">
          {!owner ? (
            <div className="pv-pos-empty">Connect a wallet to send or receive.</div>
          ) : action === "receive" ? (
            <>
              <h3>Receive Crypto on Solana</h3>
              <p className="muted" style={{ fontSize: 13 }}>Deposit any token from the Solana network.</p>
              <div className="pv-transfer-step"><span className="pv-step-num">1</span> Select Network</div>
              <div className="pv-network-sel"><TokenIcon symbol="SOL" size={18} /> Solana</div>
              <div className="pv-transfer-step"><span className="pv-step-num">2</span> Deposit to Address</div>
              <div className="pv-addr-box">
                <div className="pv-addr-box-label">Your Solana wallet</div>
                <code className="pv-addr-box-addr">{owner}</code>
                <button className="pv-addr-box-copy" onClick={() => { navigator.clipboard.writeText(owner); setNote({ text: "Address copied!" }); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg> Copy address
                </button>
              </div>
              <div className="pv-transfer-step"><span className="pv-step-num">3</span> You receive the same token</div>
              <div className="muted" style={{ fontSize: 12 }}>Est. processing time: &lt; 20s</div>
            </>
          ) : (
            <>
              <h3>Send Crypto to Any Wallet</h3>
              <p className="muted" style={{ fontSize: 13 }}>Send SOL to any wallet on Solana. Balance: {solBalance !== null ? `${solBalance.toFixed(4)} SOL` : "—"}</p>
              <div className="pv-transfer-step"><span className="pv-step-num">1</span> Send to</div>
              <div className="pv-transfer-input-wrap"><input className="pv-transfer-input full" type="text" placeholder="Enter recipient address" value={recipient} onChange={e => setRecipient(e.target.value)} spellCheck={false} /></div>
              <div className="pv-transfer-step"><span className="pv-step-num">2</span> You send</div>
              <div className="pv-transfer-input-wrap"><span className="pv-transfer-$">◎</span><input className="pv-transfer-input" type="number" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} /></div>
              <div className="pv-transfer-presets">
                {[0.1, 0.5, 1, 5].map(v => <button key={v} onClick={() => setAmount(String(v))}>{v} SOL</button>)}
                {solBalance !== null && <button onClick={() => setAmount(String(Math.max(0, solBalance - 0.005).toFixed(4)))}>Max</button>}
              </div>
              <button className="pv-transfer-submit" onClick={handleSolSend} disabled={sending || !amount || !recipient.trim()}>
                {sending ? "Sending…" : "Send SOL"}
              </button>
            </>
          )}
        </div>
      </div>
      {recentTxs.length > 0 && (
        <div className="pv-recent-txs">
          <div className="pv-card-head">Recent Transfers <button className="pv-text-link">View all</button></div>
          {recentTxs.map(tx => (
            <div key={tx.sig} className="pv-tx-row">
              <TokenIcon symbol="SOL" size={20} />
              <a href={solscan(tx.sig)} target="_blank" rel="noreferrer" className="pv-tx-sig">{tx.sig.slice(0, 6)}…{tx.sig.slice(-6)}</a>
              {tx.time > 0 && <span className="muted" style={{ fontSize: 11, marginLeft: "auto" }}>{new Date(tx.time).toLocaleDateString()}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WatchlistTab({ stats, perpMarkets, switchFeed }: { stats: Record<string, PhoenixStats>; perpMarkets: PhoenixMarket[]; switchFeed: (f: Feed) => void }) {
  const watchlist = useWatchlist();
  const [filter, setFilter] = useState<"starred" | "tokens">("starred");

  if (watchlist.length === 0 && filter === "starred") {
    return (
      <div className="pv-watchlist">
        <div className="pv-wl-filters">
          <button className="pv-wl-pill active"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg> Starred</button>
          <button className="pv-wl-pill">+ List</button>
        </div>
        <div className="pv-pos-empty" style={{ marginTop: 16 }}>
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" style={{ opacity: 0.3, marginBottom: 8 }}><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
          <div>No starred markets yet.</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Click the bookmark icon on any market card to add it here.</div>
          <button className="portfolio-link" style={{ marginTop: 10 }} onClick={() => switchFeed("trending")}>+ Add asset</button>
        </div>
      </div>
    );
  }

  return (
    <div className="pv-watchlist">
      <div className="pv-wl-filters">
        <button className={filter === "starred" ? "pv-wl-pill active" : "pv-wl-pill"} onClick={() => setFilter("starred")}><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg> Starred</button>
        <button className={filter === "tokens" ? "pv-wl-pill active" : "pv-wl-pill"} onClick={() => setFilter("tokens")}>+ List</button>
      </div>
      <div className="pv-wl-table">
        <div className="pv-wl-table-head"><span>Market</span><span>Category</span><span>Added</span><span></span></div>
        {watchlist.map(w => (
          <div key={w.eventId} className="pv-wl-table-row">
            <span className="pv-wl-name">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="var(--lime)" stroke="var(--lime)" strokeWidth="1" style={{ flexShrink: 0 }}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              <TokenIcon title={w.title} size={24} />
              <Link href={`/event/${encodeURIComponent(w.eventId)}`} className="pv-wl-title">{w.title}</Link>
            </span>
            <span className="pv-wl-cat">{w.category}</span>
            <span className="muted">{new Date(w.addedAt).toLocaleDateString()}</span>
            <span><button className="pv-wl-remove" onClick={() => removeWatch(w.eventId)} title="Remove"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg></button></span>
          </div>
        ))}
        <button className="pv-wl-add" onClick={() => switchFeed("trending")}>+ Add asset</button>
      </div>
    </div>
  );
}

export default function MarketsPage() {
  return <Suspense><MarketsInner /></Suspense>;
}

function MarketsInner() {
  const searchParams = useSearchParams();
  const initFeed = (searchParams.get("feed") ?? "trending") as Feed;
  const [feed, setFeed] = useState<Feed>(initFeed);
  const [category, setCategory] = useState<Category>("crypto");
  const [query, setQuery] = useState("");
  const [events, setEvents] = useState<JupEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairedOnly, setPairedOnly] = useState(false);
  const [degenRounds, setDegenRounds] = useState<DegenRound[]>([]);
  const [degenAsset, setDegenAsset] = useState("All");
  const [timeFilter, setTimeFilter] = useState<TimeFilter | "all">("all");
  const [assetFilter, setAssetFilter] = useState<string>("all");
  const [degenWindow, setDegenWindow] = useState<"all" | 5 | 15>("all");
  const [selectedDegenRound, setSelectedDegenRound] = useState<DegenRound | null>(null);
  const [rightTab, setRightTab] = useState<"trades" | "bets" | "following">("trades");
  const [portfolioTab, setPortfolioTab] = useState<PortfolioTab>("overview");
  const { markets: perpMarkets, stats } = usePerps();
  const { mode, setMode } = useMode();
  const paper = usePaper();
  const watchedItems = useWatchlist();

  const isDegen = feed === "degen";
  const isPerps = feed === "perps";
  const isPortfolio = feed === "portfolio";

  useEffect(() => {
    const update = () => listDegenRounds().then(r => { if (r.length > 0) setDegenRounds(r); }).catch(() => {});
    update();
    const iv = setInterval(update, 10000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    if (isDegen || isPerps || isPortfolio) return;
    let alive = true;
    setEvents(null);
    setError(null);
    const q = query.trim();
    const apiFilter = feed === "new" ? "new" : feed === "live" ? "live" : "trending";
    const t = setTimeout(
      () => {
        (q.length > 1 ? searchEvents(q) : listEvents(category, apiFilter))
          .then((d) => alive && setEvents(d))
          .catch((e) => alive && setError(e.message));
      },
      q ? 350 : 0
    );
    return () => { alive = false; clearTimeout(t); };
  }, [category, feed, query, isDegen, isPerps, isPortfolio]);

  const rows = useMemo(() => {
    const now = Date.now() / 1000;
    return (events ?? [])
      .map((ev) => ({ ev, perp: findPerpForEvent(ev, perpMarkets) }))
      .filter((r) => !pairedOnly || r.perp)
      .filter((r) => {
        if (timeFilter === "all") return true;
        if (timeFilter === "live") return r.ev.isLive;
        const close = r.ev.markets?.[0]?.closeTime;
        if (!close) return true;
        const diff = close - now;
        if (timeFilter === "daily") return diff <= 86400;
        if (timeFilter === "weekly") return diff <= 604800;
        if (timeFilter === "monthly") return diff <= 2592000;
        if (timeFilter === "yearly") return diff <= 31536000;
        return true;
      })
      .filter((r) => {
        if (assetFilter === "all") return true;
        const title = (r.ev.metadata?.title ?? "").toLowerCase();
        const assetLower = assetFilter.toLowerCase();
        const symbolMap: Record<string, string[]> = {
          bitcoin: ["bitcoin", "btc"], ethereum: ["ethereum", "eth"], solana: ["solana", "sol"],
          xrp: ["xrp", "ripple"], bnb: ["bnb", "binance"],
        };
        const terms = symbolMap[assetLower] ?? [assetLower];
        return terms.some(t => title.includes(t));
      });
  }, [events, perpMarkets, pairedOnly, timeFilter, assetFilter]);

  const availableAssets = useMemo(() => {
    const s = new Set(degenRounds.map(r => r.asset));
    const priority = ["BTC", "SOL", "ETH"];
    const ordered = priority.filter(a => s.has(a));
    for (const a of s) if (!priority.includes(a)) ordered.push(a);
    return ordered;
  }, [degenRounds]);

  const filteredDegen = useMemo(() => {
    const priority: Record<string, number> = { BTC: 0, SOL: 1, ETH: 2 };
    let r = degenRounds.filter(x => x.status === "live" || x.status === "upcoming");
    if (degenAsset !== "All") r = r.filter(x => x.asset === degenAsset);
    if (degenWindow !== "all") r = r.filter(x => x.window === degenWindow);
    return r.sort((a, b) => {
      if (a.status === "live" && b.status !== "live") return -1;
      if (b.status === "live" && a.status !== "live") return 1;
      const pa = priority[a.asset] ?? 99;
      const pb = priority[b.asset] ?? 99;
      if (pa !== pb) return pa - pb;
      return a.openTime - b.openTime;
    });
  }, [degenRounds, degenAsset, degenWindow]);

  const trades = useLiveTrades();

  const switchToDegen = useCallback(() => {
    setFeed("degen");
    setQuery("");
  }, []);

  return (
    <div className={`markets-layout ${isPerps ? "perps-mode" : ""} ${isPortfolio ? "portfolio-mode" : ""}`}>
      {/* ===== LEFT SIDEBAR (Jupiter-style nav rail) ===== */}
      <aside className="sidebar-left">
        <div className="sidebar-brand">
          <span className="brand-mark" />
          <span className="sidebar-brand-text">Conviction</span>
        </div>
        <div className="sidebar-nav">
          <div className="sidebar-label">Trade</div>
          <div className="sidebar-group">
            <button className={isPerps ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("perps"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 3v18h18"/><path d="m7 16 4-8 4 4 5-6"/></svg>
              Perps
            </button>
            <button className={(!isDegen && !isPerps && !isPortfolio) ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("trending"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
              Predict
            </button>
            <button className={isDegen ? "sidebar-link active" : "sidebar-link"} onClick={switchToDegen}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M16 8l-8 8"/><circle cx="9" cy="9" r="1.5" fill="currentColor"/><circle cx="15" cy="15" r="1.5" fill="currentColor"/></svg>
              Degen
              {degenRounds.filter(r => r.status === "live").length > 0 && (
                <span className="sidebar-pill">{degenRounds.filter(r => r.status === "live").length} live</span>
              )}
            </button>
          </div>

          <div className="sidebar-label">Earn</div>
          <div className="sidebar-group">
            <button className="sidebar-link" disabled>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/></svg>
              Lend <span className="sidebar-soon">Soon</span>
            </button>
            <button className="sidebar-link" disabled>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>
              Vaults <span className="sidebar-soon">Soon</span>
            </button>
          </div>

          <div className="sidebar-label">Portfolio v3</div>
          <div className="sidebar-group">
            <button className={isPortfolio && portfolioTab === "overview" ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("portfolio"); setPortfolioTab("overview"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/></svg>
              Overview
            </button>
            <button className={isPortfolio && portfolioTab === "positions" ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("portfolio"); setPortfolioTab("positions"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 3v18h18"/><path d="m7 16 4-8 4 4 5-6"/></svg>
              Positions
            </button>
            <button className={isPortfolio && portfolioTab === "transfer" ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("portfolio"); setPortfolioTab("transfer"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>
              Transfer
            </button>
            <button className={isPortfolio && portfolioTab === "watchlist" ? "sidebar-link active" : "sidebar-link"} onClick={() => { setFeed("portfolio"); setPortfolioTab("watchlist"); setQuery(""); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
              Watchlist
            </button>
          </div>


        </div>

        <div className="sidebar-footer">
          <button className="sidebar-link">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 015.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>
            Get Help
          </button>
        </div>
      </aside>

      {/* ===== INLINE HEADER (spans content + right sidebar) ===== */}
      <div className="markets-header">
        <label className="header-search" onClick={() => {
          const el = document.querySelector<HTMLInputElement>(".perps-search input, .predict-search input");
          if (el) el.focus();
        }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span className="header-search-text">Search anything</span>
          <kbd className="search-kbd">/</kbd>
        </label>
        <div className="header-right">
          {mode === "paper" && (
            <span className="balance">
              <b>{usd(paper.balance)}</b> paper{paper.streak > 1 ? ` · 🔥 ${paper.streak}` : ""}
            </span>
          )}
          <div className="seg" role="group" aria-label="Trading mode">
            <button className={mode === "paper" ? "on paper" : ""} onClick={() => setMode("paper")}>Paper</button>
            <button className={mode === "live" ? "on live" : ""} onClick={() => setMode("live")}>Live</button>
          </div>
          <WalletMultiButton />
        </div>
      </div>

      {/* ===== MAIN CONTENT ===== */}
      <div className="markets-center">
        {/* Perps view — full width with chart */}
        {isPerps && (
          <PerpsView perpMarkets={perpMarkets} stats={stats} query={query} degenRounds={degenRounds} />
        )}

        {/* Prediction cards */}
        {isPortfolio && (
          <PortfolioView stats={stats} perpMarkets={perpMarkets} switchFeed={f => { setFeed(f); setQuery(""); }} activeTab={portfolioTab} setActiveTab={setPortfolioTab} />
        )}

        {!isDegen && !isPerps && !isPortfolio && (
          <div className="predict-container">
            {/* Top nav bar */}
            <div className="predict-topnav">
              <button className="ptn-tab active">Browse</button>
              <button className="ptn-tab">Combos</button>
              <button className="ptn-tab" onClick={() => { setFeed("portfolio"); setQuery(""); }}>Portfolio</button>
              <button className="ptn-tab">Leaderboard</button>
            </div>

            {/* Predict header + category strip */}
            <div className="predict-header">
              <h2 className="predict-title">Predict</h2>
              <div className="predict-feed-tabs">
                {(["trending", "live", "new"] as Feed[]).map(f => (
                  <button key={f} className={feed === f ? "pft-tab active" : "pft-tab"} onClick={() => { setFeed(f); setQuery(""); }}>
                    {f === "live" && <span className="pft-live-dot" />}
                    {f === "trending" ? "Trending" : f === "live" ? "Live" : "New"}
                  </button>
                ))}
                <button className="pft-tab">For You</button>
                <button className="pft-tab">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
                  Saved
                </button>
              </div>
              {!query && (
                <div className="predict-cats">
                  {CATEGORIES.map(c => (
                    <button key={c} className={c === category ? "cat on" : "cat"} onClick={() => setCategory(c)}>{c === "all" ? "All" : c.charAt(0).toUpperCase() + c.slice(1)}</button>
                  ))}
                </div>
              )}
            </div>

            <div className="predict-body">
              {/* Inner filter column */}
              <div className="predict-filter-col">
                <div className="pf-label">Time</div>
                <div className="pf-group">
                  {([
                    { key: "all", label: "All", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg> },
                    { key: "live", label: "Live", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="4" fill="#f25f5c" stroke="#f25f5c"/><circle cx="12" cy="12" r="8" strokeOpacity="0.4"/><circle cx="12" cy="12" r="11" strokeOpacity="0.2"/></svg> },
                    { key: "daily", label: "Daily", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg> },
                    { key: "weekly", label: "Weekly", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/></svg> },
                    { key: "monthly", label: "Monthly", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg> },
                    { key: "yearly", label: "Yearly", icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M7 14l3 3 7-7"/></svg> },
                  ] as const).map(t => (
                    <button key={t.key} className={timeFilter === t.key ? "pf-item active" : "pf-item"} onClick={() => setTimeFilter(t.key as typeof timeFilter)}>{t.icon}{t.label}</button>
                  ))}
                </div>
                <hr className="pf-divider" />
                <div className="pf-label">Crypto</div>
                <div className="pf-group">
                  <button className={assetFilter === "all" ? "pf-item active" : "pf-item"} onClick={() => setAssetFilter("all")}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>
                    All Assets
                  </button>
                  {["BNB", "Bitcoin", "Dogecoin", "Ethereum", "HYPE", "Solana", "XRP"].map(a => {
                    const sym = a === "Bitcoin" ? "BTC" : a === "Ethereum" ? "ETH" : a === "Solana" ? "SOL" : a === "BNB" ? "BNB" : a === "XRP" ? "XRP" : a === "Dogecoin" ? "DOGE" : "HYPE";
                    return (
                      <button key={a} className={assetFilter === a.toLowerCase() ? "pf-item active" : "pf-item"} onClick={() => setAssetFilter(a.toLowerCase())}>
                        <TokenIcon symbol={sym} size={22} />
                        {a}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Card grid */}
              <div className="predict-cards">
                {error && <div className="error">Couldn&apos;t load markets: {error}</div>}
                {events && rows.length === 0 && <div className="empty">No markets here yet.</div>}

                <div className="grid">
              {!events && !error && Array.from({ length: 6 }).map((_, i) => <div key={i} className="skeleton" />)}
              {rows.map(({ ev, perp }) => {
                const open = (ev.markets ?? []).filter((m) => m.status === "open");
                const shown = (open.length ? open : ev.markets ?? []).slice(0, 2);
                const s = perp ? stats[perp.symbol] : undefined;
                const chg = s && s.prev_day_mark_price ? ((s.mark_price - s.prev_day_mark_price) / s.prev_day_mark_price) * 100 : null;
                const single = (ev.markets?.length ?? 0) <= 1;
                const closes = shown[0]?.closeTime;
                return (
                  <Link key={ev.eventId} href={`/event/${encodeURIComponent(ev.eventId)}`} className="card">
                    <div className="card-top">
                      {ev.metadata?.imageUrl ? (
                        <img src={ev.metadata.imageUrl} alt="" className="thumb" />
                      ) : (
                        <div className="thumb" style={{ width: 36, height: 36, borderRadius: "50%", fontSize: 14 }}>
                          {(ev.category ?? "?").charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="card-title">{ev.metadata?.title ?? ev.eventId}</div>
                      <button className={`card-bookmark ${watchedItems.some(w => w.eventId === ev.eventId) ? "watched" : ""}`} onClick={e => { e.preventDefault(); e.stopPropagation(); toggleWatch({ eventId: ev.eventId, title: ev.metadata?.title ?? ev.eventId, imageUrl: ev.metadata?.imageUrl, category: ev.category }); }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill={watchedItems.some(w => w.eventId === ev.eventId) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
                      </button>
                    </div>

                    <div className="outcomes">
                      {shown.map((m) => {
                        const yes = microToUsd(m.pricing?.buyYesPriceUsd);
                        const no = microToUsd(m.pricing?.buyNoPriceUsd);
                        const pctVal = yes !== null ? Math.round(yes * 100) : null;
                        const settled = pctVal === 100 || pctVal === 0;
                        return single ? (
                          <div key={m.marketId}>
                            {settled ? (
                              <div className="settled-badge">Settled</div>
                            ) : (
                              <>
                                <div className="outcome" style={{ marginBottom: 4 }}>
                                  <span className="prob" style={{ fontSize: 20 }}>{cents(yes)}</span>
                                  <span className="muted tiny">Yes</span>
                                  <span />
                                </div>
                                <div className="bar"><i style={{ width: `${(yes ?? 0) * 100}%` }} /></div>
                                <div className="yn-pill">
                                  <span className="yn-yes">Yes {cents(yes)}</span>
                                  <span className="yn-no">No {cents(no)}</span>
                                </div>
                              </>
                            )}
                          </div>
                        ) : (
                          <div key={m.marketId} className="outcome">
                            <span className="outcome-name">{m.title ?? m.marketId}</span>
                            <span className="prob">{cents(yes)}</span>
                            <span className="yn"><span className="y">Yes</span><span className="n">No</span></span>
                          </div>
                        );
                      })}
                      {!single && (ev.markets?.length ?? 0) > 2 && <span className="card-show-more">Show {ev.markets!.length - 2} more <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M9 18l6-6-6-6"/></svg></span>}
                    </div>

                    <div className="card-foot">
                      <span className="card-foot-left">
                        {ev.isLive && <><i className="dot" />Live · </>}
                        {compactUsd(ev.volumeUsd)} vol
                        {closes && <> · {timeLeft(closes)}</>}
                      </span>
                      {perp ? (
                        <span className="perp-link">
                          ⇄ {perp.symbol}
                          {chg !== null && <span className={`chg ${chg >= 0 ? "pos" : "neg"}`}>{pct(chg)}</span>}
                        </span>
                      ) : null}
                    </div>
                  </Link>
                );
              })}
            </div>
              </div>
            </div>
          </div>
        )}

        {/* Degen cards — Jupiter-style with price to beat */}
        {isDegen && (
          <div className="degen-container">
            {selectedDegenRound ? (
              <div className="degen-scroll">
                <DegenDetail round={selectedDegenRound} stats={stats} perpMarkets={perpMarkets} onBack={() => setSelectedDegenRound(null)} />
              </div>
            ) : (
              <>
                <div className="degen-topbar">
                  <div className="degen-topbar-tabs">
                    <button className="degen-tab active">Crypto</button>
                    <button className="degen-tab">Stocks</button>
                  </div>
                  <div className="degen-topbar-filters">
                    <button className={degenWindow === "all" ? "degen-filter-btn active" : "degen-filter-btn"} onClick={() => setDegenWindow("all")}>All</button>
                    <button className={degenWindow === 5 ? "degen-filter-btn active" : "degen-filter-btn"} onClick={() => setDegenWindow(5)}>5m</button>
                    <button className={degenWindow === 15 ? "degen-filter-btn active" : "degen-filter-btn"} onClick={() => setDegenWindow(15)}>15m</button>
                    <span className="degen-filter-sep" />
                    {availableAssets.map(a => (
                      <button key={a} className={degenAsset === a ? "degen-asset-btn active" : degenAsset === "All" ? "degen-asset-btn" : "degen-asset-btn dim"} onClick={() => setDegenAsset(degenAsset === a ? "All" : a)}>
                        <TokenIcon symbol={a} size={20} />
                      </button>
                    ))}
                  </div>
                  <div className="degen-topbar-promo">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
                    Leverage your opinions up to 250x on Jupiter Perps
                    <button className="degen-promo-close">×</button>
                  </div>
                </div>
                <div className="degen-scroll">
                  <DegenSections rounds={filteredDegen} stats={stats} perpMarkets={perpMarkets} onSelectRound={setSelectedDegenRound} />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* ===== RIGHT SIDEBAR ===== */}
      {!isPerps && !isPortfolio && (
        <aside className="sidebar-right">
          <div className="srt-top-bar">
            <button className="srt-live-link">
              <span className="srt-live-dot" />
              Live ›
            </button>
            <span className="srt-notif-badge">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>
              5
            </span>
            <button className="srt-util-btn" title="Settings">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
            </button>
          </div>
          <div className="srt-pills">
            {(["trades", "bets", "following"] as const).map(t => (
              <button key={t} className={rightTab === t ? "srt-pill active" : "srt-pill"} onClick={() => setRightTab(t)}>
                {t === "trades" && <span className="srt-live-dot" />}
                {t === "trades" ? "Trades" : t === "bets" ? "Large Bets" : "Following"}
              </button>
            ))}
          </div>

          <div className="trades-feed">
            {trades.length === 0 && <div className="muted tiny" style={{ padding: 16, textAlign: "center" }}>Waiting for trades...</div>}
            {trades.map(t => {
              const sideLabel = t.side === "up" ? "Up" : t.side === "down" ? "Down" : t.side === "yes" ? "Yes" : "No";
              const isPositive = t.side === "up" || t.side === "yes";
              const cost = (t.amount * t.price).toFixed(2);
              return (
                <div key={t.id} className="trade-row">
                  <div className="trade-row-icon">
                    {t.imageUrl
                      ? <img src={t.imageUrl} alt="" className="trade-icon-sq" style={{ width: 28, height: 28, borderRadius: 6, objectFit: "cover" }} />
                      : <TokenIcon symbol={t.asset || undefined} title={t.market} size={28} className="trade-icon-sq" />}
                  </div>
                  <div className="trade-row-body">
                    <div className="trade-row-market">{t.market}</div>
                    <div className="trade-row-line2">
                      <span className="trade-row-time">{ago(t.time)}</span>
                      <span className="trade-row-wallet">{t.wallet}</span>
                      {" · "}
                      {t.action}{" "}
                      <span className={isPositive ? "pos" : "neg"}>{sideLabel}</span>
                      {" at "}
                      {Math.round(t.price * 100)}¢
                      {" "}
                      <span className="trade-row-cost">(${cost})</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </aside>
      )}

      {/* Mobile bottom nav — visible when sidebar is hidden */}
      <nav className="markets-mobile-nav">
        <button className={isPerps ? "active" : ""} onClick={() => { setFeed("perps"); setQuery(""); }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>
          <span>Perps</span>
        </button>
        <button className={(!isDegen && !isPerps && !isPortfolio) ? "active" : ""} onClick={() => { setFeed("trending"); setQuery(""); }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
          <span>Predict</span>
        </button>
        <button className={isDegen ? "active" : ""} onClick={switchToDegen}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
          <span>Degen</span>
        </button>
        <button className={isPortfolio ? "active" : ""} onClick={() => { setFeed("portfolio"); setQuery(""); }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16"/><path d="M3 21h18"/><path d="M9 7h6"/><path d="M9 11h6"/></svg>
          <span>Portfolio</span>
        </button>
      </nav>
    </div>
  );
}

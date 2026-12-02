"use client";
import { useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useMode, usePerps } from "./Providers";
import { buildPerpMarketOrder } from "@/lib/api";
import { approxLiqPrice, paperOpenPerp, usePaper } from "@/lib/paper";
import { maxLeverage } from "@/lib/pairs";
import { sendPhoenixInstructions, solscan } from "@/lib/solana";
import { usd } from "@/lib/format";
import type { PhoenixMarket } from "@/lib/types";

const px = (n: number | null | undefined) => (n === null || n === undefined ? "—" : usd(n, n < 10 ? 4 : 2));

export default function PerpTicket({
  market,
  eventId,
  margin,
  setMargin,
  side,
  setSide,
  leverage,
  setLeverage,
}: {
  market: PhoenixMarket;
  eventId?: string;
  margin: number;
  setMargin: (n: number) => void;
  side: "long" | "short";
  setSide: (s: "long" | "short") => void;
  leverage: number;
  setLeverage: (n: number) => void;
}) {
  const { mode } = useMode();
  const paper = usePaper();
  const { stats } = usePerps();
  const { connection } = useConnection();
  const wallet = useWallet();
  const modal = useWalletModal();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; link?: string } | null>(null);

  const s = stats[market.symbol];
  const mark = s?.mark_price ?? 0;
  const maxLev = Math.min(maxLeverage(market), 50);
  const lev = Math.min(leverage, maxLev);
  const notional = margin * lev;
  const size = mark ? notional / mark : 0;
  const liq = mark ? approxLiqPrice(side, mark, lev) : null;
  const fee = notional * (market.takerFee ?? 0);
  const needsWallet = mode === "live" && !wallet.publicKey;

  async function submit() {
    setMsg(null);
    if (needsWallet) return modal.setVisible(true);
    if (!mark) return setMsg({ kind: "err", text: "No mark price yet." });
    if (margin <= 0) return setMsg({ kind: "err", text: "Enter a collateral amount." });
    setBusy(true);
    try {
      if (mode === "paper") {
        paperOpenPerp({ symbol: market.symbol, eventId, side, entryPrice: mark, margin, leverage: lev });
        setMsg({ kind: "ok", text: `Opened ${side} ${size.toPrecision(4)} ${market.symbol} at ${px(mark)} (paper).` });
        return;
      }
      if (!wallet.publicKey || !wallet.signTransaction) throw new Error("Wallet can't sign transactions.");
      const ixs = await buildPerpMarketOrder({
        authority: wallet.publicKey.toBase58(),
        symbol: market.symbol,
        side: side === "long" ? "buy" : "sell",
        quantity: Number(size.toPrecision(6)),
        collateralUsd: margin,
        leverage: lev,
      });
      const sig = await sendPhoenixInstructions(connection, wallet.publicKey, ixs, wallet.signTransaction);
      setMsg({ kind: "ok", text: "Position opened on Phoenix.", link: solscan(sig) });
    } catch (e) {
      const text = (e as Error).message;
      setMsg({
        kind: "err",
        text: /trader|register|invite|capabilit|not found/i.test(text)
          ? `${text}. Your wallet may need Phoenix access first (phoenix.trade). Paper mode still works.`
          : text,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="sides">
        <button className={side === "long" ? "on y" : ""} onClick={() => setSide("long")}>Long</button>
        <button className={side === "short" ? "on n" : ""} onClick={() => setSide("short")}>Short</button>
      </div>

      <div className="inbox">
        <div className="inbox-top">
          <span>Collateral</span>
          {mode === "paper" && <span>Balance {usd(paper.balance)}</span>}
        </div>
        <div className="inbox-row">
          <input type="number" inputMode="decimal" min={1} value={margin || ""} placeholder="0.00" onChange={(e) => setMargin(Number(e.target.value))} />
          <span className="token"><i>$</i>USDC</span>
        </div>
      </div>

      <div className="inbox">
        <div className="inbox-top">
          <span>Size</span>
          <span>{size ? `${size.toPrecision(4)} ${market.symbol.replace(/-PERP$/, "")}` : ""}</span>
        </div>
        <div className="inbox-row">
          <input readOnly value={notional ? notional.toFixed(2) : ""} placeholder="0.00" />
          <span className="token" style={{ paddingLeft: 10 }}>{lev}x</span>
        </div>
      </div>

      <div className="lev">
        <div className="lev-top"><span>Leverage</span><b>{lev.toFixed(1)}x</b></div>
        <input type="range" min={1.1} max={maxLev} step={0.1} value={lev} onChange={(e) => setLeverage(Number(e.target.value))} />
        <div className="chips">
          {[2, 5, 10, 20].filter((l) => l <= maxLev).map((l) => (
            <button key={l} className={lev === l ? "on" : ""} onClick={() => setLeverage(l)}>{l}x</button>
          ))}
        </div>
      </div>

      <dl className="summary">
        <div><dt>Entry price</dt><dd>{px(mark)}</dd></div>
        <div><dt>Liquidation price ≈</dt><dd>{px(liq)}</dd></div>
        <div><dt>Open fee</dt><dd>{usd(fee)}</dd></div>
        <div><dt>Funding rate</dt><dd>{s ? `${(s.current_funding_rate * 100).toFixed(4)}%` : "—"}</dd></div>
      </dl>

      <button className={side === "short" ? "primary n" : "primary"} disabled={busy || !mark} onClick={submit}>
        {needsWallet ? "Connect wallet" : busy ? "Confirming…" : `${side === "long" ? "Long" : "Short"} ${market.symbol.replace(/-PERP$/, "")}${mode === "paper" ? " · Paper" : ""}`}
      </button>
      {msg && (
        <div className={msg.kind === "ok" ? "notice" : "error"}>
          {msg.text} {msg.link && <a href={msg.link} target="_blank" rel="noreferrer">View tx ↗</a>}
          {msg.kind === "ok" && mode === "paper" && <> · <a href="/portfolio">Portfolio →</a></>}
        </div>
      )}
      <p className="fine">Isolated margin, so max loss is your collateral · via Phoenix</p>
    </>
  );
}

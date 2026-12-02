"use client";
import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useMode } from "./Providers";
import { createBuyOrder, executeSigned, getMarket, MIN_PREDICTION_USD, orderStatus } from "@/lib/api";
import { paperBuyPrediction, usePaper } from "@/lib/paper";
import { signBase64Tx, solscan } from "@/lib/solana";
import { cents, microToUsd, usd } from "@/lib/format";
import type { JupMarket } from "@/lib/types";

export default function PredictionTicket({
  market,
  eventId,
  eventTitle,
  amount,
  setAmount,
  side,
  setSide,
}: {
  market: JupMarket;
  eventId: string;
  eventTitle: string;
  amount: number;
  setAmount: (n: number) => void;
  side: "yes" | "no";
  setSide: (s: "yes" | "no") => void;
}) {
  const { mode } = useMode();
  const paper = usePaper();
  const wallet = useWallet();
  const modal = useWalletModal();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; link?: string } | null>(null);

  const yes = microToUsd(market.pricing?.buyYesPriceUsd);
  const no = microToUsd(market.pricing?.buyNoPriceUsd);
  const price = side === "yes" ? yes : no;
  const contracts = price ? amount / price : 0;
  const label = market.title && market.title !== eventTitle ? `${market.title} · ${eventTitle}` : eventTitle;
  const open = market.status === "open";
  const needsWallet = mode === "live" && !wallet.publicKey;

  async function submit() {
    setMsg(null);
    if (needsWallet) return modal.setVisible(true);
    if (amount < MIN_PREDICTION_USD) return setMsg({ kind: "err", text: `Minimum order is $${MIN_PREDICTION_USD}.` });
    setBusy(true);
    try {
      // Re-fetch price right before ordering, as Jupiter recommends.
      const fresh = await getMarket(market.marketId).catch(() => market);
      const p = microToUsd(side === "yes" ? fresh.pricing?.buyYesPriceUsd : fresh.pricing?.buyNoPriceUsd);
      if (!p) throw new Error("No price available for this side right now.");

      if (mode === "paper") {
        paperBuyPrediction({ marketId: market.marketId, eventId, title: label, isYes: side === "yes", entryPrice: p, usd: amount });
        setMsg({ kind: "ok", text: `Bought ${(amount / p).toFixed(2)} ${side.toUpperCase()} at ${cents(p)} (paper).` });
        return;
      }
      if (!wallet.publicKey || !wallet.signTransaction) throw new Error("Wallet can't sign transactions.");
      const order = await createBuyOrder({ owner: wallet.publicKey.toBase58(), marketId: market.marketId, isYes: side === "yes", usd: amount });
      const signed = await signBase64Tx(order.transaction, wallet.signTransaction);
      const res = await executeSigned(signed, order.execution?.context);
      if (res.status !== "Success") throw new Error(res.error ?? "Execution failed");
      const link = res.signature ? solscan(res.signature) : undefined;
      setMsg({ kind: "ok", text: "Order submitted. Waiting for fill…", link });

      const orderPubkey = order.order?.orderPubkey;
      if (orderPubkey) {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 2500));
          const st = await orderStatus(orderPubkey).catch(() => null);
          if (st && ["filled", "failed"].includes(st.status)) {
            setMsg({ kind: st.status === "filled" ? "ok" : "err", text: st.status === "filled" ? "Filled. See Portfolio." : "Order could not be filled.", link });
            break;
          }
        }
      }
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="sides">
        <button className={side === "yes" ? "on y" : ""} onClick={() => setSide("yes")}>Yes {cents(yes)}</button>
        <button className={side === "no" ? "on n" : ""} onClick={() => setSide("no")}>No {cents(no)}</button>
      </div>

      <div className="inbox">
        <div className="inbox-top">
          <span>Amount</span>
          {mode === "paper" && <span>Balance {usd(paper.balance)}</span>}
        </div>
        <div className="inbox-row">
          <input type="number" inputMode="decimal" min={MIN_PREDICTION_USD} value={amount || ""} placeholder="0.00" onChange={(e) => setAmount(Number(e.target.value))} />
          <span className="token"><i>$</i>USDC</span>
        </div>
      </div>
      <div className="chips">
        {[5, 10, 25, 100].map((v) => (
          <button key={v} className={amount === v ? "on" : ""} onClick={() => setAmount(v)}>${v}</button>
        ))}
      </div>

      <dl className="summary">
        <div><dt>Avg price</dt><dd>{cents(price)}</dd></div>
        <div><dt>Shares</dt><dd>{contracts ? contracts.toFixed(2) : "—"}</dd></div>
        <div><dt>Potential return</dt><dd className="pos">{usd(contracts)} {price ? `(${Math.round((1 / price - 1) * 100)}%)` : ""}</dd></div>
        <div><dt>Max loss</dt><dd>{usd(amount)}</dd></div>
      </dl>

      <button className={side === "no" ? "primary n" : "primary"} disabled={busy || !open || !price} onClick={submit}>
        {!open ? "Market closed" : needsWallet ? "Connect wallet" : busy ? "Confirming…" : `Buy ${side === "yes" ? "Yes" : "No"}${mode === "paper" ? " · Paper" : ""}`}
      </button>
      {msg && (
        <div className={msg.kind === "ok" ? "notice" : "error"}>
          {msg.text} {msg.link && <a href={msg.link} target="_blank" rel="noreferrer">View tx ↗</a>}
          {msg.kind === "ok" && mode === "paper" && <> · <a href="/portfolio">Portfolio →</a></>}
        </div>
      )}
      <p className="fine">{mode === "live" ? "Live orders spend USDC from your wallet · $5 minimum · via Jupiter" : "Paper trade · real prices, fake money"}</p>
    </>
  );
}

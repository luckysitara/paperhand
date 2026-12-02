"use client";
import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getEvent } from "@/lib/api";
import { findPerpForEvent } from "@/lib/pairs";
import { usePerps } from "@/components/Providers";
import PredictionTicket from "@/components/PredictionTicket";
import PerpTicket from "@/components/PerpTicket";
import PriceChart from "@/components/PriceChart";
import ActivityFeed from "@/components/ActivityFeed";
import { cents, compactUsd, microToUsd, pct, timeLeft, usd } from "@/lib/format";
import { usePaper, perpPnl, paperClosePrediction, paperClosePerp } from "@/lib/paper";
import TokenIcon from "@/components/TokenIcon";
import { useMode } from "@/components/Providers";
import type { JupEvent } from "@/lib/types";

export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const eventId = decodeURIComponent(id);
  const [ev, setEv] = useState<JupEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [marketId, setMarketId] = useState<string | null>(null);
  const { markets: perpMarkets, stats } = usePerps();
  const [perpSymbol, setPerpSymbol] = useState<string | null>(null);
  const [tab, setTab] = useState<"predict" | "perp">("predict");
  const { mode } = useMode();
  const paper = usePaper();

  // One shared stake so both products express the same conviction like-for-like.
  const [stake, setStake] = useState(25);
  const [predSide, setPredSide] = useState<"yes" | "no">("yes");
  const [perpSide, setPerpSide] = useState<"long" | "short">("long");
  const [leverage, setLeverage] = useState(5);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getEvent(eventId)
        .then((e) => {
          if (!alive) return;
          setEv(e);
          setMarketId((cur) => cur ?? (e.markets ?? []).find((m) => m.status === "open")?.marketId ?? e.markets?.[0]?.marketId ?? null);
        })
        .catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, 10000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [eventId]);

  const autoPerp = useMemo(() => (ev ? findPerpForEvent(ev, perpMarkets) : null), [ev, perpMarkets]);
  const perp = perpMarkets.find((m) => m.symbol === (perpSymbol ?? autoPerp?.symbol)) ?? null;
  const market = ev?.markets?.find((m) => m.marketId === marketId) ?? null;

  if (error) return <div className="error">Couldn&apos;t load event: {error}</div>;
  if (!ev) return <div className="skeleton" style={{ height: 320 }} />;

  const yes = microToUsd(market?.pricing?.buyYesPriceUsd);
  const p = microToUsd(predSide === "yes" ? market?.pricing?.buyYesPriceUsd : market?.pricing?.buyNoPriceUsd);
  const predWin = p ? stake * (1 / p - 1) : null;
  const matchMove = predWin !== null ? predWin / stake / leverage : null;
  const s = perp ? stats[perp.symbol] : undefined;
  const chg = s && s.prev_day_mark_price ? ((s.mark_price - s.prev_day_mark_price) / s.prev_day_mark_price) * 100 : null;
  const multi = (ev.markets?.length ?? 0) > 1;

  return (
    <div>
      <Link href="/" className="back">← Markets</Link>
      <div className="layout">
        <div>
          <div className="box">
            <div className="event-head">
              {ev.metadata?.imageUrl ? <img src={ev.metadata.imageUrl} alt="" className="thumb lg" /> : <TokenIcon title={ev.metadata?.title ?? ev.eventId} size={56} className="lg" />}
              <div>
                <h1>{ev.metadata?.title ?? ev.eventId}</h1>
                <div className="meta">
                  <span style={{ textTransform: "capitalize" }}>{ev.category}</span>
                  <span>Vol <b>{compactUsd(ev.volumeUsd)}</b></span>
                  {market && <span>Ends in <b>{timeLeft(market.closeTime)}</b></span>}
                  {ev.isLive && <span><i className="dot" />Live</span>}
                </div>
              </div>
            </div>

            {!multi && market && (
              <>
                <div className="big-prob">
                  <b>{yes !== null ? `${Math.round(yes * 100)}%` : "—"}</b>
                  <span className="muted">chance of Yes</span>
                </div>
                <div className="bar"><i style={{ width: `${(yes ?? 0) * 100}%` }} /></div>
              </>
            )}

            {multi && (
              <div style={{ marginTop: 18 }}>
                <div className="thead"><span>Outcome</span><span>Chance</span><span /></div>
                <div className="table">
                  {ev.markets!.map((m) => {
                    const y = microToUsd(m.pricing?.buyYesPriceUsd);
                    const n = microToUsd(m.pricing?.buyNoPriceUsd);
                    return (
                      <div key={m.marketId} className={m.marketId === marketId ? "trow on" : "trow"} onClick={() => { setMarketId(m.marketId); setTab("predict"); }} role="button">
                        <div>
                          <div className="name">{m.title ?? m.marketId}</div>
                          <div className="sub">{m.status === "open" ? timeLeft(m.closeTime) : m.result ? `Resolved ${m.result.toUpperCase()}` : m.status}</div>
                        </div>
                        <span className="prob">{y !== null ? `${Math.round(y * 100)}%` : "—"}</span>
                        <span className="yn">
                          <button className="btn-yes" onClick={(e) => { e.stopPropagation(); setMarketId(m.marketId); setPredSide("yes"); setTab("predict"); }}>Yes {cents(y)}</button>
                          <button className="btn-no" onClick={(e) => { e.stopPropagation(); setMarketId(m.marketId); setPredSide("no"); setTab("predict"); }}>No {cents(n)}</button>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {marketId && <PriceChart marketId={marketId} />}

          {marketId && <ActivityFeed marketId={marketId} />}

          <div className="box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <b>Same {usd(stake, 0)}, two ways</b>
              <span className="muted tiny">Updates with your trade inputs</span>
            </div>
            <div className="compare-grid">
              <div className="cmp">
                <div className="cmp-label"><span className="badge pred">Predict · {predSide === "yes" ? "Yes" : "No"}</span></div>
                <div className="cmp-line"><span>If right</span><span className="pos">+{usd(predWin)}</span></div>
                <div className="cmp-line"><span>If wrong</span><span className="neg">-{usd(stake)}</span></div>
                <div className="cmp-line"><span>Price path</span><span>Doesn&apos;t matter</span></div>
              </div>
              <div className="cmp">
                <div className="cmp-label">
                  <span className="badge perp">Perp · {perpSide === "long" ? "Long" : "Short"} {leverage}x</span>
                  {perp && <span>{perp.symbol}</span>}
                </div>
                {perp ? (
                  <>
                    <div className="cmp-line"><span>Per 1% move</span><span>{usd(stake * leverage * 0.01)}</span></div>
                    <div className="cmp-line"><span>Move to match</span><span>{matchMove !== null ? `${(matchMove * 100).toFixed(1)}%` : "—"}</span></div>
                    <div className="cmp-line"><span>Liquidated at</span><span className="neg">~{(100 / leverage).toFixed(0)}% against</span></div>
                  </>
                ) : (
                  <div className="muted tiny">Pick a perp in the trade panel to compare.</div>
                )}
              </div>
            </div>
          </div>

          {mode === "paper" && (paper.predictions.filter(p => p.eventId === eventId).length > 0 || paper.perps.filter(p => p.eventId === eventId).length > 0) && (
            <div className="box">
              <b>Your positions</b>
              <div className="list" style={{ marginTop: 10, border: 0 }}>
                {paper.predictions.filter(p => p.eventId === eventId).map(p => {
                  const exit = microToUsd(p.isYes ? market?.pricing?.sellYesPriceUsd : market?.pricing?.sellNoPriceUsd);
                  const value = exit !== null ? p.contracts * exit : null;
                  const pnl = value !== null ? value - p.cost : null;
                  return (
                    <div key={p.id} className="lrow" style={{ padding: "10px 0" }}>
                      <div>
                        <div className="title">{p.isYes ? "YES" : "NO"} · {p.title}</div>
                        <div className="muted tiny">{p.contracts.toFixed(2)} shares @ {cents(p.entryPrice)}</div>
                      </div>
                      <div className={`pnl ${pnl !== null && pnl >= 0 ? "pos" : "neg"}`}>{usd(pnl)}</div>
                      <button className="ghost" disabled={exit === null} onClick={() => exit !== null && paperClosePrediction(p.id, exit)}>Sell</button>
                    </div>
                  );
                })}
                {paper.perps.filter(p => p.eventId === eventId).map(p => {
                  const mark = stats[p.symbol]?.mark_price;
                  const pnl = mark ? Math.max(perpPnl(p, mark), -p.margin) : null;
                  return (
                    <div key={p.id} className="lrow" style={{ padding: "10px 0" }}>
                      <div>
                        <div className="title"><span className={p.side === "long" ? "pos" : "neg"}>{p.side === "long" ? "Long" : "Short"}</span> {p.symbol} · {p.leverage}x</div>
                        <div className="muted tiny">{usd(p.margin)} margin · entry {usd(p.entryPrice)}</div>
                      </div>
                      <div className={`pnl ${pnl !== null && pnl >= 0 ? "pos" : "neg"}`}>{usd(pnl)}</div>
                      <button className="ghost" disabled={!mark} onClick={() => mark && paperClosePerp(p.id, mark)}>Close</button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {market?.rulesPrimary && (
            <div className="box">
              <details className="rules">
                <summary>Rules</summary>
                <p>{market.rulesPrimary}</p>
              </details>
            </div>
          )}
        </div>

        <aside className="trade">
          <div className="tabs">
            <button className={tab === "predict" ? "on" : ""} onClick={() => setTab("predict")}>Predict</button>
            <button className={tab === "perp" ? "on" : ""} onClick={() => setTab("perp")}>Perp</button>
          </div>

          {tab === "predict" ? (
            market ? (
              <>
                {multi && <div className="muted tiny" style={{ padding: "0 4px" }}>{market.title}</div>}
                <PredictionTicket
                  market={market}
                  eventId={ev.eventId}
                  eventTitle={ev.metadata?.title ?? ev.eventId}
                  amount={stake}
                  setAmount={setStake}
                  side={predSide}
                  setSide={setPredSide}
                />
              </>
            ) : (
              <div className="empty">No tradable market.</div>
            )
          ) : (
            <>
              <div className="pair-select">
                <select value={perp?.symbol ?? ""} onChange={(e) => setPerpSymbol(e.target.value || null)}>
                  {!perp && <option value="">Select market</option>}
                  {perpMarkets.map((m) => (
                    <option key={m.symbol} value={m.symbol}>{m.symbol}</option>
                  ))}
                </select>
                {s && (
                  <div className="pair-price">
                    <b>{usd(s.mark_price, s.mark_price < 10 ? 4 : 2)}</b>
                    <div className={`tiny ${chg !== null && chg >= 0 ? "pos" : "neg"}`}>{pct(chg)} 24h</div>
                  </div>
                )}
              </div>
              {perp ? (
                <PerpTicket
                  market={perp}
                  eventId={ev.eventId}
                  margin={stake}
                  setMargin={setStake}
                  side={perpSide}
                  setSide={setPerpSide}
                  leverage={leverage}
                  setLeverage={setLeverage}
                />
              ) : (
                <div className="empty">Choose a Phoenix market to trade this view with leverage.</div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

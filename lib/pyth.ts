"use client";
import { useEffect, useMemo, useRef, useState } from "react";

type Quote = { price: number; publishTime: number };

export function usePythPrices(assets: string[], intervalMs = 1000): Record<string, number> {
  const key = useMemo(() => [...new Set(assets)].sort().join(","), [assets]);
  const [prices, setPrices] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!key) return;
    let alive = true;
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await fetch(`/api/pyth?assets=${key}`, { cache: "no-store" });
        if (!r.ok) return;
        const body = (await r.json()) as { prices?: Record<string, Quote> };
        if (!alive || !body.prices) return;
        setPrices((prev) => {
          const next = { ...prev };
          for (const [a, q] of Object.entries(body.prices!)) if (q.price > 0) next[a] = q.price;
          return next;
        });
      } catch {
        /* keep last prices */
      } finally {
        inFlight = false;
      }
    };
    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [key, intervalMs]);

  return prices;
}

const openPriceCache = new Map<string, number>();
const pending = new Set<string>();

const preregistered = new Set<string>();

export function useOpenPrices(rounds: Array<{ roundId: string; asset: string; openTime: number }>): Record<string, number> {
  const [, bump] = useState(0);
  const roundsRef = useRef(rounds);
  roundsRef.current = rounds;

  const now = Date.now() / 1000;

  // Pre-register upcoming rounds so the server schedules precise captures
  useEffect(() => {
    const upcoming = rounds.filter((r) => r.openTime > now && r.openTime <= now + 20 * 60);
    if (!upcoming.length) return;
    const byTime = new Map<number, string[]>();
    for (const r of upcoming) {
      const key = `${r.asset}:${Math.floor(r.openTime)}`;
      if (preregistered.has(key)) continue;
      preregistered.add(key);
      const at = Math.floor(r.openTime);
      byTime.set(at, [...(byTime.get(at) ?? []), r.asset]);
    }
    if (!byTime.size) return;
    for (const [at, assets] of byTime) {
      fetch(`/api/pyth?assets=${assets.join(",")}&at=${at}`).catch(() => {});
    }
  }, [rounds, now > Math.floor(now) ? Math.floor(now) : Math.floor(now)]);

  const wanted = useMemo(
    () =>
      rounds
        .filter((r) => r.openTime > 0 && r.openTime <= Date.now() / 1000)
        .map((r) => `${r.asset}:${Math.floor(r.openTime)}`)
        .sort()
        .join("|"),
    [rounds]
  );

  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const byTime = new Map<number, string[]>();
    for (const k of wanted.split("|")) {
      if (openPriceCache.has(k) || pending.has(k)) continue;
      const [asset, t] = k.split(":");
      const at = Number(t);
      byTime.set(at, [...(byTime.get(at) ?? []), asset]);
    }
    const load = async () => {
      await Promise.all(
        [...byTime.entries()].map(async ([at, assets]) => {
          assets.forEach((a) => pending.add(`${a}:${at}`));
          try {
            const r = await fetch(`/api/pyth?assets=${assets.join(",")}&at=${at}`);
            if (!r.ok) return;
            const body = (await r.json()) as { prices?: Record<string, Quote> };
            for (const [a, q] of Object.entries(body.prices ?? {})) if (q.price > 0) openPriceCache.set(`${a}:${at}`, q.price);
          } catch {
            /* retried on the next rounds refresh */
          } finally {
            assets.forEach((a) => pending.delete(`${a}:${at}`));
          }
        })
      );
      if (alive) bump((n) => n + 1);
    };
    load();

    // For rounds that just opened (< 10s ago), re-fetch after 3s to pick up precise capture
    const justOpened = [...byTime.entries()].filter(([at]) => Date.now() / 1000 - at < 10);
    if (justOpened.length && alive) {
      const timer = setTimeout(() => { if (alive) load(); }, 3000);
      return () => { alive = false; clearTimeout(timer); };
    }
    return () => { alive = false; };
  }, [wanted]);

  const out: Record<string, number> = {};
  for (const r of roundsRef.current) {
    const p = openPriceCache.get(`${r.asset}:${Math.floor(r.openTime)}`);
    if (p) out[r.roundId] = p;
  }
  return out;
}

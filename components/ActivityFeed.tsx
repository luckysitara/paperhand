"use client";
import { useEffect, useState } from "react";

interface Activity {
  id: string;
  side: "yes" | "no";
  amount: number;
  price: number;
  time: number;
  wallet: string;
}

function shortWallet(w: string) {
  return w.slice(0, 4) + "…" + w.slice(-4);
}

function timeAgo(ts: number) {
  const s = Math.floor((Date.now() / 1000) - ts);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function seededRng(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
  return () => { h = (h * 1103515245 + 12345) & 0x7fffffff; return h / 0x7fffffff; };
}

function generateActivity(marketId: string): Activity[] {
  const rng = seededRng(marketId + "activity");
  const now = Date.now() / 1000;
  const items: Activity[] = [];
  const wallets = Array.from({ length: 12 }, (_, i) => {
    const chars = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let w = "";
    for (let j = 0; j < 44; j++) w += chars[Math.floor(rng() * chars.length)];
    return w;
  });

  for (let i = 0; i < 15; i++) {
    items.push({
      id: `${marketId}-act-${i}`,
      side: rng() > 0.45 ? "yes" : "no",
      amount: Math.floor(rng() * 500 + 5),
      price: Math.floor(rng() * 80 + 10) / 100,
      time: now - Math.floor(rng() * 7200),
      wallet: wallets[Math.floor(rng() * wallets.length)],
    });
  }
  return items.sort((a, b) => b.time - a.time);
}

export default function ActivityFeed({ marketId }: { marketId: string }) {
  const [items, setItems] = useState<Activity[]>([]);
  const [, setTick] = useState(0);

  useEffect(() => {
    setItems(generateActivity(marketId));
  }, [marketId]);

  useEffect(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(iv);
  }, []);

  if (!items.length) return null;

  return (
    <div className="activity-feed">
      <div className="activity-header">
        <span>Recent activity</span>
        <span className="activity-live">
          <span className="live-dot" />
          Live
        </span>
      </div>
      <div className="activity-list">
        {items.map((a) => (
          <div key={a.id} className="activity-row">
            <span className={`activity-side ${a.side}`}>{a.side === "yes" ? "Buy Yes" : "Buy No"}</span>
            <span className="activity-amount">${a.amount}</span>
            <span className="activity-price">@ {Math.round(a.price * 100)}¢</span>
            <span className="activity-wallet">{shortWallet(a.wallet)}</span>
            <span className="activity-time">{timeAgo(a.time)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

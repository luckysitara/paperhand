"use client";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { RPC_URL } from "@/lib/solana";
import { phoenixMarkets, phoenixStats } from "@/lib/api";
import { registerLogos } from "@/lib/logos";
import type { PhoenixMarket, PhoenixStats } from "@/lib/types";

// ---------- Paper / Live mode ----------
type Mode = "paper" | "live";
const ModeCtx = createContext<{ mode: Mode; setMode: (m: Mode) => void }>({ mode: "paper", setMode: () => {} });
export const useMode = () => useContext(ModeCtx);

// ---------- Phoenix market data (shared, polled) ----------
interface PerpData {
  markets: PhoenixMarket[];
  stats: Record<string, PhoenixStats>;
  error: string | null;
}
const PerpCtx = createContext<PerpData>({ markets: [], stats: {}, error: null });
export const usePerps = () => useContext(PerpCtx);

function PerpDataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<PerpData>({ markets: [], stats: {}, error: null });
  useEffect(() => {
    let alive = true;
    phoenixMarkets()
      .then((markets) => {
        if (!alive) return;
        const logos: Record<string, string> = {};
        for (const m of markets) {
          const base = m.symbol.replace(/-USD$/i, "").replace(/-PERP$/i, "");
          const uri = (m.metadata as Record<string, unknown> | null)?.logoUri;
          if (typeof uri === "string" && uri) logos[base] = uri;
        }
        registerLogos(logos);
        setData((d) => ({ ...d, markets }));
      })
      .catch((e) => alive && setData((d) => ({ ...d, error: String(e.message ?? e) })));
    const tick = () =>
      phoenixStats()
        .then((list) => {
          if (!alive) return;
          const stats: Record<string, PhoenixStats> = {};
          list.forEach((s) => (stats[s.symbol] = s));
          setData((d) => ({ ...d, stats, error: null }));
        })
        .catch((e) => alive && setData((d) => ({ ...d, error: String(e.message ?? e) })));
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return <PerpCtx.Provider value={data}>{children}</PerpCtx.Provider>;
}

export default function Providers({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<Mode>("paper");
  useEffect(() => {
    try {
      const m = localStorage.getItem("conviction.mode");
      if (m === "live" || m === "paper") setModeState(m);
    } catch {}
  }, []);
  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem("conviction.mode", m);
    } catch {}
  };
  useEffect(() => {
    document.body.classList.toggle("mode-live", mode === "live");
    document.body.classList.toggle("mode-paper", mode === "paper");
  }, [mode]);
  // Wallet Standard auto-detects Phantom, Solflare, Backpack etc., so no adapter list is needed.
  const wallets = useMemo(() => [], []);

  return (
    <ConnectionProvider endpoint={RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <ModeCtx.Provider value={{ mode, setMode }}>
            <PerpDataProvider>{children}</PerpDataProvider>
          </ModeCtx.Provider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

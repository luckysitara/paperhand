"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import dynamic from "next/dynamic";
import { useMode } from "./Providers";
import { usePaper } from "@/lib/paper";
import { usd } from "@/lib/format";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

function HeaderInner() {
  const { mode, setMode } = useMode();
  const paper = usePaper();
  const path = usePathname();
  const feed = useSearchParams().get("feed") ?? "";
  const isMarkets = path === "/" && !feed;
  const isDegen = feed === "degen";
  const isPortfolio = feed === "portfolio";
  return (
    <>
      <header className="header">
        <Link href="/" className="brand">
          <span className="brand-mark" /> Conviction
        </Link>
        <label className="header-search">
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
      </header>
      <nav className="mobile-nav">
        <Link href="/" className={isMarkets || path.startsWith("/event") ? "active" : ""}>
          <span className="mobile-nav-icon">&#x1F4CA;</span>
          Markets
        </Link>
        <Link href="/?feed=degen" className={isDegen ? "active" : ""}>
          <span className="mobile-nav-icon">&#x26A1;</span>
          Degen
        </Link>
        <Link href="/?feed=portfolio" className={isPortfolio ? "active" : ""}>
          <span className="mobile-nav-icon">&#x1F4B0;</span>
          Portfolio
        </Link>
      </nav>
    </>
  );
}

export default function Header() {
  return <Suspense><HeaderInner /></Suspense>;
}

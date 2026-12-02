"use client";
import { useEffect, useRef } from "react";

interface TVChartProps {
  symbol: string;
}

export default function TVChart({ symbol }: TVChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<unknown>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    containerRef.current.innerHTML = "";

    const tvSymbol = mapToTVSymbol(symbol);

    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/tv.js";
    script.async = true;
    script.onload = () => {
      if (!containerRef.current) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const TradingView = (window as any).TradingView;
      if (!TradingView) return;
      widgetRef.current = new TradingView.widget({
        container_id: containerRef.current.id,
        symbol: tvSymbol,
        interval: "15",
        timezone: "Etc/UTC",
        theme: "dark",
        style: "1",
        locale: "en",
        toolbar_bg: "#121317",
        enable_publishing: false,
        hide_side_toolbar: false,
        hide_top_toolbar: false,
        allow_symbol_change: false,
        save_image: false,
        height: "100%",
        width: "100%",
        autosize: true,
        backgroundColor: "#08090b",
        gridColor: "rgba(255,255,255,0.03)",
        overrides: {
          "paneProperties.background": "#08090b",
          "paneProperties.backgroundType": "solid",
          "scalesProperties.backgroundColor": "#08090b",
          "mainSeriesProperties.candleStyle.upColor": "#3fd17f",
          "mainSeriesProperties.candleStyle.downColor": "#f25f5c",
          "mainSeriesProperties.candleStyle.wickUpColor": "#3fd17f",
          "mainSeriesProperties.candleStyle.wickDownColor": "#f25f5c",
          "mainSeriesProperties.candleStyle.borderUpColor": "#3fd17f",
          "mainSeriesProperties.candleStyle.borderDownColor": "#f25f5c",
        },
      });
    };
    document.head.appendChild(script);

    return () => {
      widgetRef.current = null;
    };
  }, [symbol]);

  const id = `tv-chart-${symbol.replace(/[^a-zA-Z0-9]/g, "")}`;

  return <div ref={containerRef} id={id} className="tv-chart-container" />;
}

function mapToTVSymbol(phoenixSymbol: string): string {
  const base = phoenixSymbol.replace(/-PERP$/i, "").replace(/-USD$/i, "");

  const forex: Record<string, string> = {
    EURUSD: "FX:EURUSD", USDJPY: "FX:USDJPY", GBPUSD: "FX:GBPUSD",
    AUDUSD: "FX:AUDUSD", USDCAD: "FX:USDCAD", USDCHF: "FX:USDCHF",
    NZDUSD: "FX:NZDUSD", EURGBP: "FX:EURGBP", EURJPY: "FX:EURJPY",
    GBPJPY: "FX:GBPJPY",
  };
  if (forex[base]) return forex[base];

  const equities: Record<string, string> = {
    TSLA: "NASDAQ:TSLA", NVDA: "NASDAQ:NVDA", MSTR: "NASDAQ:MSTR",
    AAPL: "NASDAQ:AAPL", AMZN: "NASDAQ:AMZN", MSFT: "NASDAQ:MSFT",
    GOOG: "NASDAQ:GOOG", META: "NASDAQ:META", COIN: "NASDAQ:COIN",
    CBRS: "AMEX:CBRS", ANT: "HKEX:9988", SNDK: "NASDAQ:WDC",
    SPCX: "NYSE:SPCX", SKHYNIX: "KRX:000660",
  };
  if (equities[base]) return equities[base];

  const crypto: Record<string, string> = {
    SOL: "BINANCE:SOLUSDT", BTC: "BINANCE:BTCUSDT", ETH: "BINANCE:ETHUSDT",
    DOGE: "BINANCE:DOGEUSDT", XRP: "BINANCE:XRPUSDT", BNB: "BINANCE:BNBUSDT",
    HYPE: "BYBIT:HYPEUSDT", JUP: "BYBIT:JUPUSDT", SUI: "BINANCE:SUIUSDT",
    AVAX: "BINANCE:AVAXUSDT", LINK: "BINANCE:LINKUSDT", WIF: "BYBIT:WIFUSDT",
    BONK: "BYBIT:BONKUSDT", PEPE: "BINANCE:PEPEUSDT", ARB: "BINANCE:ARBUSDT",
    OP: "BINANCE:OPUSDT", APT: "BINANCE:APTUSDT", TIA: "BINANCE:TIAUSDT",
    SEI: "BINANCE:SEIUSDT", INJ: "BINANCE:INJUSDT", ONDO: "BYBIT:ONDOUSDT",
    RENDER: "BINANCE:RENDERUSDT", NEAR: "BINANCE:NEARUSDT", FTM: "BINANCE:FTMUSDT",
    PYTH: "BYBIT:PYTHUSDT", JTO: "BYBIT:JTOUSDT", W: "BYBIT:WUSDT",
    TNSR: "BYBIT:TNSRUSDT", RAY: "BYBIT:RAYUSDT", ZEC: "BINANCE:ZECUSDT",
    LIT: "BINANCE:LITUSDT", MON: "BYBIT:MONUSDT", SPCX: "BYBIT:SPCXUSDT",
  };
  return crypto[base] ?? `BINANCE:${base}USDT`;
}

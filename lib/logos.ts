const STATIC_LOGOS: Record<string, string> = {
  BTC: "https://assets.coingecko.com/coins/images/1/standard/bitcoin.png",
  ETH: "https://assets.coingecko.com/coins/images/279/standard/ethereum.png",
  SOL: "https://assets.coingecko.com/coins/images/4128/standard/solana.png",
  XRP: "https://assets.coingecko.com/coins/images/44/standard/xrp-symbol-white-128.png",
  DOGE: "https://assets.coingecko.com/coins/images/5/standard/dogecoin.png",
  BNB: "https://assets.coingecko.com/coins/images/825/standard/bnb-icon2_400x400.png",
  HYPE: "https://assets.coingecko.com/coins/images/40845/standard/hyperliquid.jpeg",
  JUP: "https://assets.coingecko.com/coins/images/34188/standard/jup.png",
  ZEC: "https://assets.coingecko.com/coins/images/486/standard/circle-zcash-color.png",
  NEAR: "https://assets.coingecko.com/coins/images/10365/standard/near.jpg",
  ANT: "https://assets.coingecko.com/coins/images/681/standard/ant.png",
  SNDK: "https://assets.coingecko.com/coins/images/35709/standard/sndk.png",
  SPCX: "https://assets.coingecko.com/coins/images/36123/standard/spcx.png",
  SKHYNIX: "https://assets.coingecko.com/coins/images/36124/standard/skhynix.png",
};

const dynamicLogos: Record<string, string> = {};

export function registerLogos(logos: Record<string, string>) {
  Object.assign(dynamicLogos, logos);
}

export function logoUrl(symbol: string): string | null {
  if (dynamicLogos[symbol]) return dynamicLogos[symbol];
  if (STATIC_LOGOS[symbol]) return STATIC_LOGOS[symbol];
  return `https://assets.coincap.io/assets/icons/${symbol.toLowerCase()}@2x.png`;
}

const TITLE_KEYWORDS: [string, string][] = [
  ["bitcoin", "BTC"],
  ["btc", "BTC"],
  ["solana", "SOL"],
  ["sol ", "SOL"],
  ["ethereum", "ETH"],
  ["eth ", "ETH"],
  ["xrp", "XRP"],
  ["ripple", "XRP"],
  ["bnb", "BNB"],
  ["binance", "BNB"],
  ["doge", "DOGE"],
  ["dogecoin", "DOGE"],
  ["nvidia", "NVDA"],
  ["nvda", "NVDA"],
  ["gold", "XAU"],
  ["fed ", "FED"],
  ["rate", "FED"],
  ["hype", "HYPE"],
  ["hyperliquid", "HYPE"],
  ["jup", "JUP"],
  ["jupiter", "JUP"],
];

export function assetFromTitle(title: string): string | null {
  const t = title.toLowerCase();
  for (const [kw, asset] of TITLE_KEYWORDS) {
    if (t.includes(kw)) return asset;
  }
  return null;
}

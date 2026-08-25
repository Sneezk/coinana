/** Genormaliseerde marktdata, onafhankelijk van welke provider hem leverde. */
export type MarketData = {
  mint: string;
  symbol: string;
  name: string;
  pairAddress: string;
  dexId: string;
  pairCreatedAt: number | null;
  poolAgeMinutes: number | null;
  priceUsd: number | null;
  priceNative: number | null;
  liquidityUsd: number | null;
  marketCap: number | null;
  fdv: number | null;
  volume: { m5: number; h1: number; h6: number; h24: number };
  change: { m5: number; h1: number; h6: number; h24: number };
  txns: {
    m5: { buys: number; sells: number };
    h1: { buys: number; sells: number };
    h24: { buys: number; sells: number };
  };
  socials: number;
  hasWebsite: boolean;
};

/** Genormaliseerde security data, samengevoegd uit alle beschikbare providers. */
export type SecurityData = {
  mint: string;
  /** true = authority is nog actief, oftewel gevaarlijk. */
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  mutableMetadata: boolean | null;
  isToken2022: boolean | null;
  transferFeePct: number | null;
  creator: string | null;
  creatorPct: number | null;
  top1Pct: number | null;
  top5Pct: number | null;
  top10Pct: number | null;
  insiderPct: number | null;
  holderCount: number | null;
  lpLockedPct: number | null;
  rugcheckScore: number | null;
  /** Welke providers daadwerkelijk data hebben geleverd. */
  sources: string[];
  /** Gerapporteerde risico's, per provider, ongewijzigd bewaard. */
  risks: { source: string; name: string; level: string; description?: string }[];
};

export type QuoteResult = {
  inputMint: string;
  outputMint: string;
  inAmount: number;
  outAmount: number;
  priceImpactPct: number;
  routeHops: number;
  routeLabels: string[];
};

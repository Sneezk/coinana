import { getJson } from '../lib/http.ts';
import { logger } from '../lib/logger.ts';
import type { MarketData } from './types.ts';

const log = logger('dexscreener');
const BASE = 'https://api.dexscreener.com';

type DsPair = {
  chainId: string;
  dexId: string;
  pairAddress: string;
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { address: string; symbol: string };
  priceUsd?: string;
  priceNative?: string;
  txns?: Record<string, { buys: number; sells: number }>;
  volume?: Record<string, number>;
  priceChange?: Record<string, number>;
  liquidity?: { usd?: number; base?: number; quote?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: { websites?: unknown[]; socials?: unknown[] };
};

type DsListItem = { chainId: string; tokenAddress: string };

const n = (v: unknown): number => {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
};

function normalize(pair: DsPair): MarketData {
  const created = pair.pairCreatedAt ?? null;
  return {
    mint: pair.baseToken.address,
    symbol: pair.baseToken.symbol,
    name: pair.baseToken.name,
    pairAddress: pair.pairAddress,
    dexId: pair.dexId,
    pairCreatedAt: created,
    poolAgeMinutes: created ? (Date.now() - created) / 60_000 : null,
    priceUsd: pair.priceUsd ? n(pair.priceUsd) : null,
    priceNative: pair.priceNative ? n(pair.priceNative) : null,
    liquidityUsd: pair.liquidity?.usd ?? null,
    marketCap: pair.marketCap ?? null,
    fdv: pair.fdv ?? null,
    volume: {
      m5: n(pair.volume?.m5),
      h1: n(pair.volume?.h1),
      h6: n(pair.volume?.h6),
      h24: n(pair.volume?.h24),
    },
    change: {
      m5: n(pair.priceChange?.m5),
      h1: n(pair.priceChange?.h1),
      h6: n(pair.priceChange?.h6),
      h24: n(pair.priceChange?.h24),
    },
    txns: {
      m5: { buys: n(pair.txns?.m5?.buys), sells: n(pair.txns?.m5?.sells) },
      h1: { buys: n(pair.txns?.h1?.buys), sells: n(pair.txns?.h1?.sells) },
      h24: { buys: n(pair.txns?.h24?.buys), sells: n(pair.txns?.h24?.sells) },
    },
    socials: pair.info?.socials?.length ?? 0,
    hasWebsite: (pair.info?.websites?.length ?? 0) > 0,
  };
}

/**
 * Een token handelt vaak in meerdere pools. De diepste pool bepaalt of je er
 * uberhaupt uit komt, dus die gebruiken we als referentie.
 */
export async function getMarket(mint: string): Promise<MarketData | null> {
  const res = await getJson<{ pairs: DsPair[] | null }>(`${BASE}/latest/dex/tokens/${mint}`);
  const pairs = (res?.pairs ?? []).filter((p) => p.chainId === 'solana' && p.baseToken.address === mint);
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  return normalize(pairs[0]);
}

/** Meerdere mints tegelijk; DexScreener accepteert tot 30 adressen per call. */
export async function getMarkets(mints: string[]): Promise<Map<string, MarketData>> {
  const out = new Map<string, MarketData>();
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30);
    const res = await getJson<{ pairs: DsPair[] | null }>(`${BASE}/latest/dex/tokens/${batch.join(',')}`);
    const pairs = (res?.pairs ?? []).filter((p) => p.chainId === 'solana');
    for (const pair of pairs) {
      const mint = pair.baseToken.address;
      const existing = out.get(mint);
      if (!existing || (pair.liquidity?.usd ?? 0) > (existing.liquidityUsd ?? 0)) {
        out.set(mint, normalize(pair));
      }
    }
  }
  return out;
}

/**
 * Discovery. De publieke DexScreener endpoints geven promoted/geupdate tokens,
 * niet letterlijk elke nieuwe pool. Voor echte new-pool detectie hang je hier
 * later een Helius/Bitquery websocket naast -- de rest van de pipeline
 * verandert daar niet van.
 */
export async function discover(): Promise<{ mint: string; source: string }[]> {
  const found = new Map<string, string>();

  const boosts = await getJson<DsListItem[]>(`${BASE}/token-boosts/latest/v1`);
  for (const item of boosts ?? []) {
    if (item.chainId === 'solana') found.set(item.tokenAddress, 'boosts');
  }

  const profiles = await getJson<DsListItem[]>(`${BASE}/token-profiles/latest/v1`);
  for (const item of profiles ?? []) {
    if (item.chainId === 'solana' && !found.has(item.tokenAddress)) {
      found.set(item.tokenAddress, 'profiles');
    }
  }

  const top = await getJson<DsListItem[]>(`${BASE}/token-boosts/top/v1`);
  for (const item of top ?? []) {
    if (item.chainId === 'solana' && !found.has(item.tokenAddress)) {
      found.set(item.tokenAddress, 'top-boosts');
    }
  }

  log.debug(`discovered ${found.size} solana tokens`);
  return [...found].map(([mint, source]) => ({ mint, source }));
}

/** Extra discovery-kanaal: bestaande tokens die nu bewegen. */
export async function searchMovers(query: string): Promise<MarketData[]> {
  const res = await getJson<{ pairs: DsPair[] | null }>(
    `${BASE}/latest/dex/search?q=${encodeURIComponent(query)}`,
  );
  return (res?.pairs ?? [])
    .filter((p) => p.chainId === 'solana')
    .map(normalize);
}

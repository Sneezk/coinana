import { getJson } from '../lib/http.ts';
import { logger } from '../lib/logger.ts';
import { SOL_MINT, USDC_MINT } from '../config.ts';
import type { QuoteResult } from './types.ts';

const log = logger('jupiter');
const BASE = 'https://lite-api.jup.ag/swap/v1';
const LAMPORTS_PER_SOL = 1_000_000_000;

type JupQuote = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  priceImpactPct: string;
  routePlan?: { swapInfo: { label?: string } }[];
};

export async function quote(
  inputMint: string,
  outputMint: string,
  amount: number,
  slippageBps = 100,
): Promise<QuoteResult | null> {
  const url =
    `${BASE}/quote?inputMint=${inputMint}&outputMint=${outputMint}` +
    `&amount=${Math.floor(amount)}&slippageBps=${slippageBps}`;
  const res = await getJson<JupQuote>(url);
  if (!res?.outAmount) return null;
  return {
    inputMint: res.inputMint,
    outputMint: res.outputMint,
    inAmount: Number(res.inAmount),
    outAmount: Number(res.outAmount),
    priceImpactPct: Math.abs(Number(res.priceImpactPct ?? 0)) * 100,
    routeHops: res.routePlan?.length ?? 0,
    routeLabels: (res.routePlan ?? []).map((r) => r.swapInfo.label ?? '?'),
  };
}

export type RoundTrip = {
  routable: boolean;
  buyImpactPct: number;
  sellImpactPct: number;
  /** Verlies over koop + verkoop samen. Vangt honeypots en te dunne pools. */
  roundTripLossPct: number;
  tokensOut: number;
  routeLabels: string[];
};

/**
 * De enige eerlijke liquiditeitstest: koop voor X SOL en verkoop dezelfde
 * hoeveelheid meteen terug. Wat je overhoudt is wat de markt je echt geeft.
 * Een pool met $2M "liquidity" op papier kan hier alsnog 30% verlies opleveren.
 */
export async function roundTrip(mint: string, solAmount: number): Promise<RoundTrip> {
  const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
  const buy = await quote(SOL_MINT, mint, lamports);
  if (!buy || buy.outAmount <= 0) {
    return { routable: false, buyImpactPct: 0, sellImpactPct: 0, roundTripLossPct: 100, tokensOut: 0, routeLabels: [] };
  }

  const sell = await quote(mint, SOL_MINT, buy.outAmount);
  if (!sell || sell.outAmount <= 0) {
    // Wel te kopen, niet te verkopen. Klassiek honeypot-profiel.
    log.warn(`${mint}: buyable but not sellable`);
    return {
      routable: false,
      buyImpactPct: buy.priceImpactPct,
      sellImpactPct: 100,
      roundTripLossPct: 100,
      tokensOut: buy.outAmount,
      routeLabels: buy.routeLabels,
    };
  }

  const lossPct = ((lamports - sell.outAmount) / lamports) * 100;
  return {
    routable: true,
    buyImpactPct: buy.priceImpactPct,
    sellImpactPct: sell.priceImpactPct,
    roundTripLossPct: lossPct,
    tokensOut: buy.outAmount,
    routeLabels: [...new Set([...buy.routeLabels, ...sell.routeLabels])],
  };
}

/** Prijs per token in SOL, zoals daadwerkelijk uitvoerbaar voor deze ordergrootte. */
export async function executablePriceSol(mint: string, solAmount: number): Promise<number | null> {
  const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
  const buy = await quote(SOL_MINT, mint, lamports);
  if (!buy || buy.outAmount <= 0) return null;
  return lamports / buy.outAmount;
}

/**
 * SOL-prijs in USD via een echte quote. Alle posities worden in SOL
 * geadministreerd, terwijl marktdata in USD binnenkomt.
 */
export async function solPriceUsd(): Promise<number | null> {
  const q = await quote(SOL_MINT, USDC_MINT, LAMPORTS_PER_SOL);
  if (!q || q.outAmount <= 0) return null;
  return q.outAmount / 1_000_000;
}

/** EURC op Solana. Levert de eurokoers zonder dat er een aparte FX-bron bij komt. */
export const EURC_MINT = 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr';

export async function solPriceEur(): Promise<number | null> {
  const q = await quote(SOL_MINT, EURC_MINT, LAMPORTS_PER_SOL);
  if (!q || q.outAmount <= 0) return null;
  return q.outAmount / 1_000_000;
}

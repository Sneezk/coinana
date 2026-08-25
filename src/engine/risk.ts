import type { MarketData, SecurityData } from '../providers/types.ts';
import type { RoundTrip } from '../providers/jupiter.ts';
import type { ModeGates } from '../config.ts';

/**
 * Tokens waarbij een actieve mint- of freeze-authority by design is
 * (stablecoins met een uitgever). Zonder deze uitzondering blokkeert de
 * engine terecht op de regel, maar onterecht op het token.
 */
const AUTHORITY_ALLOWLIST = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

/** Provider-flags die zo ernstig zijn dat ze de trade direct blokkeren. */
const BLOCKING_FLAGS = new Set([
  'Non transferable',
  'Balance mutable',
  'Transfer fee upgradable',
  'Transfer hook upgradable',
]);

export type RiskBreakdown = {
  mintAuthority: number;
  freezeAuthority: number;
  holderConcentration: number;
  liquidity: number;
  creatorBehaviour: number;
  lpBehaviour: number;
  tradingBehaviour: number;
};

export type RiskResult = {
  score: number;
  band: 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  breakdown: RiskBreakdown;
  blocks: string[];
  notes: string[];
};

/** Lineair schalen tussen twee grenzen, geclamped op [0, max]. */
function ramp(value: number, safeAt: number, worstAt: number, max: number): number {
  if (worstAt === safeAt) return 0;
  const t = (value - safeAt) / (worstAt - safeAt);
  return Math.max(0, Math.min(1, t)) * max;
}

function band(score: number): RiskResult['band'] {
  if (score <= 15) return 'SAFE';
  if (score <= 30) return 'LOW';
  if (score <= 45) return 'MEDIUM';
  if (score <= 60) return 'HIGH';
  return 'EXTREME';
}

const money = (value: number): string => Math.round(value).toLocaleString('nl-NL');

export function evaluateRisk(
  market: MarketData,
  security: SecurityData | null,
  roundTrip: RoundTrip | null,
  gates: ModeGates,
): RiskResult {
  const blocks: string[] = [];
  const notes: string[] = [];
  const allowlisted = AUTHORITY_ALLOWLIST.has(market.mint);

  // ---------------------------------------------------------------- HARD BLOCKS
  // Ontbrekende data is geen neutraal geval. Als geen enkele bron dit token
  // kent, weet je niet wat je koopt.
  if (!security) {
    blocks.push('Geen security data beschikbaar');
  } else {
    if (security.mintAuthorityActive === true && !allowlisted) {
      blocks.push('Mint authority actief: supply kan worden bijgemaakt');
    }
    if (security.freezeAuthorityActive === true && !allowlisted) {
      blocks.push('Freeze authority actief: je positie kan worden bevroren');
    }
    if (security.mintAuthorityActive === null && security.freezeAuthorityActive === null) {
      blocks.push('Authority-status onbekend bij alle bronnen');
    }
    if (security.top10Pct !== null && security.top10Pct > gates.maxTop10Pct) {
      blocks.push(`Top 10 holders bezitten ${security.top10Pct.toFixed(1)}% (max ${gates.maxTop10Pct}%)`);
    }
    if (security.creatorPct !== null && security.creatorPct > gates.maxCreatorPct) {
      blocks.push(`Creator bezit ${security.creatorPct.toFixed(1)}% (max ${gates.maxCreatorPct}%)`);
    }
    if (security.insiderPct !== null && security.insiderPct > gates.maxInsiderPct) {
      blocks.push(`Insider-wallets bezitten ${security.insiderPct.toFixed(1)}% (max ${gates.maxInsiderPct}%)`);
    }
    for (const risk of security.risks) {
      if (BLOCKING_FLAGS.has(risk.name)) {
        blocks.push(`${risk.name} (${risk.source})`);
      }
    }
  }

  const liquidity = market.liquidityUsd ?? 0;
  if (liquidity < gates.minLiquidityUsd) {
    blocks.push(`Liquiditeit $${money(liquidity)} onder minimum $${money(gates.minLiquidityUsd)}`);
  }
  if (market.volume.h24 < gates.minVolumeH24Usd) {
    blocks.push(`Volume 24u $${money(market.volume.h24)} te laag`);
  }
  const txnsH1 = market.txns.h1.buys + market.txns.h1.sells;
  if (txnsH1 < gates.minTxnsH1) {
    blocks.push(`Slechts ${txnsH1} transacties in het laatste uur`);
  }
  if (market.poolAgeMinutes !== null) {
    if (market.poolAgeMinutes < gates.minPoolAgeMinutes) {
      blocks.push(`Pool is ${Math.round(market.poolAgeMinutes)} min oud (min ${gates.minPoolAgeMinutes})`);
    }
    if (gates.maxPoolAgeDays !== null && market.poolAgeMinutes > gates.maxPoolAgeDays * 1440) {
      blocks.push(`Pool ouder dan ${gates.maxPoolAgeDays} dagen: valt buiten deze mode`);
    }
  }

  // De enige test die vertelt of je er ook weer uit komt.
  if (!roundTrip) {
    blocks.push('Geen route-informatie beschikbaar');
  } else if (!roundTrip.routable) {
    blocks.push(
      roundTrip.sellImpactPct >= 100
        ? 'Wel koopbaar, niet verkoopbaar: honeypot-profiel'
        : 'Geen uitvoerbare route via Jupiter',
    );
  } else {
    if (roundTrip.sellImpactPct > gates.maxExitPriceImpactPct) {
      blocks.push(`Exit price impact ${roundTrip.sellImpactPct.toFixed(2)}% boven max ${gates.maxExitPriceImpactPct}%`);
    }
    if (roundTrip.roundTripLossPct > gates.maxExitPriceImpactPct * 2 + 2) {
      blocks.push(`Round-trip verlies ${roundTrip.roundTripLossPct.toFixed(2)}%: pool te dun voor deze ordergrootte`);
    }
  }

  // ------------------------------------------------------------- RISK SCORING
  const s = security;

  const mintAuthority =
    s?.mintAuthorityActive === true ? 20 : s?.mintAuthorityActive === false ? 0 : 12;

  const freezeAuthority =
    s?.freezeAuthorityActive === true ? 20 : s?.freezeAuthorityActive === false ? 0 : 12;

  let holderConcentration = 12;
  if (s?.top10Pct != null) {
    holderConcentration = ramp(s.top10Pct, 20, 65, 16);
    if (s.insiderPct != null) holderConcentration += ramp(s.insiderPct, 5, 30, 4);
  }
  holderConcentration = Math.min(20, holderConcentration);

  // Log-schaal: het verschil tussen $50k en $200k weegt zwaarder dan tussen
  // $2M en $4M.
  const liquidityScore = ramp(-Math.log10(Math.max(liquidity, 1)), -6, -4.3, 15);

  let creatorBehaviour = s?.creatorPct != null ? ramp(s.creatorPct, 1, 20, 8) : 5;
  if (s?.mutableMetadata === true) creatorBehaviour += 2;
  creatorBehaviour = Math.min(10, creatorBehaviour);

  // LP-lock weegt zwaar bij een jonge pool en nauwelijks bij een gevestigd
  // token waar de liquiditeit over tientallen pools verspreid is.
  const ageDays = (market.poolAgeMinutes ?? 0) / 1440;
  const lpWeight = ageDays >= 30 ? 0.25 : ageDays >= 7 ? 0.6 : 1;
  const lpRaw = s?.lpLockedPct != null ? ramp(-s.lpLockedPct, -100, 0, 10) : 6;
  const lpBehaviour = lpRaw * lpWeight;

  let tradingBehaviour = 0;
  const sells24 = market.txns.h24.sells;
  const buys24 = market.txns.h24.buys;
  if (buys24 + sells24 > 0) {
    const sellShare = sells24 / (buys24 + sells24);
    tradingBehaviour += ramp(sellShare, 0.55, 0.85, 3);
  }
  if (roundTrip?.routable) {
    tradingBehaviour += ramp(roundTrip.roundTripLossPct, 1, 10, 2);
  }
  tradingBehaviour = Math.min(5, tradingBehaviour);

  const breakdown: RiskBreakdown = {
    mintAuthority,
    freezeAuthority,
    holderConcentration,
    liquidity: liquidityScore,
    creatorBehaviour,
    lpBehaviour,
    tradingBehaviour,
  };

  const score = Math.min(
    100,
    Object.values(breakdown).reduce((acc, v) => acc + v, 0),
  );

  if (s?.mutableMetadata === true) notes.push('Metadata is muteerbaar: naam en logo kunnen nog wijzigen');
  if (s?.isToken2022 === true) notes.push('Token-2022 programma: let op transfer fees en hooks');
  if (s && s.sources.length < 2) notes.push(`Slechts ${s.sources.length} security-bron beschikbaar`);
  if (allowlisted) notes.push('Token staat op de authority-allowlist (uitgever mag minten/bevriezen)');

  return { score, band: band(score), breakdown, blocks, notes };
}

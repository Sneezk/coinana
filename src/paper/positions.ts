import { POSITION, CONFIG, type SizingMode } from '../config.ts';

export type PositionState = {
  id: number;
  mint: string;
  symbol: string;
  entryPrice: number;
  sizeSol: number;
  /** Resterend percentage van de originele positie, 100 -> 0. */
  remainingPct: number;
  peakPrice: number;
  stopPrice: number;
  trailingPct: number | null;
  tpHits: number;
  openedAt: number;
};

export type SellAction = {
  pctOfPosition: number;
  reason: string;
  kind: 'TAKE_PROFIT' | 'STOP' | 'TRAILING' | 'TIME' | 'EMERGENCY';
};

export type PositionUpdate = {
  peakPrice: number;
  stopPrice: number;
  trailingPct: number | null;
  tpHits: number;
  sells: SellAction[];
};

/**
 * Trailing-afstand naar volatiliteit. Een memecoin die 60% per uur beweegt
 * tikt een trailing van 8% aan op ruis, niet op een omslag.
 */
export function trailingPctFor(volatilityH1Pct: number): number {
  const abs = Math.abs(volatilityH1Pct);
  const t = POSITION.trailing;
  if (abs >= t.highThreshold) return t.highVolatilityPct;
  if (abs >= t.lowThreshold) return t.mediumVolatilityPct;
  return t.lowVolatilityPct;
}

/**
 * Positiegrootte. Twee modi, want "2% per trade" is dubbelzinnig en het
 * verschil is bij een stop van -12% een factor acht.
 *
 *   fixed  -- positionPct van de balans gaat de trade in.
 *             10% van EUR 1000 = EUR 100 positie, max verlies EUR 12.
 *
 *   risk   -- riskPerTradePct van de balans staat op het spel.
 *             2% van EUR 1000 = EUR 20 verlies bij een stop-out,
 *             wat een positie van EUR 167 betekent.
 *
 * In beide gevallen geldt maxPositionPct als harde bovengrens, zodat een
 * ruime risico-instelling niet stilzwijgend je halve portefeuille in één
 * memecoin zet.
 */
export type SizingConfig = {
  sizing: SizingMode;
  positionPct: number;
  riskPerTradePct: number;
  maxPositionPct: number;
};

export function positionSizeSol(portfolioSol: number, config: SizingConfig = CONFIG.paper): number {
  const cap = portfolioSol * (config.maxPositionPct / 100);

  if (config.sizing === 'fixed') {
    return Math.min(portfolioSol * (config.positionPct / 100), cap);
  }

  const riskSol = portfolioSol * (config.riskPerTradePct / 100);
  const stopDistance = Math.abs(POSITION.initialStopPct) / 100;
  return Math.min(riskSol / stopDistance, cap);
}

export function initialStopPrice(entryPrice: number): number {
  return entryPrice * (1 + POSITION.initialStopPct / 100);
}

/**
 * De volledige beslisboom voor één open positie op één tick. Bewust puur:
 * geen database, geen netwerk, zodat het gedrag met een tabel testgevallen
 * te controleren is.
 */
export function evaluatePosition(
  position: PositionState,
  currentPrice: number,
  context: { volatilityH1Pct: number; rugRisk: number | null; nowMs: number },
): PositionUpdate {
  const sells: SellAction[] = [];
  const peakPrice = Math.max(position.peakPrice, currentPrice);
  const gainPct = (currentPrice / position.entryPrice - 1) * 100;

  let tpHits = position.tpHits;
  let stopPrice = position.stopPrice;
  let trailingPct = position.trailingPct;

  // Risico dat tijdens de hold ontstaat weegt zwaarder dan elke winstregel.
  if (context.rugRisk !== null && context.rugRisk >= POSITION.emergencyRugRisk) {
    sells.push({
      pctOfPosition: position.remainingPct,
      reason: `Rug risk gestegen naar ${context.rugRisk.toFixed(0)}`,
      kind: 'EMERGENCY',
    });
    return { peakPrice, stopPrice, trailingPct, tpHits, sells };
  }

  // ------------------------------------------------------------ TAKE PROFIT
  // Meerdere niveaus kunnen in één tick geraakt worden bij een snelle spike.
  while (tpHits < POSITION.takeProfitLadder.length) {
    const step = POSITION.takeProfitLadder[tpHits];
    if (gainPct < step.gainPct) break;
    sells.push({
      pctOfPosition: step.sellPct,
      reason: `Take profit ${tpHits + 1} op +${step.gainPct}% (werkelijk +${gainPct.toFixed(1)}%)`,
      kind: 'TAKE_PROFIT',
    });
    tpHits++;
  }

  // ------------------------------------------------------------------- STOP
  // Hoogste bereikte niveau wint; de stop beweegt alleen omhoog.
  const level = POSITION.stopLadder.find((l) => gainPct >= l.atGainPct);
  if (level) {
    if (level.stopAtPct === null) {
      trailingPct = trailingPctFor(context.volatilityH1Pct);
      const trailingStop = peakPrice * (1 - trailingPct / 100);
      stopPrice = Math.max(stopPrice, trailingStop);
    } else {
      const laddered = position.entryPrice * (1 + level.stopAtPct / 100);
      stopPrice = Math.max(stopPrice, laddered);
    }
  }

  const remainingAfterTp = position.remainingPct - sells.reduce((acc, s) => acc + s.pctOfPosition, 0);

  if (remainingAfterTp > 0 && currentPrice <= stopPrice) {
    sells.push({
      pctOfPosition: remainingAfterTp,
      reason:
        trailingPct !== null
          ? `Trailing stop ${trailingPct}% geraakt vanaf piek (+${((peakPrice / position.entryPrice - 1) * 100).toFixed(1)}%)`
          : `Stop loss geraakt op ${gainPct.toFixed(1)}%`,
      kind: trailingPct !== null ? 'TRAILING' : 'STOP',
    });
    return { peakPrice, stopPrice, trailingPct, tpHits, sells };
  }

  // ------------------------------------------------------------------- TIJD
  const heldMinutes = (context.nowMs - position.openedAt) / 60_000;
  if (remainingAfterTp > 0 && heldMinutes > POSITION.maxHoldMinutes) {
    sells.push({
      pctOfPosition: remainingAfterTp,
      reason: `Maximale holdtijd van ${POSITION.maxHoldMinutes} min bereikt op ${gainPct.toFixed(1)}%`,
      kind: 'TIME',
    });
  }

  return { peakPrice, stopPrice, trailingPct, tpHits, sells };
}

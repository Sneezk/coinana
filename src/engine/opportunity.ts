import type { MarketData, SecurityData } from '../providers/types.ts';

export type OpportunityBreakdown = {
  momentum: number;
  volumeSurge: number;
  buyPressure: number;
  liquidityQuality: number;
  traction: number;
};

export type OpportunityResult = {
  score: number;
  breakdown: OpportunityBreakdown;
  signals: string[];
};

function ramp(value: number, from: number, to: number, max: number): number {
  if (to === from) return 0;
  const t = (value - from) / (to - from);
  return Math.max(0, Math.min(1, t)) * max;
}

/**
 * Beoordeelt hoe interessant een token is, los van hoe gevaarlijk het is.
 * De risk engine mag dit oordeel later volledig overrulen -- een hoge
 * opportunity score is geen argument om een hard block te negeren.
 */
export function evaluateOpportunity(market: MarketData, security: SecurityData | null): OpportunityResult {
  const signals: string[] = [];

  // -------------------------------------------------------------- MOMENTUM /30
  let momentum = 0;
  momentum += ramp(market.change.h1, 0, 30, 14);
  momentum += ramp(market.change.m5, -1, 6, 8);
  momentum += ramp(market.change.h6, 0, 60, 8);

  // Een token dat vandaag al verdrievoudigd is en nu terugloopt, is meestal
  // de uitstap van iemand anders in plaats van jouw instap.
  if (market.change.h24 > 200 && market.change.m5 < 0) {
    momentum -= 10;
    signals.push('Mogelijk uitgeput: +' + market.change.h24.toFixed(0) + '% op 24u maar nu dalend');
  }
  if (market.change.h1 > 5 && market.change.m5 > 0 && market.change.h6 > 0) {
    signals.push('Consistente opwaartse structuur over 5m, 1u en 6u');
  }
  momentum = Math.max(0, Math.min(30, momentum));

  // --------------------------------------------------------- VOLUME SURGE /25
  // Volume-versnelling: wat doet het laatste venster ten opzichte van het
  // gemiddelde daarvoor. Dit vindt tokens die nu beginnen te lopen.
  const projectedH1 = market.volume.m5 * 12;
  const projectedH24 = market.volume.h1 * 24;
  const accelShort = market.volume.h1 > 0 ? projectedH1 / market.volume.h1 : 0;
  const accelLong = market.volume.h24 > 0 ? projectedH24 / market.volume.h24 : 0;

  let volumeSurge = 0;
  volumeSurge += ramp(accelShort, 1, 4, 14);
  volumeSurge += ramp(accelLong, 1, 3, 11);
  if (accelShort >= 3) {
    signals.push('Volume laatste 5 min loopt ' + accelShort.toFixed(1) + 'x boven het uurgemiddelde');
  }
  volumeSurge = Math.min(25, volumeSurge);

  // --------------------------------------------------------- BUY PRESSURE /20
  let buyPressure = 0;
  const ratio = (buys: number, sells: number): number => (sells > 0 ? buys / sells : buys > 0 ? 3 : 1);
  const ratioM5 = ratio(market.txns.m5.buys, market.txns.m5.sells);
  const ratioH1 = ratio(market.txns.h1.buys, market.txns.h1.sells);
  buyPressure += ramp(ratioM5, 1, 2.5, 11);
  buyPressure += ramp(ratioH1, 1, 2, 9);
  if (ratioH1 >= 1.8) {
    signals.push('Buy/sell ratio ' + ratioH1.toFixed(2) + ' over het laatste uur');
  }
  buyPressure = Math.min(20, buyPressure);

  // --------------------------------------------------- LIQUIDITY QUALITY /15
  const liquidity = market.liquidityUsd ?? 0;
  const mcap = market.marketCap ?? market.fdv ?? 0;
  let liquidityQuality = ramp(Math.log10(Math.max(liquidity, 1)), 4.3, 6.3, 9);

  // Verhouding liquiditeit tot marktwaarde. Onder ~2% is de waardering
  // vooral papier; boven ~4% kun je een positie kwijt zonder de koers te slopen.
  if (mcap > 0) {
    const depthRatio = (liquidity / mcap) * 100;
    liquidityQuality += ramp(depthRatio, 1, 6, 6);
    if (depthRatio < 1.5) {
      signals.push('Dunne pool: liquiditeit is slechts ' + depthRatio.toFixed(1) + '% van de marktwaarde');
    }
  }
  liquidityQuality = Math.min(15, liquidityQuality);

  // ------------------------------------------------------------- TRACTION /10
  let traction = 0;
  if (security?.holderCount != null) {
    traction += ramp(Math.log10(Math.max(security.holderCount, 1)), 2, 4.5, 6);
  }
  traction += Math.min(2, market.socials * 0.7);
  if (market.hasWebsite) traction += 1;
  traction += ramp(market.txns.h24.buys + market.txns.h24.sells, 100, 5000, 1);
  traction = Math.min(10, traction);

  const breakdown: OpportunityBreakdown = {
    momentum,
    volumeSurge,
    buyPressure,
    liquidityQuality,
    traction,
  };

  const score = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
  return { score: Math.max(0, Math.min(100, score)), breakdown, signals };
}

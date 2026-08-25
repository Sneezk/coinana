import { evaluateRisk, type RiskResult } from './risk.ts';
import { evaluateOpportunity, type OpportunityResult } from './opportunity.ts';
import { gates, type ModeGates, type TradingMode } from '../config.ts';
import type { MarketData, SecurityData } from '../providers/types.ts';
import type { RoundTrip } from '../providers/jupiter.ts';

export type Verdict = 'TRADE' | 'NO_TRADE' | 'BLOCKED';

export type TokenScore = {
  mint: string;
  symbol: string;
  mode: TradingMode;
  opportunity: OpportunityResult;
  risk: RiskResult;
  /** Opportunity, afgestraft naar rato van het risico. */
  tradeScore: number;
  verdict: Verdict;
  reasons: string[];
  exitImpactPct: number | null;
};

/**
 * Risico verlaagt de trade score multiplicatief in plaats van dat het er
 * vanaf getrokken wordt. Een token met opportunity 95 en risk 50 hoort niet
 * hoger uit te komen dan een token met opportunity 70 en risk 5.
 */
function applyRiskPenalty(opportunity: number, risk: number): number {
  const multiplier = 1 - (risk / 100) * 0.7;
  return Math.max(0, opportunity * multiplier);
}

export function scoreToken(
  market: MarketData,
  security: SecurityData | null,
  roundTrip: RoundTrip | null,
  mode: TradingMode,
  modeGates: ModeGates = gates(mode),
): TokenScore {
  const risk = evaluateRisk(market, security, roundTrip, modeGates);
  const opportunity = evaluateOpportunity(market, security);
  const tradeScore = applyRiskPenalty(opportunity.score, risk.score);

  const reasons: string[] = [];
  let verdict: Verdict;

  if (risk.blocks.length > 0) {
    verdict = 'BLOCKED';
    reasons.push(...risk.blocks);
  } else if (risk.score > modeGates.maxRugRisk) {
    verdict = 'NO_TRADE';
    reasons.push(`Rug risk ${risk.score.toFixed(0)} boven grens ${modeGates.maxRugRisk} voor mode ${mode}`);
  } else if (tradeScore < modeGates.minTradeScore) {
    verdict = 'NO_TRADE';
    reasons.push(`Trade score ${tradeScore.toFixed(1)} onder minimum ${modeGates.minTradeScore}`);
  } else {
    verdict = 'TRADE';
    reasons.push(...opportunity.signals);
    reasons.push(`Rug risk ${risk.score.toFixed(0)} (${risk.band}), opportunity ${opportunity.score.toFixed(0)}`);
  }

  return {
    mint: market.mint,
    symbol: market.symbol,
    mode,
    opportunity,
    risk,
    tradeScore,
    verdict,
    reasons,
    exitImpactPct: roundTrip?.routable ? roundTrip.sellImpactPct : null,
  };
}

/**
 * Leesbare samenvatting. Dit is het tekstje dat later door een LLM verrijkt
 * kan worden -- de cijfers zelf komen uit de rule engine, niet uit het model.
 */
export function explain(score: TokenScore): string {
  const lines: string[] = [];
  lines.push(`${score.symbol} (${score.mint.slice(0, 6)}...) -> ${score.verdict}`);
  lines.push(`  Trade score      ${score.tradeScore.toFixed(1)}/100`);
  lines.push(`  Opportunity      ${score.opportunity.score.toFixed(1)}/100`);
  lines.push(`  Rug risk         ${score.risk.score.toFixed(1)}/100 (${score.risk.band})`);
  if (score.exitImpactPct !== null) {
    lines.push(`  Exit impact      ${score.exitImpactPct.toFixed(2)}%`);
  }
  for (const reason of score.reasons) lines.push(`  - ${reason}`);
  for (const note of score.risk.notes) lines.push(`  ! ${note}`);
  return lines.join('\n');
}

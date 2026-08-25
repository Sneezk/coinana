import { all, get, run, nowIso, logRiskEvent } from '../db/index.ts';
import { CONFIG, EXECUTION, POSITION } from '../config.ts';
import { logger } from '../lib/logger.ts';
import * as jupiter from '../providers/jupiter.ts';
import * as dexscreener from '../providers/dexscreener.ts';
import { evaluatePosition, initialStopPrice, positionSizeSol, type PositionState } from './positions.ts';
import { portfolio, consecutiveLosses } from './portfolio.ts';
import { both } from '../lib/money.ts';
import type { TokenScore } from '../engine/score.ts';
import type { MarketData } from '../providers/types.ts';
import type { RoundTrip } from '../providers/jupiter.ts';

const log = logger('paper');

type PositionRow = {
  id: number;
  mint: string;
  symbol: string;
  entry_price: number;
  size_sol: number;
  remaining_pct: number;
  peak_price: number;
  stop_price: number;
  trailing_pct: number | null;
  tp_hits: number;
  opened_at: string;
  fees_sol: number;
  realized_sol: number;
};

function toState(row: PositionRow): PositionState {
  return {
    id: row.id,
    mint: row.mint,
    symbol: row.symbol,
    entryPrice: row.entry_price,
    sizeSol: row.size_sol,
    remainingPct: row.remaining_pct,
    peakPrice: row.peak_price,
    stopPrice: row.stop_price,
    trailingPct: row.trailing_pct,
    tpHits: row.tp_hits,
    openedAt: new Date(row.opened_at).getTime(),
  };
}

export function openPositions(): PositionRow[] {
  return all<PositionRow>(`SELECT * FROM paper_positions WHERE status = 'OPEN'`);
}

function recordFill(
  positionId: number,
  side: 'BUY' | 'SELL',
  price: number,
  pctOfPosition: number,
  solAmount: number,
  slippagePct: number,
  reason: string,
): void {
  run(
    `INSERT INTO paper_fills (position_id, ts, side, price, pct_of_position, sol_amount, fee_sol, slippage_pct, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    positionId,
    nowIso(),
    side,
    price,
    pctOfPosition,
    solAmount,
    EXECUTION.feePerSwapSol,
    slippagePct,
    reason,
  );
}

/**
 * Opent een papieren positie. De entryprijs komt uit een echte Jupiter-quote,
 * inclusief price impact, plus een aangenomen slippage. Zonder die kosten
 * ziet elke backtest er beter uit dan de werkelijkheid.
 */
export function openPosition(
  score: TokenScore,
  market: MarketData,
  roundTrip: RoundTrip,
  solPriceUsd: number,
): number | null {
  const state = portfolio();

  if (state.openPositions >= CONFIG.paper.maxOpenPositions) {
    log.debug(`skip ${score.symbol}: maximum van ${CONFIG.paper.maxOpenPositions} posities bereikt`);
    return null;
  }
  const existing = get<{ id: number }>(
    `SELECT id FROM paper_positions WHERE mint = ? AND status = 'OPEN'`,
    score.mint,
  );
  if (existing) {
    log.debug(`skip ${score.symbol}: al een open positie`);
    return null;
  }

  const size = positionSizeSol(state.cashSol + state.deployedSol);
  if (size > state.cashSol - EXECUTION.feePerSwapSol) {
    log.warn(`skip ${score.symbol}: onvoldoende cash (${state.cashSol.toFixed(3)} SOL)`);
    return null;
  }

  // Alle prijzen in dit systeem zijn SOL per token in UI-eenheden. Jupiter
  // quoteert in base units (lamports en raw token amounts), dus die twee
  // rechtstreeks delen levert een prijs die er per token een factor 10^decimals
  // naast zit. De marktprijs is al de juiste eenheid; de quote gebruiken we
  // alleen voor de gemeten kosten.
  const markPrice = (market.priceUsd ?? 0) / solPriceUsd;
  if (markPrice <= 0) {
    log.warn(`skip ${score.symbol}: geen bruikbare marktprijs`);
    return null;
  }
  const costPct = roundTrip.buyImpactPct + EXECUTION.assumedSlippagePct;
  const entryPrice = markPrice * (1 + costPct / 100);
  const stop = initialStopPrice(entryPrice);

  const { lastInsertRowid } = run(
    `INSERT INTO paper_positions
       (mint, symbol, mode, status, opened_at, entry_price, entry_score, entry_rug_risk,
        size_sol, remaining_pct, peak_price, stop_price, trailing_pct, tp_hits, realized_sol, fees_sol)
     VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, 100, ?, ?, NULL, 0, 0, ?)`,
    score.mint,
    score.symbol,
    score.mode,
    nowIso(),
    entryPrice,
    score.tradeScore,
    score.risk.score,
    size,
    entryPrice,
    stop,
    EXECUTION.feePerSwapSol,
  );

  recordFill(
    lastInsertRowid,
    'BUY',
    entryPrice,
    100,
    size,
    roundTrip.buyImpactPct + EXECUTION.assumedSlippagePct,
    score.reasons[0] ?? 'AI trade signal',
  );

  const usd = entryPrice * solPriceUsd;
  log.info(
    `OPEN ${score.symbol} ${both(size)} @ ${usd.toExponential(3)} USD ` +
      `| score ${score.tradeScore.toFixed(1)} risk ${score.risk.score.toFixed(0)}`,
  );
  return lastInsertRowid;
}

function closePosition(row: PositionRow, reason: string): void {
  const fresh = get<{ realized: number; fees: number }>(
    `SELECT COALESCE(SUM(CASE WHEN side = 'SELL' THEN sol_amount ELSE 0 END), 0) AS realized,
            COALESCE(SUM(fee_sol), 0) AS fees
     FROM paper_fills WHERE position_id = ?`,
    row.id,
  ) ?? { realized: 0, fees: 0 };

  const pnlSol = fresh.realized - row.size_sol - fresh.fees;
  const pnlPct = (pnlSol / row.size_sol) * 100;

  run(
    `UPDATE paper_positions
     SET status = 'CLOSED', closed_at = ?, remaining_pct = 0, close_reason = ?,
         realized_sol = ?, fees_sol = ?, pnl_sol = ?, pnl_pct = ?
     WHERE id = ?`,
    nowIso(),
    reason,
    fresh.realized,
    fresh.fees,
    pnlSol,
    pnlPct,
    row.id,
  );

  const verb = pnlSol >= 0 ? 'WIN ' : 'LOSS';
  log.info(`CLOSE ${verb} ${row.symbol} ${both(pnlSol)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%) - ${reason}`);
}

export type TickResult = { checked: number; sells: number; closed: number };

/**
 * Loopt alle open posities langs: markeert ze op de actuele marktprijs en
 * voert take profits, stops en trailing exits uit. Verkopen worden opnieuw
 * gequote bij Jupiter, want de prijs waarop je eruit komt is de enige die telt.
 */
export async function tickPositions(solPriceUsd: number): Promise<TickResult> {
  const rows = openPositions();
  if (rows.length === 0) return { checked: 0, sells: 0, closed: 0 };

  const markets = await dexscreener.getMarkets(rows.map((r) => r.mint));
  let sells = 0;
  let closed = 0;

  for (const row of rows) {
    const market = markets.get(row.mint);
    if (!market || !market.priceUsd) {
      log.warn(`${row.symbol}: geen prijsdata, positie overgeslagen`);
      continue;
    }

    const currentPrice = market.priceUsd / solPriceUsd;
    const state = toState(row);

    // Security opnieuw beoordelen is duur; de goedkope proxy voor acuut gevaar
    // is een pool die onder je positie wegvalt.
    const liquidityCollapsed = (market.liquidityUsd ?? 0) < 5_000;
    const rugRisk = liquidityCollapsed ? 100 : null;
    if (liquidityCollapsed) {
      logRiskEvent('LIQUIDITY_COLLAPSE', `${row.symbol}: liquiditeit $${Math.round(market.liquidityUsd ?? 0)}`, row.mint);
    }

    const update = evaluatePosition(state, currentPrice, {
      volatilityH1Pct: market.change.h1,
      rugRisk,
      nowMs: Date.now(),
    });

    let remaining = row.remaining_pct;

    for (const sell of update.sells) {
      const pct = Math.min(sell.pctOfPosition, remaining);
      if (pct <= 0) continue;

      // Werkelijke exit-prijs voor dit deel van de positie.
      const solValueAtMark = row.size_sol * (pct / 100) * (currentPrice / row.entry_price);
      const exit = await jupiter.roundTrip(row.mint, Math.max(solValueAtMark, 0.01));
      const impactPct = exit.routable ? exit.sellImpactPct : 100;
      const haircut = 1 - (impactPct + EXECUTION.assumedSlippagePct) / 100;
      const proceeds = Math.max(0, solValueAtMark * haircut);

      recordFill(row.id, 'SELL', currentPrice, pct, proceeds, impactPct + EXECUTION.assumedSlippagePct, sell.reason);
      remaining -= pct;
      sells++;
      log.info(`SELL ${row.symbol} ${pct.toFixed(0)}% -> ${both(proceeds)} | ${sell.reason}`);
    }

    run(
      `UPDATE paper_positions
       SET peak_price = ?, stop_price = ?, trailing_pct = ?, tp_hits = ?, remaining_pct = ?,
           fees_sol = fees_sol + ?, last_price = ?, last_mark_at = ?
       WHERE id = ?`,
      update.peakPrice,
      update.stopPrice,
      update.trailingPct,
      update.tpHits,
      Math.max(0, remaining),
      update.sells.length * EXECUTION.feePerSwapSol,
      currentPrice,
      nowIso(),
      row.id,
    );

    if (remaining <= 0.001) {
      closePosition({ ...row, remaining_pct: 0 }, update.sells.at(-1)?.reason ?? 'Positie afgewikkeld');
      closed++;
    }
  }

  return { checked: rows.length, sells, closed };
}

/** Redenen om helemaal geen nieuwe posities te openen. */
export function killSwitchReasons(): string[] {
  const reasons: string[] = [];
  const state = portfolio();

  if (state.startSol <= 0) {
    reasons.push('Geen demo-account geopend');
    return reasons;
  }
  if (state.cashSol < state.startSol * 0.1) {
    reasons.push(`Cash gedaald tot ${state.cashSol.toFixed(3)} SOL`);
  }
  const streak = consecutiveLosses();
  if (streak >= 3) {
    reasons.push(`${streak} verliezende trades op rij`);
  }
  const equity = state.cashSol + state.deployedSol;
  if (equity < state.startSol * 0.7) {
    reasons.push(`Portefeuille ${((equity / state.startSol - 1) * 100).toFixed(1)}% onder start`);
  }
  return reasons;
}

export { POSITION };

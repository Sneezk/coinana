import { all, get } from '../db/index.ts';
import { portfolio, consecutiveLosses } from '../paper/portfolio.ts';
import { currentAccount, sizingSummary } from '../paper/account.ts';
import { pendingCount } from '../db/calibration.ts';
import { solEurRate } from '../lib/money.ts';
import { CONFIG } from '../config.ts';
import * as repo from '../db/repo.ts';

/**
 * Eén momentopname van alles wat de webapp laat zien. Bewust in één call:
 * de pagina ververst elke paar seconden en met losse endpoints zou je
 * onderdelen uit verschillende momenten naast elkaar zetten.
 *
 * Er wordt hier niets bij een externe API opgehaald. Alles komt uit de
 * database die de scanner vult, zodat de webapp geen rate limits opsnoept
 * en ook werkt als de scanner even stilligt.
 */

type OpenRow = {
  id: number;
  symbol: string;
  mint: string;
  mode: string;
  size_sol: number;
  remaining_pct: number;
  entry_price: number;
  last_price: number | null;
  last_mark_at: string | null;
  peak_price: number;
  stop_price: number;
  trailing_pct: number | null;
  tp_hits: number;
  entry_score: number | null;
  entry_rug_risk: number | null;
  opened_at: string;
  realized: number;
};

function openPositionsView() {
  const rows = all<OpenRow>(
    `SELECT p.*, COALESCE((
       SELECT SUM(sol_amount) FROM paper_fills f
       WHERE f.position_id = p.id AND f.side = 'SELL'
     ), 0) AS realized
     FROM paper_positions p WHERE p.status = 'OPEN'
     ORDER BY p.opened_at DESC`,
  );

  return rows.map((row) => {
    const price = row.last_price ?? row.entry_price;
    const changePct = (price / row.entry_price - 1) * 100;
    const peakPct = (row.peak_price / row.entry_price - 1) * 100;
    const stopPct = (row.stop_price / row.entry_price - 1) * 100;

    // Waarde van wat er nog openstaat, plus wat er al verkocht is.
    const openValueSol = row.size_sol * (row.remaining_pct / 100) * (price / row.entry_price);
    const unrealizedSol = openValueSol + row.realized - row.size_sol;

    return {
      id: row.id,
      symbol: row.symbol,
      mint: row.mint,
      mode: row.mode,
      sizeSol: row.size_sol,
      remainingPct: row.remaining_pct,
      changePct,
      peakPct,
      stopPct,
      trailingPct: row.trailing_pct,
      tpHits: row.tp_hits,
      entryScore: row.entry_score,
      entryRugRisk: row.entry_rug_risk,
      openedAt: row.opened_at,
      lastMarkAt: row.last_mark_at,
      openValueSol,
      realizedSol: row.realized,
      unrealizedSol,
      unrealizedPct: (unrealizedSol / row.size_sol) * 100,
      stale: row.last_mark_at === null,
    };
  });
}

function closedPositionsView(limit: number) {
  return all<{
    id: number;
    symbol: string;
    mint: string;
    size_sol: number;
    pnl_sol: number;
    pnl_pct: number;
    close_reason: string;
    opened_at: string;
    closed_at: string;
    entry_score: number | null;
    entry_rug_risk: number | null;
    tp_hits: number;
  }>(
    `SELECT id, symbol, mint, size_sol, pnl_sol, pnl_pct, close_reason, opened_at, closed_at,
            entry_score, entry_rug_risk, tp_hits
     FROM paper_positions WHERE status = 'CLOSED'
     ORDER BY closed_at DESC LIMIT ?`,
    limit,
  );
}

export function buildState() {
  const p = portfolio();
  const account = currentAccount();
  const equitySol = p.cashSol + p.deployedSol;
  const open = openPositionsView();
  const rate = solEurRate();

  const lastRun = get<{
    started_at: string;
    finished_at: string | null;
    mode: string;
    discovered: number;
    enriched: number;
    blocked: number;
    tradeable: number;
    opened: number;
    closed: number;
    error: string | null;
  }>(`SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1`);

  const dataset = pendingCount();
  const outcomeSpread = all<{ outcome: string; n: number }>(
    `SELECT outcome, COUNT(*) AS n FROM token_outcomes
     WHERE status = 'DONE' AND outcome IS NOT NULL GROUP BY outcome`,
  );

  // Ongerealiseerd resultaat hoort bij de equity: anders lijkt een open
  // positie die 40% in de plus staat niet te bestaan.
  const unrealizedSol = open.reduce((acc, row) => acc + row.unrealizedSol, 0);

  return {
    now: new Date().toISOString(),
    solEurRate: rate,
    account: account
      ? {
          startSol: account.startSol,
          startEur: account.startEur,
          solEurAtStart: account.solEurAtStart,
          openedAt: account.openedAt,
        }
      : null,
    portfolio: {
      cashSol: p.cashSol,
      deployedSol: p.deployedSol,
      equitySol,
      unrealizedSol,
      realizedSol: p.realizedSol,
      feesSol: p.feesSol,
      openPositions: p.openPositions,
      closedPositions: p.closedPositions,
      wins: p.wins,
      losses: p.losses,
      lossStreak: consecutiveLosses(),
      returnPct: p.startSol > 0 ? (equitySol / p.startSol - 1) * 100 : 0,
    },
    sizing: {
      ...sizingSummary(equitySol),
      mode: CONFIG.mode,
      maxOpenPositions: CONFIG.paper.maxOpenPositions,
    },
    open,
    closed: closedPositionsView(25),
    opportunities: repo.topOpportunities(12, 24),
    scanner: lastRun
      ? {
          ...lastRun,
          running: lastRun.finished_at === null,
          ageSeconds: Math.round((Date.now() - new Date(lastRun.started_at).getTime()) / 1000),
        }
      : null,
    dataset: {
      outcomesPending: dataset.pending,
      outcomesDone: dataset.done,
      spread: Object.fromEntries(outcomeSpread.map((r) => [r.outcome, r.n])),
      snapshots: get<{ n: number }>(`SELECT COUNT(*) AS n FROM token_snapshots`)?.n ?? 0,
      tokens: get<{ n: number }>(`SELECT COUNT(*) AS n FROM tokens`)?.n ?? 0,
      scores: get<{ n: number }>(`SELECT COUNT(*) AS n FROM token_scores`)?.n ?? 0,
    },
  };
}

export function positionDetail(id: number) {
  const position = get<Record<string, unknown>>(`SELECT * FROM paper_positions WHERE id = ?`, id);
  if (!position) return null;
  const fills = all(
    `SELECT ts, side, price, pct_of_position, sol_amount, fee_sol, slippage_pct, reason
     FROM paper_fills WHERE position_id = ? ORDER BY ts`,
    id,
  );
  return { position, fills };
}

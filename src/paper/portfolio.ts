import { all, get } from '../db/index.ts';
import { getNumber, KEYS } from '../db/settings.ts';

export type Portfolio = {
  startSol: number;
  startEur: number;
  cashSol: number;
  deployedSol: number;
  realizedSol: number;
  feesSol: number;
  openPositions: number;
  closedPositions: number;
  wins: number;
  losses: number;
};

/**
 * De volledige stand wordt uit de fills afgeleid in plaats van bijgehouden in
 * een saldoveld. Zo kan de administratie niet uit de pas lopen met wat er
 * daadwerkelijk verhandeld is.
 */
export function portfolio(): Portfolio {
  const flows = get<{ bought: number; sold: number; fees: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN side = 'BUY'  THEN sol_amount ELSE 0 END), 0) AS bought,
       COALESCE(SUM(CASE WHEN side = 'SELL' THEN sol_amount ELSE 0 END), 0) AS sold,
       COALESCE(SUM(fee_sol), 0) AS fees
     FROM paper_fills`,
  ) ?? { bought: 0, sold: 0, fees: 0 };

  const open = get<{ n: number; deployed: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(size_sol * remaining_pct / 100.0), 0) AS deployed
     FROM paper_positions WHERE status = 'OPEN'`,
  ) ?? { n: 0, deployed: 0 };

  const closed = get<{ n: number; wins: number; losses: number; pnl: number }>(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(CASE WHEN pnl_sol > 0 THEN 1 ELSE 0 END), 0) AS wins,
            COALESCE(SUM(CASE WHEN pnl_sol <= 0 THEN 1 ELSE 0 END), 0) AS losses,
            COALESCE(SUM(pnl_sol), 0) AS pnl
     FROM paper_positions WHERE status = 'CLOSED'`,
  ) ?? { n: 0, wins: 0, losses: 0, pnl: 0 };

  // De baseline ligt vast bij het openen van het account, niet in .env: anders
  // zou het rendement veranderen zodra je een instelling aanpast.
  const startSol = getNumber(KEYS.startSol) ?? 0;
  const cashSol = startSol - flows.bought + flows.sold - flows.fees;

  return {
    startSol,
    startEur: getNumber(KEYS.startEur) ?? 0,
    cashSol,
    deployedSol: open.deployed,
    realizedSol: closed.pnl,
    feesSol: flows.fees,
    openPositions: open.n,
    closedPositions: closed.n,
    wins: closed.wins,
    losses: closed.losses,
  };
}

/** Kill switch: na een reeks verliezers stopt de engine met nieuwe posities. */
export function consecutiveLosses(): number {
  const rows = all<{ pnl_sol: number }>(
    `SELECT pnl_sol FROM paper_positions WHERE status = 'CLOSED' ORDER BY closed_at DESC LIMIT 10`,
  );
  let streak = 0;
  for (const row of rows) {
    if (row.pnl_sol <= 0) streak++;
    else break;
  }
  return streak;
}

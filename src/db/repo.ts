import { run, get, all, nowIso } from './index.ts';
import type { MarketData, SecurityData } from '../providers/types.ts';
import type { TokenScore } from '../engine/score.ts';

export function upsertToken(market: MarketData, source: string): void {
  const ts = nowIso();
  run(
    `INSERT INTO tokens (mint, symbol, name, pair_address, dex_id, pair_created_at, first_seen_at, last_seen_at, discovery_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mint) DO UPDATE SET
       symbol = excluded.symbol,
       name = excluded.name,
       pair_address = excluded.pair_address,
       dex_id = excluded.dex_id,
       last_seen_at = excluded.last_seen_at`,
    market.mint,
    market.symbol,
    market.name,
    market.pairAddress,
    market.dexId,
    market.pairCreatedAt,
    ts,
    ts,
    source,
  );
}

/** Elke snapshot is een rij trainingsdata voor het model dat later komt. */
export function insertSnapshot(market: MarketData): void {
  run(
    `INSERT INTO token_snapshots
       (mint, ts, price_usd, price_native, liquidity_usd, market_cap, fdv,
        volume_m5, volume_h1, volume_h6, volume_h24,
        change_m5, change_h1, change_h6, change_h24,
        buys_m5, sells_m5, buys_h1, sells_h1, buys_h24, sells_h24, pool_age_min)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    market.mint,
    nowIso(),
    market.priceUsd,
    market.priceNative,
    market.liquidityUsd,
    market.marketCap,
    market.fdv,
    market.volume.m5,
    market.volume.h1,
    market.volume.h6,
    market.volume.h24,
    market.change.m5,
    market.change.h1,
    market.change.h6,
    market.change.h24,
    market.txns.m5.buys,
    market.txns.m5.sells,
    market.txns.h1.buys,
    market.txns.h1.sells,
    market.txns.h24.buys,
    market.txns.h24.sells,
    market.poolAgeMinutes,
  );
}

const bit = (value: boolean | null): number | null => (value === null ? null : value ? 1 : 0);

export function insertSecurity(security: SecurityData): void {
  run(
    `INSERT INTO token_security
       (mint, ts, mint_authority, freeze_authority, mutable_metadata, is_token2022, transfer_fee_pct,
        creator, creator_pct, top1_pct, top5_pct, top10_pct, insider_pct, holder_count,
        lp_locked_pct, rugcheck_score, sources, raw_risks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    security.mint,
    nowIso(),
    bit(security.mintAuthorityActive),
    bit(security.freezeAuthorityActive),
    bit(security.mutableMetadata),
    bit(security.isToken2022),
    security.transferFeePct,
    security.creator,
    security.creatorPct,
    security.top1Pct,
    security.top5Pct,
    security.top10Pct,
    security.insiderPct,
    security.holderCount,
    security.lpLockedPct,
    security.rugcheckScore,
    JSON.stringify(security.sources),
    JSON.stringify(security.risks),
  );
}

/** Geeft het id terug zodat de uitkomst later aan deze beoordeling te koppelen is. */
export function insertScore(score: TokenScore): number {
  return run(
    `INSERT INTO token_scores (mint, ts, mode, opportunity, rug_risk, trade_score, verdict, blocks, breakdown, exit_impact_pct)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    score.mint,
    nowIso(),
    score.mode,
    score.opportunity.score,
    score.risk.score,
    score.tradeScore,
    score.verdict,
    JSON.stringify(score.risk.blocks),
    JSON.stringify({ opportunity: score.opportunity.breakdown, risk: score.risk.breakdown }),
    score.exitImpactPct,
  ).lastInsertRowid;
}

export function startScanRun(mode: string): number {
  return run(`INSERT INTO scan_runs (started_at, mode) VALUES (?, ?)`, nowIso(), mode).lastInsertRowid;
}

export function finishScanRun(
  id: number,
  stats: { discovered: number; enriched: number; blocked: number; tradeable: number; opened: number; closed: number },
  error?: string,
): void {
  run(
    `UPDATE scan_runs SET finished_at = ?, discovered = ?, enriched = ?, blocked = ?, tradeable = ?, opened = ?, closed = ?, error = ?
     WHERE id = ?`,
    nowIso(),
    stats.discovered,
    stats.enriched,
    stats.blocked,
    stats.tradeable,
    stats.opened,
    stats.closed,
    error ?? null,
    id,
  );
}

export type ScoreRow = {
  mint: string;
  symbol: string;
  ts: string;
  trade_score: number;
  opportunity: number;
  rug_risk: number;
  verdict: string;
  blocks: string;
};

/** Beste kansen van de laatste periode, één rij per token. */
export function topOpportunities(limit = 15, hours = 24): ScoreRow[] {
  return all<ScoreRow>(
    `SELECT s.mint, t.symbol, s.ts, s.trade_score, s.opportunity, s.rug_risk, s.verdict, s.blocks
     FROM token_scores s
     JOIN tokens t ON t.mint = s.mint
     JOIN (SELECT mint, MAX(ts) AS ts FROM token_scores GROUP BY mint) latest
       ON latest.mint = s.mint AND latest.ts = s.ts
     WHERE datetime(s.ts) >= datetime('now', ?)
     ORDER BY s.trade_score DESC
     LIMIT ?`,
    `-${hours} hours`,
    limit,
  );
}

/** Waarom tokens afvallen. De belangrijkste tabel om je thresholds te ijken. */
export function blockStats(hours = 24): { reason: string; n: number }[] {
  const rows = all<{ blocks: string }>(
    `SELECT blocks FROM token_scores WHERE verdict = 'BLOCKED' AND datetime(ts) >= datetime('now', ?)`,
    `-${hours} hours`,
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const block of JSON.parse(row.blocks || '[]') as string[]) {
      // Normaliseer de variabele cijfers eruit zodat gelijksoortige redenen samenvallen.
      const key = block.replace(/[\d.,]+/g, 'N');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([reason, n]) => ({ reason, n }))
    .sort((a, b) => b.n - a.n);
}

export function scoreStats(hours = 24): { verdict: string; n: number }[] {
  return all<{ verdict: string; n: number }>(
    `SELECT verdict, COUNT(*) AS n FROM token_scores WHERE datetime(ts) >= datetime('now', ?) GROUP BY verdict ORDER BY n DESC`,
    `-${hours} hours`,
  );
}

export function lastSecurity(mint: string): SecurityData | null {
  const row = get<Record<string, unknown>>(
    `SELECT * FROM token_security WHERE mint = ? ORDER BY ts DESC LIMIT 1`,
    mint,
  );
  if (!row) return null;
  const toBool = (v: unknown): boolean | null => (v === null || v === undefined ? null : v === 1);
  return {
    mint,
    mintAuthorityActive: toBool(row.mint_authority),
    freezeAuthorityActive: toBool(row.freeze_authority),
    mutableMetadata: toBool(row.mutable_metadata),
    isToken2022: toBool(row.is_token2022),
    transferFeePct: (row.transfer_fee_pct as number) ?? null,
    creator: (row.creator as string) ?? null,
    creatorPct: (row.creator_pct as number) ?? null,
    top1Pct: (row.top1_pct as number) ?? null,
    top5Pct: (row.top5_pct as number) ?? null,
    top10Pct: (row.top10_pct as number) ?? null,
    insiderPct: (row.insider_pct as number) ?? null,
    holderCount: (row.holder_count as number) ?? null,
    lpLockedPct: (row.lp_locked_pct as number) ?? null,
    rugcheckScore: (row.rugcheck_score as number) ?? null,
    sources: JSON.parse((row.sources as string) || '[]'),
    risks: JSON.parse((row.raw_risks as string) || '[]'),
  };
}

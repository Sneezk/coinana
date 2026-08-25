import { all } from './index.ts';
import type { Outcome } from '../outcomes.ts';

/**
 * Alle analyses hier beantwoorden dezelfde vraag vanuit een andere hoek:
 * had de engine gelijk? Zonder deze cijfers zijn de thresholds in config.ts
 * een mening, en blijven ze dat.
 */

type RawRow = {
  outcome: Outcome;
  max_gain_pct: number;
  change_pct: number;
  verdict: string;
  trade_score: number;
  rug_risk: number;
  blocks: string;
  symbol: string;
  mint: string;
};

export type Bucket = {
  key: string;
  n: number;
  rug: number;
  dump: number;
  flat: number;
  pump: number;
  moon: number;
  /** Aandeel dat op enig moment +25% of meer stond. */
  hitRate: number;
  medianPeak: number;
  p90Peak: number;
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[index];
}

function summarize(key: string, rows: RawRow[]): Bucket {
  const count = (outcome: Outcome): number => rows.filter((r) => r.outcome === outcome).length;
  const peaks = rows.map((r) => r.max_gain_pct ?? 0).sort((a, b) => a - b);
  const hits = rows.filter((r) => (r.max_gain_pct ?? 0) >= 25).length;
  return {
    key,
    n: rows.length,
    rug: count('RUG'),
    dump: count('DUMP'),
    flat: count('FLAT'),
    pump: count('PUMP'),
    moon: count('MOON'),
    hitRate: rows.length ? (hits / rows.length) * 100 : 0,
    medianPeak: percentile(peaks, 0.5),
    p90Peak: percentile(peaks, 0.9),
  };
}

function fetchRows(horizonMin: number, hours: number): RawRow[] {
  return all<RawRow>(
    `SELECT o.outcome, o.max_gain_pct, o.change_pct,
            s.verdict, s.trade_score, s.rug_risk, s.blocks,
            t.symbol, o.mint
     FROM token_outcomes o
     JOIN token_scores s ON s.id = o.score_id
     JOIN tokens t ON t.mint = o.mint
     WHERE o.status = 'DONE' AND o.outcome IS NOT NULL
       AND o.horizon_min = ?
       AND datetime(o.scored_at) >= datetime('now', ?)`,
    horizonMin,
    `-${hours} hours`,
  );
}

export function byVerdict(horizonMin: number, hours = 168): Bucket[] {
  const rows = fetchRows(horizonMin, hours);
  const order = ['TRADE', 'NO_TRADE', 'BLOCKED'];
  return order
    .map((verdict) => summarize(verdict, rows.filter((r) => r.verdict === verdict)))
    .filter((bucket) => bucket.n > 0);
}

/**
 * Per blokkade-reden: hoe vaak was het terecht. Een reden waarbij veel tokens
 * alsnog pompten is een gate die je kansen kost in plaats van risico weghaalt.
 */
export function byBlockReason(horizonMin: number, hours = 168): Bucket[] {
  const rows = fetchRows(horizonMin, hours).filter((r) => r.verdict === 'BLOCKED');
  const groups = new Map<string, RawRow[]>();

  for (const row of rows) {
    const blocks = JSON.parse(row.blocks || '[]') as string[];
    for (const block of blocks) {
      // Cijfers eruit zodat gelijksoortige redenen op één hoop komen.
      const key = block.replace(/[\d.,]+/g, 'N');
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
  }

  return [...groups]
    .map(([key, list]) => summarize(key, list))
    .sort((a, b) => b.n - a.n);
}

export function byScoreBucket(horizonMin: number, hours = 168): Bucket[] {
  const rows = fetchRows(horizonMin, hours);
  const edges = [0, 20, 40, 50, 60, 70, 80, 101];
  const buckets: Bucket[] = [];

  for (let i = 0; i < edges.length - 1; i++) {
    const low = edges[i];
    const high = edges[i + 1];
    const subset = rows.filter((r) => r.trade_score >= low && r.trade_score < high);
    if (subset.length > 0) {
      buckets.push(summarize(`${low}-${high === 101 ? 100 : high}`, subset));
    }
  }
  return buckets;
}

export function byRiskBand(horizonMin: number, hours = 168): Bucket[] {
  const rows = fetchRows(horizonMin, hours);
  const bands: [string, number, number][] = [
    ['0-15 SAFE', 0, 15],
    ['16-30 LOW', 15, 30],
    ['31-45 MEDIUM', 30, 45],
    ['46-60 HIGH', 45, 60],
    ['61+ EXTREME', 60, 101],
  ];
  return bands
    .map(([label, low, high]) => summarize(label, rows.filter((r) => r.rug_risk > low && r.rug_risk <= high)))
    .filter((bucket) => bucket.n > 0);
}

/**
 * De vraag die er voor het product het meest toe doet: hoe goed voorspelt de
 * engine rugs. Een gemiste rug in een TRADE-verdict is veel duurder dan een
 * onterechte blokkade, dus die twee horen apart zichtbaar te zijn.
 */
export function rugDetection(horizonMin: number, hours = 168): {
  total: number;
  rugs: number;
  blockedRugs: number;
  passedRugs: number;
  recall: number;
  precision: number;
  falseBlockRate: number;
} {
  const rows = fetchRows(horizonMin, hours);
  const rugs = rows.filter((r) => r.outcome === 'RUG');
  const blocked = rows.filter((r) => r.verdict === 'BLOCKED');
  const blockedRugs = blocked.filter((r) => r.outcome === 'RUG').length;
  const passedRugs = rugs.length - blockedRugs;
  const blockedNonRugs = blocked.length - blockedRugs;

  return {
    total: rows.length,
    rugs: rugs.length,
    blockedRugs,
    passedRugs,
    // Welk deel van alle rugs is tegengehouden.
    recall: rugs.length ? (blockedRugs / rugs.length) * 100 : 0,
    // Welk deel van de blokkades was terecht.
    precision: blocked.length ? (blockedRugs / blocked.length) * 100 : 0,
    // Welk deel van de blokkades trof een token dat geen rug bleek.
    falseBlockRate: blocked.length ? (blockedNonRugs / blocked.length) * 100 : 0,
  };
}

/** Tokens die door de gates kwamen en alsnog rugden. De duurste fouten. */
export function missedRugs(horizonMin: number, hours = 168, limit = 10): {
  symbol: string;
  mint: string;
  trade_score: number;
  rug_risk: number;
  change_pct: number;
}[] {
  return fetchRows(horizonMin, hours)
    .filter((r) => r.outcome === 'RUG' && r.verdict !== 'BLOCKED')
    .sort((a, b) => b.trade_score - a.trade_score)
    .slice(0, limit)
    .map((r) => ({
      symbol: r.symbol,
      mint: r.mint,
      trade_score: r.trade_score,
      rug_risk: r.rug_risk,
      change_pct: r.change_pct,
    }));
}

export function pendingCount(): { pending: number; done: number } {
  const rows = all<{ status: string; n: number }>(
    `SELECT status, COUNT(*) AS n FROM token_outcomes GROUP BY status`,
  );
  return {
    pending: rows.find((r) => r.status === 'PENDING')?.n ?? 0,
    done: rows.find((r) => r.status === 'DONE')?.n ?? 0,
  };
}

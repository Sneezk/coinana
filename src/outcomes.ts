import { run, all, nowIso } from './db/index.ts';
import { logger } from './lib/logger.ts';
import * as dexscreener from './providers/dexscreener.ts';
import type { MarketData } from './providers/types.ts';

const log = logger('outcomes');

/** Horizonnen in minuten. Kort genoeg om snel te leren, lang genoeg om rugs te zien. */
export const HORIZONS = [60, 360, 1440] as const;

export type Outcome = 'RUG' | 'DUMP' | 'FLAT' | 'PUMP' | 'MOON';

/**
 * De uitkomst beschrijft twee verschillende dingen tegelijk, en dat is bewust.
 *
 * RUG en DUMP gaan over het lot van het token: waar stond het aan het eind van
 * de horizon, en is de liquiditeit eronderuit gelopen.
 *
 * PUMP en MOON gaan over de kans die er was: hoe hoog stond het token op zijn
 * piek. Een take profit op +20% wint ook als het daarna terugzakt naar nul,
 * dus de eindprijs alleen zou de helft van de winnaars als mislukking tellen.
 *
 * Een token dat +150% deed en daarna rugde is een RUG. Het lot gaat voor.
 */
export function classify(input: {
  changePct: number;
  maxGainPct: number;
  liquidityChangePct: number;
  gone: boolean;
}): Outcome {
  if (input.gone) return 'RUG';
  if (input.liquidityChangePct <= -80) return 'RUG';
  if (input.changePct <= -85) return 'RUG';
  if (input.changePct <= -30) return 'DUMP';
  if (input.maxGainPct >= 100) return 'MOON';
  if (input.maxGainPct >= 25) return 'PUMP';
  return 'FLAT';
}

/**
 * Plant de follow-ups voor één beoordeling. Gebeurt voor élk beoordeeld token,
 * ook geblokkeerde: zonder die rijen weet je nooit of je gates terecht streng zijn.
 */
export function schedule(scoreId: number, market: MarketData): void {
  const scoredAt = nowIso();
  const price = market.priceUsd;
  const liquidity = market.liquidityUsd;

  for (const horizon of HORIZONS) {
    const due = new Date(Date.now() + horizon * 60_000).toISOString();
    run(
      `INSERT OR IGNORE INTO token_outcomes
         (mint, score_id, scored_at, horizon_min, due_at, status,
          price_at_score, liquidity_at_score, price_last, liquidity_last, price_max)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`,
      market.mint,
      scoreId,
      scoredAt,
      horizon,
      due,
      price,
      liquidity,
      price,
      liquidity,
      price,
    );
  }
}

type PendingRow = {
  id: number;
  mint: string;
  horizon_min: number;
  due_at: string;
  checks: number;
  misses: number;
  price_at_score: number | null;
  liquidity_at_score: number | null;
  price_max: number | null;
  min_gain_pct: number | null;
};

export type TrackResult = { pending: number; updated: number; finalized: number; missing: number };

/**
 * Werkt alle openstaande uitkomsten bij en sluit af wat over tijd is.
 *
 * Er wordt elke ronde gemeten, niet alleen op het moment van afsluiten. Dat is
 * nodig om de piek te kennen: een token dat tussendoor +80% deed en op de
 * horizon weer vlak staat, was wel degelijk een kans.
 */
export async function track(): Promise<TrackResult> {
  const pending = all<PendingRow>(
    `SELECT id, mint, horizon_min, due_at, checks, misses,
            price_at_score, liquidity_at_score, price_max, min_gain_pct
     FROM token_outcomes WHERE status = 'PENDING'`,
  );
  if (pending.length === 0) return { pending: 0, updated: 0, finalized: 0, missing: 0 };

  const mints = [...new Set(pending.map((row) => row.mint))];
  const markets = await dexscreener.getMarkets(mints);

  const now = Date.now();
  let updated = 0;
  let finalized = 0;
  let missing = 0;

  for (const row of pending) {
    const market = markets.get(row.mint);
    const due = new Date(row.due_at).getTime() <= now;

    // Geen marktdata betekent meestal dat de pool is verdwenen. Eén keer kan
    // een hapering van de API zijn; drie keer achter elkaar is een rug.
    if (!market || !market.priceUsd) {
      const misses = row.misses + 1;
      missing++;
      if (misses >= 3 || due) {
        finalize(row, null, true);
        finalized++;
      } else {
        run(`UPDATE token_outcomes SET misses = ?, checked_at = ? WHERE id = ?`, misses, nowIso(), row.id);
      }
      continue;
    }

    const base = row.price_at_score ?? 0;
    const gainPct = base > 0 ? (market.priceUsd / base - 1) * 100 : 0;
    const priceMax = Math.max(row.price_max ?? market.priceUsd, market.priceUsd);
    const minGain = row.min_gain_pct === null ? gainPct : Math.min(row.min_gain_pct, gainPct);

    if (due) {
      finalize({ ...row, price_max: priceMax, min_gain_pct: minGain }, market, false);
      finalized++;
    } else {
      run(
        `UPDATE token_outcomes
         SET checks = checks + 1, checked_at = ?, price_last = ?, liquidity_last = ?,
             price_max = ?, min_gain_pct = ?
         WHERE id = ?`,
        nowIso(),
        market.priceUsd,
        market.liquidityUsd,
        priceMax,
        minGain,
        row.id,
      );
      updated++;
    }
  }

  if (finalized > 0 || updated > 0) {
    log.debug(`${updated} bijgewerkt, ${finalized} afgesloten, ${missing} zonder marktdata`);
  }
  return { pending: pending.length, updated, finalized, missing };
}

function finalize(row: PendingRow, market: MarketData | null, gone: boolean): void {
  const base = row.price_at_score ?? 0;
  const baseLiquidity = row.liquidity_at_score ?? 0;

  const priceNow = market?.priceUsd ?? 0;
  const liquidityNow = market?.liquidityUsd ?? 0;

  const changePct = gone || base <= 0 ? -100 : (priceNow / base - 1) * 100;
  const maxGainPct = base > 0 ? ((row.price_max ?? base) / base - 1) * 100 : 0;
  const liquidityChangePct =
    gone || baseLiquidity <= 0 ? -100 : (liquidityNow / baseLiquidity - 1) * 100;

  const outcome = classify({ changePct, maxGainPct, liquidityChangePct, gone });

  run(
    `UPDATE token_outcomes
     SET status = 'DONE', checked_at = ?, checks = checks + 1,
         price_last = ?, liquidity_last = ?, price_max = ?,
         change_pct = ?, max_gain_pct = ?, min_gain_pct = ?, liquidity_change_pct = ?, outcome = ?
     WHERE id = ?`,
    nowIso(),
    market?.priceUsd ?? null,
    market?.liquidityUsd ?? null,
    row.price_max ?? null,
    changePct,
    maxGainPct,
    row.min_gain_pct ?? changePct,
    liquidityChangePct,
    outcome,
    row.id,
  );
}

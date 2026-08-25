import * as rugcheck from './rugcheck.ts';
import * as goplus from './goplus.ts';
import * as birdeye from './birdeye.ts';
import { logger } from '../lib/logger.ts';
import type { SecurityData } from './types.ts';

const log = logger('security');

/** Bij een gevaarvlag wint altijd "wel gevaarlijk". Twijfel telt als risico. */
function worstBool(a: boolean | null | undefined, b: boolean | null | undefined): boolean | null {
  if (a === true || b === true) return true;
  if (a === false || b === false) return false;
  return null;
}

const maxNum = (a: number | null | undefined, b: number | null | undefined): number | null => {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.max(a, b);
};

const minNum = (a: number | null | undefined, b: number | null | undefined): number | null => {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.min(a, b);
};

const firstNum = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a ?? b ?? null;

/**
 * Haalt security data op bij alle beschikbare bronnen en voegt ze samen.
 * Eén bron vertrouwen is het verschil tussen een risk engine en een gok:
 * providers lopen achter, missen nieuwe programma's of geven soms simpelweg
 * tegenstrijdige antwoorden.
 */
export async function getSecurity(mint: string): Promise<SecurityData | null> {
  const [rc, gp, be] = await Promise.all([
    rugcheck.getSecurity(mint),
    goplus.getSecurity(mint),
    birdeye.getSecurity(mint),
  ]);

  if (!rc && !gp && !be) return null;

  const base: SecurityData = rc ?? {
    mint,
    mintAuthorityActive: null,
    freezeAuthorityActive: null,
    mutableMetadata: null,
    isToken2022: null,
    transferFeePct: null,
    creator: null,
    creatorPct: null,
    top1Pct: null,
    top5Pct: null,
    top10Pct: null,
    insiderPct: null,
    holderCount: null,
    lpLockedPct: null,
    rugcheckScore: null,
    sources: [],
    risks: [],
  };

  const merged: SecurityData = { ...base };

  for (const extra of [gp, be]) {
    if (!extra) continue;
    merged.mintAuthorityActive = worstBool(merged.mintAuthorityActive, extra.mintAuthorityActive);
    merged.freezeAuthorityActive = worstBool(merged.freezeAuthorityActive, extra.freezeAuthorityActive);
    merged.mutableMetadata = worstBool(merged.mutableMetadata, extra.mutableMetadata);
    merged.isToken2022 = worstBool(merged.isToken2022, extra.isToken2022);
    merged.top1Pct = maxNum(merged.top1Pct, extra.top1Pct);
    merged.top5Pct = maxNum(merged.top5Pct, extra.top5Pct);
    merged.top10Pct = maxNum(merged.top10Pct, extra.top10Pct);
    merged.creatorPct = maxNum(merged.creatorPct, extra.creatorPct);
    merged.insiderPct = maxNum(merged.insiderPct, extra.insiderPct);
    merged.transferFeePct = maxNum(merged.transferFeePct, extra.transferFeePct);
    merged.holderCount = maxNum(merged.holderCount, extra.holderCount);
    merged.lpLockedPct = minNum(merged.lpLockedPct, extra.lpLockedPct);
    merged.creator = merged.creator ?? extra.creator ?? null;
    merged.rugcheckScore = firstNum(merged.rugcheckScore, extra.rugcheckScore);
    merged.sources = [...new Set([...merged.sources, ...(extra.sources ?? [])])];
    merged.risks = [...merged.risks, ...(extra.risks ?? [])];
  }

  // Tegenstrijdige bronnen zijn zelf een signaal: één van beide heeft
  // verouderde of onvolledige data over een token dat je wil kopen.
  if (rc && gp) {
    const conflicts: string[] = [];
    if (rc.mintAuthorityActive !== null && gp.mintAuthorityActive != null && rc.mintAuthorityActive !== gp.mintAuthorityActive) {
      conflicts.push('mintAuthority');
    }
    if (rc.freezeAuthorityActive !== null && gp.freezeAuthorityActive != null && rc.freezeAuthorityActive !== gp.freezeAuthorityActive) {
      conflicts.push('freezeAuthority');
    }
    if (conflicts.length) {
      log.warn(`${mint}: providers oneens over ${conflicts.join(', ')}`);
      merged.risks.push({
        source: 'consensus',
        name: 'Provider conflict',
        level: 'warn',
        description: `Bronnen zijn het oneens over: ${conflicts.join(', ')}`,
      });
    }
  }

  return merged;
}

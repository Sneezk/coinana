import { getJson } from '../lib/http.ts';
import { logger } from '../lib/logger.ts';
import type { SecurityData } from './types.ts';

const log = logger('rugcheck');
const BASE = 'https://api.rugcheck.xyz/v1';

const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const BURN_ADDRESSES = new Set([
  '1nc1nerator11111111111111111111111111111111',
  '11111111111111111111111111111111',
]);

type RcHolder = { address: string; owner: string; pct: number; amount: number; insider?: boolean };
type RcRisk = { name: string; description?: string; level: string; score?: number };

type RcReport = {
  mint: string;
  tokenProgram?: string;
  creator?: string;
  creatorBalance?: number;
  token?: { mintAuthority: string | null; freezeAuthority: string | null; supply: number; decimals: number };
  tokenMeta?: { mutable?: boolean };
  topHolders?: RcHolder[];
  totalHolders?: number;
  markets?: { lp?: { lpLockedPct?: number; baseUSD?: number } }[];
  risks?: RcRisk[];
  score_normalised?: number;
  rugged?: boolean;
  transferFee?: { pct?: number };
  knownAccounts?: Record<string, { name: string; type: string }>;
};

/**
 * Pool-reserves en gelockte LP staan in de holder-lijst maar zijn geen whale
 * die kan dumpen. Ze meetellen in de concentratie maakt elk gezond token
 * onterecht verdacht, dus filteren we ze eruit.
 */
function isStructuralHolder(holder: RcHolder, known: Record<string, { type: string }>): boolean {
  if (BURN_ADDRESSES.has(holder.owner) || BURN_ADDRESSES.has(holder.address)) return true;
  const type = known[holder.owner]?.type ?? known[holder.address]?.type;
  return type === 'AMM' || type === 'LOCKER';
}

export async function getSecurity(mint: string): Promise<SecurityData | null> {
  const report = await getJson<RcReport>(`${BASE}/tokens/${mint}/report`);
  if (!report || !report.mint) {
    log.debug(`no report for ${mint}`);
    return null;
  }

  const known = report.knownAccounts ?? {};
  const holders = (report.topHolders ?? [])
    .filter((h) => !isStructuralHolder(h, known))
    .sort((a, b) => b.pct - a.pct);

  const sumPct = (count: number): number | null =>
    holders.length === 0 ? null : holders.slice(0, count).reduce((acc, h) => acc + (h.pct ?? 0), 0);

  const supply = report.token?.supply ?? 0;
  const creatorPct =
    supply > 0 && report.creatorBalance !== undefined ? (report.creatorBalance / supply) * 100 : null;

  const insiderPct = holders.filter((h) => h.insider).reduce((acc, h) => acc + (h.pct ?? 0), 0);

  // De diepste pool bepaalt of LP daadwerkelijk vastzit.
  const deepest = (report.markets ?? [])
    .slice()
    .sort((a, b) => (b.lp?.baseUSD ?? 0) - (a.lp?.baseUSD ?? 0))[0];

  return {
    mint,
    mintAuthorityActive: report.token ? report.token.mintAuthority !== null : null,
    freezeAuthorityActive: report.token ? report.token.freezeAuthority !== null : null,
    mutableMetadata: report.tokenMeta?.mutable ?? null,
    isToken2022: report.tokenProgram ? report.tokenProgram === TOKEN_2022_PROGRAM : null,
    transferFeePct: report.transferFee?.pct ?? null,
    creator: report.creator ?? null,
    creatorPct,
    top1Pct: sumPct(1),
    top5Pct: sumPct(5),
    top10Pct: sumPct(10),
    insiderPct: holders.length ? insiderPct : null,
    holderCount: report.totalHolders ?? null,
    lpLockedPct: deepest?.lp?.lpLockedPct ?? null,
    rugcheckScore: report.score_normalised ?? null,
    sources: ['rugcheck'],
    risks: (report.risks ?? []).map((r) => ({
      source: 'rugcheck',
      name: r.name,
      level: r.level,
      description: r.description,
    })),
  };
}

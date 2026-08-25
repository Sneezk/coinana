import { getJson } from '../lib/http.ts';
import { logger } from '../lib/logger.ts';
import { CONFIG } from '../config.ts';
import type { SecurityData } from './types.ts';

const log = logger('birdeye');
const BASE = 'https://public-api.birdeye.so';

type BeSecurity = {
  creatorAddress?: string;
  creatorPercentage?: number;
  ownerPercentage?: number;
  top10HolderPercent?: number;
  top10UserPercent?: number;
  mutableMetadata?: boolean;
  freezeable?: boolean | null;
  freezeAuthority?: string | null;
  transferFeeEnable?: boolean | null;
  isToken2022?: boolean;
  nonTransferable?: boolean | null;
  jupStrictList?: boolean;
  preMarketHolder?: unknown[];
};

/**
 * Derde security layer. Vereist een API key; zonder key wordt deze bron
 * overgeslagen en draait de rest van de pipeline gewoon door.
 */
export async function getSecurity(mint: string): Promise<Partial<SecurityData> | null> {
  if (!CONFIG.keys.birdeye) return null;

  const res = await getJson<{ success: boolean; data?: BeSecurity }>(
    `${BASE}/defi/token_security?address=${mint}`,
    { headers: { 'X-API-KEY': CONFIG.keys.birdeye, 'x-chain': 'solana' } },
  );
  if (!res?.success || !res.data) return null;
  const d = res.data;

  const risks: SecurityData['risks'] = [];
  if (d.freezeable) risks.push({ source: 'birdeye', name: 'Freezeable', level: 'danger' });
  if (d.transferFeeEnable) risks.push({ source: 'birdeye', name: 'Transfer fee', level: 'warn' });
  if (d.nonTransferable) risks.push({ source: 'birdeye', name: 'Non transferable', level: 'danger' });
  if (d.mutableMetadata) risks.push({ source: 'birdeye', name: 'Mutable metadata', level: 'warn' });

  log.debug(`${mint}: top10 ${d.top10HolderPercent}`);
  return {
    mint,
    freezeAuthorityActive: d.freezeAuthority ? true : d.freezeable ?? null,
    mutableMetadata: d.mutableMetadata ?? null,
    isToken2022: d.isToken2022 ?? null,
    // Birdeye levert percentages als fractie (0-1).
    top10Pct: d.top10HolderPercent !== undefined ? d.top10HolderPercent * 100 : null,
    creatorPct: d.creatorPercentage !== undefined ? d.creatorPercentage * 100 : null,
    creator: d.creatorAddress ?? null,
    sources: ['birdeye'],
    risks,
  };
}

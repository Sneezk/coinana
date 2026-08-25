import { getJson } from '../lib/http.ts';
import { logger } from '../lib/logger.ts';
import type { SecurityData } from './types.ts';

const log = logger('goplus');
const BASE = 'https://api.gopluslabs.io/api/v1/solana';

type GpFlag = { authority?: unknown[]; status?: string };
type GpHolder = { account?: string; percent?: string; is_locked?: number; tag?: string };

type GpToken = {
  mintable?: GpFlag;
  freezable?: GpFlag;
  closable?: GpFlag;
  metadata_mutable?: GpFlag;
  non_transferable?: string;
  balance_mutable_authority?: GpFlag;
  transfer_fee?: Record<string, unknown>;
  transfer_fee_upgradable?: GpFlag;
  transfer_hook?: unknown[];
  transfer_hook_upgradable?: GpFlag;
  default_account_state_upgradable?: GpFlag;
  trusted_token?: number;
  holder_count?: number | string;
  holders?: GpHolder[];
  lp_holders?: GpHolder[];
  creators?: { address?: string }[];
  total_supply?: string;
};

const active = (flag?: GpFlag): boolean | null => {
  if (!flag || flag.status === undefined) return null;
  return flag.status === '1';
};

/**
 * Tweede security layer. Werkt zonder key (met rate limit); een key verhoogt
 * alleen het aantal calls. GoPlus dekt met name Token-2022 aanvalsvectoren
 * die andere bronnen minder expliciet rapporteren: transfer hooks,
 * upgradebare fees en muteerbare balances.
 */
export async function getSecurity(mint: string): Promise<Partial<SecurityData> | null> {
  const res = await getJson<{ code: number; result?: Record<string, GpToken> }>(
    `${BASE}/token_security?contract_addresses=${mint}`,
  );
  if (!res || res.code !== 1 || !res.result) return null;

  const key = Object.keys(res.result).find((k) => k.toLowerCase() === mint.toLowerCase());
  const token = key ? res.result[key] : undefined;
  if (!token) return null;

  const risks: SecurityData['risks'] = [];
  const flag = (name: string, value: boolean | null, level: string, description: string) => {
    if (value === true) risks.push({ source: 'goplus', name, level, description });
  };

  flag('Mintable', active(token.mintable), 'danger', 'Supply kan worden bijgemaakt');
  flag('Freezable', active(token.freezable), 'danger', 'Accounts kunnen worden bevroren');
  flag('Balance mutable', active(token.balance_mutable_authority), 'danger', 'Balances kunnen worden aangepast');
  flag('Closable', active(token.closable), 'warn', 'Mint account kan worden gesloten');
  flag('Metadata mutable', active(token.metadata_mutable), 'warn', 'Naam/logo kan worden gewijzigd');
  flag('Transfer fee upgradable', active(token.transfer_fee_upgradable), 'danger', 'Transfer fee kan worden verhoogd');
  flag('Transfer hook upgradable', active(token.transfer_hook_upgradable), 'danger', 'Transfer hook kan worden gewijzigd');
  flag('Default account state upgradable', active(token.default_account_state_upgradable), 'warn', 'Nieuwe accounts kunnen standaard bevroren worden');
  if (token.non_transferable === '1') {
    risks.push({ source: 'goplus', name: 'Non transferable', level: 'danger', description: 'Token kan niet worden overgedragen' });
  }
  if ((token.transfer_hook?.length ?? 0) > 0) {
    risks.push({ source: 'goplus', name: 'Transfer hook', level: 'warn', description: 'Custom programma draait bij elke transfer' });
  }

  const lpLocked = (token.lp_holders ?? []).reduce(
    (acc, h) => acc + (h.is_locked ? Number(h.percent ?? 0) * 100 : 0),
    0,
  );

  const holderCount = Number(token.holder_count);

  log.debug(`${mint}: ${risks.length} flags`);
  return {
    mint,
    mintAuthorityActive: active(token.mintable),
    freezeAuthorityActive: active(token.freezable),
    mutableMetadata: active(token.metadata_mutable),
    holderCount: Number.isFinite(holderCount) && holderCount > 0 ? holderCount : null,
    lpLockedPct: token.lp_holders?.length ? lpLocked : null,
    sources: ['goplus'],
    risks,
  };
}

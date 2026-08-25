import { get, run, nowIso } from './index.ts';

export function setSetting(key: string, value: string | number): void {
  run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    String(value),
    nowIso(),
  );
}

export function getSetting(key: string): string | null {
  return get<{ value: string }>(`SELECT value FROM settings WHERE key = ?`, key)?.value ?? null;
}

export function getNumber(key: string): number | null {
  const raw = getSetting(key);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export const KEYS = {
  startSol: 'paper.start_sol',
  startEur: 'paper.start_eur',
  solEurAtStart: 'paper.sol_eur_at_start',
  openedAt: 'paper.opened_at',
  sizingMode: 'paper.sizing_mode',
} as const;

import { run, all, nowIso } from '../db/index.ts';
import { setSetting, getSetting, getNumber, KEYS } from '../db/settings.ts';
import { CONFIG, POSITION, type SizingMode } from '../config.ts';
import { logger } from '../lib/logger.ts';

const log = logger('account');

export type Account = {
  startSol: number;
  startEur: number;
  solEurAtStart: number;
  openedAt: string;
  sizing: SizingMode;
};

export function currentAccount(): Account | null {
  const startSol = getNumber(KEYS.startSol);
  if (startSol === null) return null;
  return {
    startSol,
    startEur: getNumber(KEYS.startEur) ?? 0,
    solEurAtStart: getNumber(KEYS.solEurAtStart) ?? 0,
    openedAt: getSetting(KEYS.openedAt) ?? '',
    sizing: (getSetting(KEYS.sizingMode) as SizingMode) ?? CONFIG.paper.sizing,
  };
}

/**
 * Legt de startbalans eenmalig vast in SOL. Bewust niet elke keer opnieuw
 * omrekenen: als je met 1000 euro begint en SOL verdubbelt, dan is je winst
 * de SOL-koers en niet je strategie. Door de baseline in SOL te bevriezen
 * meet het rendement wat de engine deed, en laat het euro-bedrag daarnaast
 * zien wat het in de praktijk waard is.
 */
export function openAccount(startEur: number, solEurRate: number): Account {
  if (!(solEurRate > 0)) throw new Error('Geen geldige SOL/EUR koers om het account mee te openen');
  const startSol = startEur / solEurRate;

  setSetting(KEYS.startSol, startSol);
  setSetting(KEYS.startEur, startEur);
  setSetting(KEYS.solEurAtStart, solEurRate);
  setSetting(KEYS.openedAt, nowIso());
  setSetting(KEYS.sizingMode, CONFIG.paper.sizing);

  log.info(
    `Demo-account geopend: EUR ${startEur.toLocaleString('nl-NL')} = ${startSol.toFixed(4)} SOL ` +
      `(koers ${solEurRate.toFixed(2)})`,
  );
  return currentAccount() as Account;
}

export function ensureAccount(solEurRate: number): Account {
  return currentAccount() ?? openAccount(CONFIG.paper.startEur, solEurRate);
}

/** Wist alle papieren trades en begint opnieuw. De scanner-data blijft staan. */
export function resetAccount(startEur: number, solEurRate: number): Account {
  run(`DELETE FROM paper_fills`);
  run(`DELETE FROM paper_positions`);
  return openAccount(startEur, solEurRate);
}

export function tradeCounts(): { positions: number; fills: number } {
  return {
    positions: all(`SELECT 1 FROM paper_positions`).length,
    fills: all(`SELECT 1 FROM paper_fills`).length,
  };
}

/**
 * Wat de gekozen instellingen concreet betekenen. Percentages op zichzelf
 * zeggen weinig; het bedrag dat je bij een stop-out kwijt bent wel.
 */
export function sizingSummary(equitySol: number): {
  sizing: SizingMode;
  positionSol: number;
  positionPctOfEquity: number;
  maxLossSol: number;
  maxLossPctOfEquity: number;
  capped: boolean;
} {
  const p = CONFIG.paper;
  const cap = equitySol * (p.maxPositionPct / 100);
  const raw =
    p.sizing === 'fixed'
      ? equitySol * (p.positionPct / 100)
      : (equitySol * (p.riskPerTradePct / 100)) / (Math.abs(POSITION.initialStopPct) / 100);

  const positionSol = Math.min(raw, cap);
  const maxLossSol = positionSol * (Math.abs(POSITION.initialStopPct) / 100);

  return {
    sizing: p.sizing,
    positionSol,
    positionPctOfEquity: equitySol > 0 ? (positionSol / equitySol) * 100 : 0,
    maxLossSol,
    maxLossPctOfEquity: equitySol > 0 ? (maxLossSol / equitySol) * 100 : 0,
    capped: raw > cap,
  };
}

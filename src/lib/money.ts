/**
 * Alles wordt intern in SOL geadministreerd, want dat is waarin gehandeld wordt.
 * Euro's zijn puur presentatie. Dat onderscheid is belangrijk: als SOL 20%
 * stijgt gaat je euro-equity mee omhoog zonder dat je één goede trade deed,
 * en dat hoort zichtbaar te zijn in plaats van weggemoffeld.
 */

let rate: number | null = null;

export function setSolEurRate(value: number | null): void {
  if (value !== null && value > 0) rate = value;
}

export function solEurRate(): number | null {
  return rate;
}

export function eur(sol: number): string {
  if (rate === null) return '-';
  const value = sol * rate;
  const sign = value < 0 ? '-' : '';
  return `${sign}EUR ${Math.abs(value).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** SOL met euro erachter, voor regels waar beide relevant zijn. */
export function both(sol: number): string {
  const solPart = `${sol >= 0 ? '' : '-'}${Math.abs(sol).toFixed(3)} SOL`;
  return rate === null ? solPart : `${solPart} (${eur(sol)})`;
}

export function eurToSol(amount: number): number | null {
  return rate === null ? null : amount / rate;
}

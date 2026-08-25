import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePosition,
  trailingPctFor,
  positionSizeSol,
  initialStopPrice,
  type PositionState,
  type SizingConfig,
} from './positions.ts';
import { POSITION, CONFIG } from '../config.ts';

const basePosition = (overrides: Partial<PositionState> = {}): PositionState => ({
  id: 1,
  mint: 'TEST',
  symbol: 'TEST',
  entryPrice: 1,
  sizeSol: 0.4,
  remainingPct: 100,
  peakPrice: 1,
  stopPrice: initialStopPrice(1),
  trailingPct: null,
  tpHits: 0,
  openedAt: Date.now(),
  ...overrides,
});

const quiet = { volatilityH1Pct: 5, rugRisk: null, nowMs: Date.now() };

// Een demo-account van EUR 1000 bij een koers van EUR 84 per SOL.
const BALANCE = 1000 / 84;

const fixed = (positionPct: number): SizingConfig => ({
  sizing: 'fixed',
  positionPct,
  riskPerTradePct: 0,
  maxPositionPct: 25,
});

const risk = (riskPerTradePct: number): SizingConfig => ({
  sizing: 'risk',
  positionPct: 0,
  riskPerTradePct,
  maxPositionPct: 25,
});

const asEur = (sol: number): number => sol * 84;

test('fixed sizing: 10% van de balans gaat de trade in', () => {
  const size = positionSizeSol(BALANCE, fixed(10));
  assert.ok(Math.abs(asEur(size) - 100) < 0.01, `verwacht EUR 100, kreeg EUR ${asEur(size).toFixed(2)}`);
});

test('fixed sizing: het verlies is de positie maal de stopafstand', () => {
  // 10% positie bij een stop van -12% kost 1,2% van de balans.
  const size = positionSizeSol(BALANCE, fixed(10));
  const maxLoss = size * (Math.abs(POSITION.initialStopPct) / 100);
  assert.ok(Math.abs(asEur(maxLoss) - 12) < 0.01, `verwacht EUR 12, kreeg EUR ${asEur(maxLoss).toFixed(2)}`);
});

test('risk sizing: 2% van de balans is het verlies, niet de inzet', () => {
  // Dit is het verschil dat mensen fout hebben: 2% risico betekent een positie
  // van ~17%, niet van 2%.
  const size = positionSizeSol(BALANCE, risk(2));
  const maxLoss = size * (Math.abs(POSITION.initialStopPct) / 100);
  assert.ok(Math.abs(asEur(maxLoss) - 20) < 0.01, `verwacht EUR 20 verlies, kreeg EUR ${asEur(maxLoss).toFixed(2)}`);
  assert.ok(Math.abs(asEur(size) - 166.67) < 0.5, `verwacht EUR 167 positie, kreeg EUR ${asEur(size).toFixed(2)}`);
});

test('dezelfde 2% levert in de twee modi een factor acht verschil op', () => {
  const asFixed = positionSizeSol(BALANCE, fixed(2));
  const asRisk = positionSizeSol(BALANCE, risk(2));
  const factor = asRisk / asFixed;
  assert.ok(Math.abs(factor - 100 / Math.abs(POSITION.initialStopPct)) < 0.01, `factor was ${factor.toFixed(2)}`);
});

test('de bovengrens knijpt een te ruime risico-instelling af', () => {
  // 10% risico zou een positie van 83% van de balans vragen.
  const size = positionSizeSol(BALANCE, risk(10));
  assert.ok(Math.abs(asEur(size) - 250) < 0.01, `verwacht de cap van EUR 250, kreeg EUR ${asEur(size).toFixed(2)}`);
});

test('de bovengrens knijpt ook fixed sizing af', () => {
  assert.equal(positionSizeSol(BALANCE, fixed(40)), positionSizeSol(BALANCE, fixed(25)));
});

test('de actieve configuratie levert een bruikbare positiegrootte', () => {
  const size = positionSizeSol(BALANCE);
  assert.ok(size > 0, 'positie moet positief zijn');
  assert.ok(size <= BALANCE * (CONFIG.paper.maxPositionPct / 100) + 1e-9, 'positie mag de cap niet overschrijden');
});

test('geen actie zolang de prijs binnen de bandbreedte blijft', () => {
  const update = evaluatePosition(basePosition(), 1.05, quiet);
  assert.equal(update.sells.length, 0);
  assert.equal(update.tpHits, 0);
});

test('eerste take profit verkoopt een kwart op +20%', () => {
  const update = evaluatePosition(basePosition(), 1.21, quiet);
  assert.equal(update.sells.length, 1);
  assert.equal(update.sells[0].kind, 'TAKE_PROFIT');
  assert.equal(update.sells[0].pctOfPosition, 25);
  assert.equal(update.tpHits, 1);
});

test('een spike door meerdere niveaus tikt ze allemaal aan in één tick', () => {
  const update = evaluatePosition(basePosition(), 1.55, quiet);
  assert.equal(update.tpHits, 3);
  assert.equal(update.sells.filter((s) => s.kind === 'TAKE_PROFIT').length, 3);
  const sold = update.sells.reduce((acc, s) => acc + s.pctOfPosition, 0);
  assert.equal(sold, 75, 'de ladder verkoopt 75% en laat 25% meelopen');
});

test('stop schuift naar break-even zodra de positie +10% staat', () => {
  const update = evaluatePosition(basePosition(), 1.12, quiet);
  // Niveau +10% zet de stop op -2% van entry.
  assert.ok(Math.abs(update.stopPrice - 0.98) < 1e-9, `stop was ${update.stopPrice}`);
});

test('stop schuift in de winst boven +20%', () => {
  const update = evaluatePosition(basePosition({ tpHits: 1, remainingPct: 75 }), 1.25, quiet);
  assert.ok(Math.abs(update.stopPrice - 1.05) < 1e-9, `stop was ${update.stopPrice}`);
});

test('de stop beweegt nooit omlaag', () => {
  const position = basePosition({ stopPrice: 1.05, tpHits: 2, remainingPct: 50 });
  const update = evaluatePosition(position, 1.12, quiet);
  assert.ok(update.stopPrice >= 1.05);
});

test('boven +40% neemt trailing het over vanaf de piek', () => {
  const position = basePosition({ tpHits: 3, remainingPct: 25, peakPrice: 1.5 });
  const update = evaluatePosition(position, 1.5, { ...quiet, volatilityH1Pct: 5 });
  assert.equal(update.trailingPct, POSITION.trailing.lowVolatilityPct);
  assert.ok(Math.abs(update.stopPrice - 1.5 * 0.92) < 1e-9, `stop was ${update.stopPrice}`);
});

test('trailing stop sluit de rest af na een omslag', () => {
  const position = basePosition({ tpHits: 3, remainingPct: 25, peakPrice: 2, stopPrice: 1.84, trailingPct: 8 });
  const update = evaluatePosition(position, 1.8, quiet);
  const exit = update.sells.at(-1);
  assert.equal(exit?.kind, 'TRAILING');
  assert.equal(exit?.pctOfPosition, 25);
});

test('trailing-afstand schaalt mee met volatiliteit', () => {
  assert.equal(trailingPctFor(5), POSITION.trailing.lowVolatilityPct);
  assert.equal(trailingPctFor(25), POSITION.trailing.mediumVolatilityPct);
  assert.equal(trailingPctFor(-60), POSITION.trailing.highVolatilityPct);
});

test('stop loss sluit de volledige positie bij -12%', () => {
  const update = evaluatePosition(basePosition(), 0.87, quiet);
  assert.equal(update.sells.length, 1);
  assert.equal(update.sells[0].kind, 'STOP');
  assert.equal(update.sells[0].pctOfPosition, 100);
});

test('oplopend rug risk gaat voor op elke winstregel', () => {
  // Zelfs met de positie ruim in de winst wordt er direct volledig uitgestapt.
  const update = evaluatePosition(basePosition(), 1.6, { ...quiet, rugRisk: 75 });
  assert.equal(update.sells.length, 1);
  assert.equal(update.sells[0].kind, 'EMERGENCY');
  assert.equal(update.sells[0].pctOfPosition, 100);
  assert.equal(update.tpHits, 0, 'take profits worden overgeslagen bij een noodexit');
});

test('positie wordt gesloten na de maximale holdtijd', () => {
  const stale = basePosition({ openedAt: Date.now() - (POSITION.maxHoldMinutes + 1) * 60_000 });
  const update = evaluatePosition(stale, 1.02, quiet);
  assert.equal(update.sells.at(-1)?.kind, 'TIME');
});

test('na een gedeeltelijke take profit verkoopt de stop alleen de rest', () => {
  const position = basePosition({ tpHits: 1, remainingPct: 75, stopPrice: 0.98 });
  const update = evaluatePosition(position, 0.97, quiet);
  const exit = update.sells.at(-1);
  assert.equal(exit?.pctOfPosition, 75, 'verkoopt niet meer dan er nog openstaat');
});

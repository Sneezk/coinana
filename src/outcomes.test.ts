import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from './outcomes.ts';

const base = { changePct: 0, maxGainPct: 0, liquidityChangePct: 0, gone: false };

test('een verdwenen pool is een rug', () => {
  assert.equal(classify({ ...base, gone: true }), 'RUG');
});

test('weggetrokken liquiditeit is een rug, ook als de prijs nog staat', () => {
  // De klassieke vorm: de koers ziet er nog uit, maar er is niets meer te verkopen.
  assert.equal(classify({ ...base, changePct: -12, liquidityChangePct: -94 }), 'RUG');
});

test('een prijs die vrijwel volledig wegvalt is een rug', () => {
  assert.equal(classify({ ...base, changePct: -97, liquidityChangePct: -40 }), 'RUG');
});

test('een stevige daling zonder liquiditeitsverlies is een dump', () => {
  assert.equal(classify({ ...base, changePct: -45, liquidityChangePct: -10 }), 'DUMP');
});

test('een rug telt als rug, ook na een piek van +150%', () => {
  // Het lot van het token gaat voor op de kans die er tussendoor was.
  assert.equal(classify({ ...base, changePct: -99, maxGainPct: 150, liquidityChangePct: -90 }), 'RUG');
});

test('een piek boven +25% telt als kans, ook als het eind vlak is', () => {
  // Dit is het hele punt van piek meten: een take profit op +20% had hier gewonnen.
  assert.equal(classify({ ...base, changePct: 2, maxGainPct: 34 }), 'PUMP');
});

test('een piek boven +100% is een moon', () => {
  assert.equal(classify({ ...base, changePct: 60, maxGainPct: 210 }), 'MOON');
});

test('nauwelijks beweging is vlak', () => {
  assert.equal(classify({ ...base, changePct: 4, maxGainPct: 11 }), 'FLAT');
});

test('een dump gaat voor op een piek eerder in de periode', () => {
  // Wie op de piek niet verkocht, zat aan het eind alsnog fors in de min.
  assert.equal(classify({ ...base, changePct: -38, maxGainPct: 40 }), 'DUMP');
});

test('de grenzen zelf vallen aan de juiste kant', () => {
  assert.equal(classify({ ...base, maxGainPct: 25 }), 'PUMP');
  assert.equal(classify({ ...base, maxGainPct: 24.9 }), 'FLAT');
  assert.equal(classify({ ...base, maxGainPct: 100 }), 'MOON');
  assert.equal(classify({ ...base, changePct: -30 }), 'DUMP');
  assert.equal(classify({ ...base, changePct: -29.9 }), 'FLAT');
  assert.equal(classify({ ...base, liquidityChangePct: -80 }), 'RUG');
});

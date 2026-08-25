// Integratietest voor de administratie van een papieren positie: open -> take
// profit -> stop -> afwikkeling. Raakt live API's en schrijft naar een
// wegwerp-database, dus hij hoort niet bij de gewone unit tests.
//
//   npm run smoke
//
// Deze test ving de bug waarbij de entryprijs uit Jupiter base units kwam en
// de markprijs uit DexScreener UI units: een verschil van 10^decimals waardoor
// elke positie meteen op -100% stond.

import { rmSync } from 'node:fs';

process.env.DB_PATH = 'data/smoke-test.db';
// Schone lei: de test rekent op een lege portefeuille.
for (const suffix of ['', '-wal', '-shm']) rmSync('data/smoke-test.db' + suffix, { force: true });
process.env.PAPER_START_EUR = '1000';

const { migrate, run, all, get } = await import('../db/index.ts');
const repo = await import('../db/repo.ts');
const ds = await import('../providers/dexscreener.ts');
const sec = await import('../providers/security.ts');
const jup = await import('../providers/jupiter.ts');
const { scoreToken } = await import('../engine/score.ts');
const { openPosition, tickPositions } = await import('./engine.ts');
const { portfolio } = await import('./portfolio.ts');
const { openAccount } = await import('./account.ts');
const { setSolEurRate } = await import('../lib/money.ts');

migrate();
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const [market, security] = await Promise.all([ds.getMarket(MINT), sec.getSecurity(MINT)]);
const rt = await jup.roundTrip(MINT, 0.5);
const solUsd = await jup.solPriceUsd();
const solEur = await jup.solPriceEur();
setSolEurRate(solEur);
openAccount(1000, solEur);
repo.upsertToken(market, 'smoke');

const score = scoreToken(market, security, rt, 'balanced');
score.verdict = 'TRADE';

const id = openPosition(score, market, rt, solUsd);
console.log('\n[1] positie geopend, id =', id);
let p = portfolio();
console.log('    cash', p.cashSol.toFixed(4), '| deployed', p.deployedSol.toFixed(4), '| open', p.openPositions);

const pos = get('SELECT * FROM paper_positions WHERE id = ?', id);
run('UPDATE paper_positions SET entry_price = ?, peak_price = ?, stop_price = ? WHERE id = ?',
  pos.entry_price / 1.25, pos.entry_price / 1.25, (pos.entry_price / 1.25) * 0.88, id);
console.log('\n[2] markt +25% gesimuleerd -> verwacht take profit 1');
await tickPositions(solUsd);
let after = get('SELECT * FROM paper_positions WHERE id = ?', id);
console.log('    tp_hits', after.tp_hits, '| remaining', after.remaining_pct, '| stop', after.stop_price.toExponential(3));

run('UPDATE paper_positions SET stop_price = ? WHERE id = ?', after.entry_price * 100, id);
console.log('\n[3] stop kunstmatig boven de prijs -> verwacht volledige exit');
await tickPositions(solUsd);
after = get('SELECT * FROM paper_positions WHERE id = ?', id);
console.log('    status', after.status, '| pnl', after.pnl_sol?.toFixed(5), 'SOL (', after.pnl_pct?.toFixed(2), '%) |', after.close_reason);

console.log('\n[4] fills:');
for (const f of all('SELECT side, pct_of_position, sol_amount, fee_sol, reason FROM paper_fills WHERE position_id = ?', id)) {
  console.log('   ', f.side.padEnd(5), String(f.pct_of_position).padStart(4) + '%', f.sol_amount.toFixed(5), 'SOL  fee', f.fee_sol, '|', f.reason);
}
p = portfolio();
console.log('\n[5] eindstand: cash', p.cashSol.toFixed(4), '| equity', (p.cashSol + p.deployedSol).toFixed(4), '| gesloten', p.closedPositions, '| W/L', p.wins + '/' + p.losses);

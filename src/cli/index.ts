import { CONFIG, EXECUTION, MODES, POSITION, type TradingMode } from '../config.ts';
import { migrate, all } from '../db/index.ts';
import * as repo from '../db/repo.ts';
import { runScan, runLoop } from '../scanner.ts';
import { scoreToken, explain } from '../engine/score.ts';
import * as dexscreener from '../providers/dexscreener.ts';
import * as security from '../providers/security.ts';
import * as jupiter from '../providers/jupiter.ts';
import { portfolio, consecutiveLosses } from '../paper/portfolio.ts';
import { openPositions } from '../paper/engine.ts';
import * as calibration from '../db/calibration.ts';
import { HORIZONS } from '../outcomes.ts';
import { currentAccount, openAccount, resetAccount, tradeCounts, sizingSummary } from '../paper/account.ts';
import { setSolEurRate, both } from '../lib/money.ts';

const [, , command = 'help', ...args] = process.argv;

const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const mode = (flag('mode') as TradingMode) ?? CONFIG.mode;
const pad = (value: string | number, width: number): string => String(value).padEnd(width);
const padStart = (value: string | number, width: number): string => String(value).padStart(width);
const bar = (title: string): void => console.log(`\n${title}\n${'-'.repeat(Math.max(title.length, 60))}`);

async function analyze(mint: string): Promise<void> {
  if (!mint) {
    console.error('Gebruik: npm run analyze -- <mint-address> [--mode balanced]');
    process.exit(1);
  }
  const market = await dexscreener.getMarket(mint);
  if (!market) {
    console.error(`Geen Solana-marktdata gevonden voor ${mint}`);
    process.exit(1);
  }
  const [sec, roundTrip] = await Promise.all([
    security.getSecurity(mint),
    jupiter.roundTrip(mint, EXECUTION.quoteSizeSol),
  ]);
  const score = scoreToken(market, sec, roundTrip, mode);

  bar(`${market.name} (${market.symbol})`);
  console.log(`  Mint          ${mint}`);
  console.log(`  Pool          ${market.dexId} | ${market.poolAgeMinutes ? Math.round(market.poolAgeMinutes / 60) + ' uur oud' : 'leeftijd onbekend'}`);
  console.log(`  Prijs         $${market.priceUsd?.toExponential(4) ?? '?'}`);
  console.log(`  Liquiditeit   $${Math.round(market.liquidityUsd ?? 0).toLocaleString('nl-NL')}`);
  console.log(`  Volume 24u    $${Math.round(market.volume.h24).toLocaleString('nl-NL')}`);
  console.log(`  Verandering   5m ${market.change.m5.toFixed(1)}% | 1u ${market.change.h1.toFixed(1)}% | 24u ${market.change.h24.toFixed(1)}%`);

  bar('Security');
  if (!sec) {
    console.log('  Geen enkele bron kent dit token.');
  } else {
    const yn = (v: boolean | null): string => (v === null ? 'onbekend' : v ? 'JA' : 'nee');
    console.log(`  Bronnen             ${sec.sources.join(', ')}`);
    console.log(`  Mint authority      ${yn(sec.mintAuthorityActive)}`);
    console.log(`  Freeze authority    ${yn(sec.freezeAuthorityActive)}`);
    console.log(`  Metadata muteerbaar ${yn(sec.mutableMetadata)}`);
    console.log(`  Top 10 holders      ${sec.top10Pct?.toFixed(1) ?? '?'}%`);
    console.log(`  Creator             ${sec.creatorPct?.toFixed(2) ?? '?'}%`);
    console.log(`  Insiders            ${sec.insiderPct?.toFixed(1) ?? '?'}%`);
    console.log(`  Holders             ${sec.holderCount?.toLocaleString('nl-NL') ?? '?'}`);
    console.log(`  LP locked           ${sec.lpLockedPct?.toFixed(1) ?? '?'}%`);
    for (const risk of sec.risks) {
      console.log(`  ! [${risk.level}] ${risk.name} (${risk.source})`);
    }
  }

  bar('Route');
  if (roundTrip.routable) {
    console.log(`  Koop impact    ${roundTrip.buyImpactPct.toFixed(3)}%`);
    console.log(`  Verkoop impact ${roundTrip.sellImpactPct.toFixed(3)}%`);
    console.log(`  Round-trip     ${roundTrip.roundTripLossPct.toFixed(2)}% verlies op ${EXECUTION.quoteSizeSol} SOL`);
    console.log(`  Via            ${roundTrip.routeLabels.join(', ')}`);
  } else {
    console.log('  Geen bruikbare route.');
  }

  bar(`Beoordeling (mode: ${mode})`);
  console.log(explain(score));

  bar('Score-opbouw');
  for (const [key, value] of Object.entries(score.opportunity.breakdown)) {
    console.log(`  opportunity.${pad(key, 20)} ${padStart(value.toFixed(1), 6)}`);
  }
  for (const [key, value] of Object.entries(score.risk.breakdown)) {
    console.log(`  risk.${pad(key, 26)} ${padStart(value.toFixed(1), 6)}`);
  }
  console.log('');
}

function report(): void {
  const hours = Number(flag('hours') ?? 24);
  const p = portfolio();

  const equity = p.cashSol + p.deployedSol;
  bar(`Paper portfolio (laatste ${hours} uur)`);
  if (p.startSol <= 0) {
    console.log('  Nog geen demo-account. Open er een met: npm run account\n');
    return;
  }
  console.log(`  Start            ${both(p.startSol)}`);
  console.log(`  Cash             ${both(p.cashSol)}`);
  console.log(`  In posities      ${both(p.deployedSol)}`);
  console.log(`  Equity           ${both(equity)}`);
  console.log(`  Rendement        ${((equity / p.startSol - 1) * 100).toFixed(2)}%  (in SOL gemeten)`);
  console.log(`  Gerealiseerd     ${both(p.realizedSol)}`);
  console.log(`  Fees betaald     ${both(p.feesSol)}`);
  console.log(`  Posities         ${p.openPositions} open, ${p.closedPositions} gesloten`);
  if (p.closedPositions > 0) {
    const winRate = (p.wins / p.closedPositions) * 100;
    console.log(`  Win rate         ${winRate.toFixed(1)}% (${p.wins}W / ${p.losses}L)`);
  }
  const streak = consecutiveLosses();
  if (streak > 0) console.log(`  Verliesreeks     ${streak}`);

  const verdicts = repo.scoreStats(hours);
  if (verdicts.length) {
    bar('Beoordelingen');
    for (const v of verdicts) console.log(`  ${pad(v.verdict, 12)} ${padStart(v.n, 6)}`);
  }

  const blocks = repo.blockStats(hours);
  if (blocks.length) {
    bar('Waarom tokens afvallen (ijk hier je thresholds op)');
    for (const b of blocks.slice(0, 12)) console.log(`  ${padStart(b.n, 5)}x  ${b.reason}`);
  }

  const top = repo.topOpportunities(15, hours);
  if (top.length) {
    bar('Beste kansen');
    console.log(`  ${pad('SYMBOOL', 14)}${padStart('SCORE', 7)}${padStart('OPP', 7)}${padStart('RISK', 7)}  VERDICT`);
    for (const row of top) {
      console.log(
        `  ${pad(row.symbol?.slice(0, 13) ?? '?', 14)}${padStart(row.trade_score.toFixed(1), 7)}` +
          `${padStart(row.opportunity.toFixed(0), 7)}${padStart(row.rug_risk.toFixed(0), 7)}  ${row.verdict}`,
      );
    }
  }

  const runs = all<{ n: number; snapshots: number }>(
    `SELECT (SELECT COUNT(*) FROM scan_runs) AS n, (SELECT COUNT(*) FROM token_snapshots) AS snapshots`,
  )[0];
  bar('Dataset');
  console.log(`  Scan runs        ${runs?.n ?? 0}`);
  console.log(`  Snapshots        ${runs?.snapshots ?? 0}`);
  console.log(`  Tokens bekend    ${all(`SELECT 1 FROM tokens`).length}`);
  console.log('');
}

function positions(): void {
  const rows = openPositions();
  bar('Open posities');
  if (rows.length === 0) {
    console.log('  Geen open posities.');
  } else {
    console.log(`  ${pad('SYMBOOL', 14)}${padStart('INZET', 22)}${padStart('REST%', 7)}${padStart('TP', 4)}  GEOPEND`);
    for (const row of rows) {
      console.log(
        `  ${pad(row.symbol?.slice(0, 13) ?? '?', 14)}${padStart(both(row.size_sol), 22)}` +
          `${padStart(row.remaining_pct.toFixed(0), 7)}${padStart(row.tp_hits, 4)}  ${row.opened_at.slice(0, 16).replace('T', ' ')}`,
      );
    }
  }

  const closed = all<{ symbol: string; pnl_sol: number; pnl_pct: number; close_reason: string; closed_at: string }>(
    `SELECT symbol, pnl_sol, pnl_pct, close_reason, closed_at FROM paper_positions
     WHERE status = 'CLOSED' ORDER BY closed_at DESC LIMIT 15`,
  );
  if (closed.length) {
    bar('Laatst gesloten');
    for (const row of closed) {
      const sign = row.pnl_pct >= 0 ? '+' : '';
      console.log(
        `  ${pad(row.symbol?.slice(0, 13) ?? '?', 14)}${padStart(both(row.pnl_sol), 24)}` +
          `${padStart(sign + row.pnl_pct.toFixed(1) + '%', 9)}  ${row.close_reason}`,
      );
    }
  }
  console.log('');
}

function bucketTable(buckets: calibration.Bucket[], label: string, keyWidth = 34): void {
  if (buckets.length === 0) {
    console.log('  (nog geen afgeronde uitkomsten)');
    return;
  }
  console.log(
    `  ${pad(label, keyWidth)}${padStart('n', 6)}${padStart('RUG', 7)}${padStart('DUMP', 7)}` +
      `${padStart('FLAT', 7)}${padStart('PUMP', 7)}${padStart('MOON', 7)}${padStart('hit%', 7)}` +
      `${padStart('med.piek', 11)}${padStart('p90 piek', 11)}`,
  );
  for (const b of buckets) {
    const share = (n: number): string => (b.n ? Math.round((n / b.n) * 100) + '%' : '-');
    console.log(
      `  ${pad(b.key.slice(0, keyWidth - 1), keyWidth)}${padStart(b.n, 6)}${padStart(share(b.rug), 7)}` +
        `${padStart(share(b.dump), 7)}${padStart(share(b.flat), 7)}${padStart(share(b.pump), 7)}` +
        `${padStart(share(b.moon), 7)}${padStart(b.hitRate.toFixed(0) + '%', 7)}` +
        `${padStart((b.medianPeak >= 0 ? '+' : '') + b.medianPeak.toFixed(1) + '%', 11)}` +
        `${padStart((b.p90Peak >= 0 ? '+' : '') + b.p90Peak.toFixed(1) + '%', 11)}`,
    );
  }
}

/**
 * Het rapport waar de thresholds in config.ts op bijgesteld horen te worden.
 * Alles hier beantwoordt dezelfde vraag: had de engine gelijk?
 */
function calibrate(): void {
  const horizon = Number(flag('horizon') ?? 1440);
  const hours = Number(flag('hours') ?? 168);
  if (!HORIZONS.includes(horizon as (typeof HORIZONS)[number])) {
    console.error(`Onbekende horizon ${horizon}. Beschikbaar: ${HORIZONS.join(', ')} minuten.`);
    process.exit(1);
  }

  const counts = calibration.pendingCount();
  const label = horizon >= 1440 ? `${horizon / 1440} dag` : `${horizon / 60} uur`;

  bar(`Kalibratie op ${label} na beoordeling (scores uit de laatste ${hours} uur)`);
  console.log(`  ${counts.done} afgeronde uitkomsten in de database, ${counts.pending} nog openstaand`);

  if (counts.done === 0) {
    console.log(`
  Nog niets te kalibreren. De eerste uitkomsten sluiten af 1 uur na de eerste
  scan, de laatste na 24 uur. Laat 'npm run run' een dag draaien en kijk dan
  opnieuw.
`);
    return;
  }

  if (counts.done < 30) {
    console.log(
      `\n  Let op: met ${counts.done} uitkomsten zeggen de percentages hieronder nog niets.` +
        `\n  Reken op een paar dagen draaien voordat je de thresholds aanpast.`,
    );
  }

  bar('Uitkomst per verdict');
  console.log('  Klopt de driedeling? BLOCKED hoort veel RUG te bevatten en weinig PUMP/MOON.');
  bucketTable(calibration.byVerdict(horizon, hours), 'VERDICT', 16);

  const rug = calibration.rugDetection(horizon, hours);
  bar('Rug-detectie');
  console.log(`  Beoordelingen         ${rug.total}`);
  console.log(`  Waarvan gerugd        ${rug.rugs}`);
  console.log(`  Tegengehouden         ${rug.blockedRugs}  (recall ${rug.recall.toFixed(1)}%)`);
  console.log(`  Doorgelaten           ${rug.passedRugs}  <- de dure fouten`);
  console.log(`  Blokkades terecht     ${rug.precision.toFixed(1)}%`);
  console.log(`  Onterecht geblokkeerd ${rug.falseBlockRate.toFixed(1)}%`);

  bar('Blokkade-redenen');
  console.log('  Veel RUG betekent: terechte gate. Veel hit% betekent: deze gate kost je kansen.');
  bucketTable(calibration.byBlockReason(horizon, hours), 'REDEN', 40);

  bar('Score-buckets');
  console.log('  Hier lees je af waar minTradeScore hoort te staan.');
  bucketTable(calibration.byScoreBucket(horizon, hours), 'SCORE', 16);

  bar('Risk-banden');
  console.log('  Hier lees je af waar maxRugRisk hoort te staan.');
  bucketTable(calibration.byRiskBand(horizon, hours), 'RUG RISK', 16);

  const missed = calibration.missedRugs(horizon, hours);
  if (missed.length) {
    bar('Gemiste rugs (door de gates gekomen en alsnog gerugd)');
    console.log(`  ${pad('SYMBOOL', 14)}${padStart('SCORE', 7)}${padStart('RISK', 7)}${padStart('EIND', 9)}  MINT`);
    for (const row of missed) {
      console.log(
        `  ${pad(row.symbol?.slice(0, 13) ?? '?', 14)}${padStart(row.trade_score.toFixed(1), 7)}` +
          `${padStart(row.rug_risk.toFixed(0), 7)}${padStart(row.change_pct.toFixed(0) + '%', 9)}  ${row.mint}`,
      );
    }
  }
  console.log('');
}

/**
 * Toont wat de demo-instellingen concreet betekenen. "10% per trade" zegt niets
 * zolang je niet ziet dat het bij een stop van -12% neerkomt op EUR 12 verlies.
 */
async function account(): Promise<void> {
  const rate = await jupiter.solPriceEur();
  setSolEurRate(rate);

  const wantsReset = args.includes('--reset');
  const startEur = Number(flag('eur') ?? CONFIG.paper.startEur);

  if (wantsReset) {
    const counts = tradeCounts();
    if (!args.includes('--confirm')) {
      bar('Demo-account resetten');
      console.log(`  Dit verwijdert ${counts.positions} posities en ${counts.fills} fills.`);
      console.log(`  De scanner-data (tokens, snapshots, scores, uitkomsten) blijft staan.`);
      console.log(`\n  Nieuwe startbalans: EUR ${startEur.toLocaleString('nl-NL')}`);
      console.log(`\n  Bevestigen met:  npm run account -- --reset --eur ${startEur} --confirm\n`);
      return;
    }
    if (!rate) {
      console.error('Geen SOL/EUR koers beschikbaar; account niet gereset.');
      process.exit(1);
    }
    resetAccount(startEur, rate);
    console.log(`\n  ${counts.positions} posities en ${counts.fills} fills verwijderd.`);
  }

  let acc = currentAccount();
  if (!acc) {
    if (!rate) {
      console.error('Geen SOL/EUR koers beschikbaar; account niet geopend.');
      process.exit(1);
    }
    acc = openAccount(startEur, rate);
  }

  const p = portfolio();
  const equitySol = p.cashSol + p.deployedSol;
  const s = sizingSummary(equitySol);

  bar('Demo-account');
  console.log(`  Geopend          ${acc.openedAt.slice(0, 16).replace('T', ' ')}`);
  console.log(`  Startbalans      EUR ${acc.startEur.toLocaleString('nl-NL')} = ${acc.startSol.toFixed(4)} SOL`);
  console.log(`  Koers bij start  EUR ${acc.solEurAtStart.toFixed(2)} per SOL`);
  console.log(`  Koers nu         ${rate ? 'EUR ' + rate.toFixed(2) + ' per SOL' : 'onbekend'}`);
  console.log(`  Equity           ${both(equitySol)}`);

  // Twee verschillende rendementen, en het verschil ertussen is de SOL-koers.
  const tradePnlPct = acc.startSol > 0 ? (equitySol / acc.startSol - 1) * 100 : 0;
  console.log(`\n  Rendement engine ${tradePnlPct >= 0 ? '+' : ''}${tradePnlPct.toFixed(2)}%  (in SOL, dit is wat de engine deed)`);
  if (rate && acc.solEurAtStart > 0) {
    const eurNow = equitySol * rate;
    const eurPnlPct = (eurNow / acc.startEur - 1) * 100;
    const fx = (rate / acc.solEurAtStart - 1) * 100;
    console.log(`  Rendement euro   ${eurPnlPct >= 0 ? '+' : ''}${eurPnlPct.toFixed(2)}%  (waarvan ${fx >= 0 ? '+' : ''}${fx.toFixed(2)}% SOL-koers)`);
  }

  bar('Positiegrootte');
  if (s.sizing === 'fixed') {
    console.log(`  Modus            fixed  -> ${CONFIG.paper.positionPct}% van de balans gaat per trade de markt in`);
  } else {
    console.log(`  Modus            risk   -> ${CONFIG.paper.riskPerTradePct}% van de balans staat per trade op het spel`);
  }
  console.log(`  Positie          ${both(s.positionSol)}  (${s.positionPctOfEquity.toFixed(1)}% van equity)`);
  console.log(`  Max verlies      ${both(s.maxLossSol)}  (${s.maxLossPctOfEquity.toFixed(2)}% van equity, bij stop ${POSITION.initialStopPct}%)`);
  console.log(`  Max posities     ${CONFIG.paper.maxOpenPositions} tegelijk`);
  console.log(`  Maximaal ingezet ${both(s.positionSol * CONFIG.paper.maxOpenPositions)} (${(s.positionPctOfEquity * CONFIG.paper.maxOpenPositions).toFixed(0)}% van equity)`);
  if (s.capped) {
    console.log(`  ! Begrensd door PAPER_MAX_POSITION_PCT=${CONFIG.paper.maxPositionPct}; de rekensom vroeg om meer.`);
  }
  if (s.positionPctOfEquity * CONFIG.paper.maxOpenPositions > 100) {
    console.log(`  ! Bij ${CONFIG.paper.maxOpenPositions} posities is er niet genoeg cash voor de laatste. Verlaag`);
    console.log(`    PAPER_MAX_OPEN_POSITIONS of de positiegrootte.`);
  }
  console.log('');
}

function help(): void {
  console.log(`
coingrabbering - Solana token intelligence (fase 1: geen echte trades)

  npm run init                          Database + demo-account aanmaken
  npm run account                       Demo-account: balans, positiegrootte, max verlies
  npm run account -- --reset --eur 500  Opnieuw beginnen met een andere startbalans
  npm run scan                          Eenmalige scan, alleen analyseren
  npm run scan -- --trade               Scan en papieren posities openen
  npm run scan -- --mode aggressive     Andere trading mode
  npm run analyze -- <mint>             Eén token volledig doorlichten
  npm run run                           Continue paper trading loop
  npm run report                        Portefeuille, verdicts en block-redenen
  npm run calibrate                     Klopten de beoordelingen? (uitkomsten per gate)
  npm run calibrate -- --horizon 60     Kortere horizon: 60, 360 of 1440 minuten
  npm run positions                     Open en gesloten posities

Modes: ${Object.keys(MODES).join(', ')}   (actief: ${CONFIG.mode})
Database: ${CONFIG.dbPath}
`);
}

async function main(): Promise<void> {
  if (command !== 'help') migrate();

  // Deze commando's tonen bedragen maar halen zelf geen koers op.
  if (['report', 'positions'].includes(command)) {
    setSolEurRate(await jupiter.solPriceEur());
  }

  switch (command) {
    case 'init': {
      const rate = await jupiter.solPriceEur();
      setSolEurRate(rate);
      if (!currentAccount() && rate) {
        openAccount(CONFIG.paper.startEur, rate);
      }
      console.log('Database klaar.');
      await account();
      break;
    }
    case 'scan': {
      const trade = args.includes('--trade');
      const result = await runScan(mode, { trade });
      bar(`Scan klaar (mode: ${mode}${trade ? ', paper trading aan' : ''})`);
      console.log(`  Ontdekt      ${result.discovered}`);
      console.log(`  Beoordeeld   ${result.enriched}`);
      console.log(`  Geblokkeerd  ${result.blocked}`);
      console.log(`  Kansen       ${result.tradeable}`);
      if (trade) console.log(`  Geopend      ${result.opened}\n  Gesloten     ${result.closed}`);
      const tradeable = result.scores.filter((s) => s.verdict === 'TRADE');
      if (tradeable.length) {
        bar('Gevonden kansen');
        for (const score of tradeable) console.log(explain(score) + '\n');
      }
      break;
    }
    case 'analyze':
      await analyze(args.find((a) => !a.startsWith('--')) ?? '');
      break;
    case 'run':
      await runLoop(mode);
      break;
    case 'report':
      report();
      break;
    case 'account':
      await account();
      break;
    case 'calibrate':
      calibrate();
      break;
    case 'positions':
      positions();
      break;
    default:
      help();
  }
}

main().catch((err) => {
  console.error('Fout:', (err as Error).message);
  process.exit(1);
});

import { CONFIG, EXECUTION, gates, type TradingMode } from './config.ts';
import { logger } from './lib/logger.ts';
import * as dexscreener from './providers/dexscreener.ts';
import * as security from './providers/security.ts';
import * as jupiter from './providers/jupiter.ts';
import { scoreToken, type TokenScore } from './engine/score.ts';
import { evaluateOpportunity } from './engine/opportunity.ts';
import * as repo from './db/repo.ts';
import * as outcomes from './outcomes.ts';
import { migrate } from './db/index.ts';
import { openPosition, tickPositions, killSwitchReasons } from './paper/engine.ts';
import { portfolio } from './paper/portfolio.ts';
import { pendingCount } from './db/calibration.ts';
import { ensureAccount } from './paper/account.ts';
import { setSolEurRate, both } from './lib/money.ts';
import type { MarketData } from './providers/types.ts';

const log = logger('scanner');

export type ScanResult = {
  discovered: number;
  enriched: number;
  blocked: number;
  tradeable: number;
  opened: number;
  closed: number;
  /** Openstaande uitkomsten die deze ronde zijn afgesloten. */
  outcomesFinalized: number;
  scores: TokenScore[];
};

/**
 * Voorselectie op basis van data die we toch al binnen hebben. Security-checks
 * en route-quotes kosten per token meerdere API-calls; die verspil je niet aan
 * een pool van achtduizend dollar.
 */
function prescreen(markets: MarketData[], mode: TradingMode): MarketData[] {
  const g = gates(mode);
  const viable = markets.filter((m) => {
    if ((m.liquidityUsd ?? 0) < g.minLiquidityUsd) return false;
    if (m.volume.h24 < g.minVolumeH24Usd) return false;
    if (m.txns.h1.buys + m.txns.h1.sells < g.minTxnsH1) return false;
    if (m.poolAgeMinutes !== null && m.poolAgeMinutes < g.minPoolAgeMinutes) return false;
    return true;
  });

  return viable
    .map((m) => ({ market: m, prescore: evaluateOpportunity(m, null).score }))
    .sort((a, b) => b.prescore - a.prescore)
    .slice(0, CONFIG.maxTokensPerScan)
    .map((x) => x.market);
}

export async function runScan(mode: TradingMode = CONFIG.mode, options: { trade?: boolean } = {}): Promise<ScanResult> {
  const runId = repo.startScanRun(mode);
  const result: ScanResult = {
    discovered: 0,
    enriched: 0,
    blocked: 0,
    tradeable: 0,
    opened: 0,
    closed: 0,
    outcomesFinalized: 0,
    scores: [],
  };

  try {
    const [solUsd, solEur] = await Promise.all([jupiter.solPriceUsd(), jupiter.solPriceEur()]);
    if (!solUsd || solUsd <= 0) throw new Error('SOL-prijs niet beschikbaar');

    // Euro's zijn presentatie; de administratie blijft in SOL. Zonder koers
    // draait alles gewoon door, alleen zonder euro-bedragen in de logs.
    setSolEurRate(solEur);
    if (options.trade && solEur) ensureAccount(solEur);

    // Eerst meten, dan pas nieuwe tokens beoordelen. De follow-ups van eerdere
    // rondes zijn de eigenlijke opbrengst van dit systeem.
    const tracked = await outcomes.track();
    result.outcomesFinalized = tracked.finalized;
    if (tracked.pending > 0) {
      log.info(`${tracked.pending} uitkomsten openstaand, ${tracked.finalized} afgesloten deze ronde`);
    }

    // Bestaande posities eerst: exits gaan voor nieuwe instap.
    if (options.trade) {
      const tick = await tickPositions(solUsd);
      result.closed = tick.closed;
      if (tick.sells > 0) log.info(`${tick.sells} exits uitgevoerd over ${tick.checked} posities`);
    }

    const discovered = await dexscreener.discover();
    result.discovered = discovered.length;
    const sourceByMint = new Map(discovered.map((d) => [d.mint, d.source]));

    const markets = await dexscreener.getMarkets(discovered.map((d) => d.mint));
    for (const [mint, market] of markets) {
      repo.upsertToken(market, sourceByMint.get(mint) ?? 'unknown');
      repo.insertSnapshot(market);
    }

    const candidates = prescreen([...markets.values()], mode);
    log.info(`${discovered.length} tokens ontdekt, ${markets.size} met marktdata, ${candidates.length} door voorselectie`);

    const killReasons = options.trade ? killSwitchReasons() : [];
    if (killReasons.length > 0) {
      log.warn(`Kill switch actief: ${killReasons.join('; ')}`);
    }

    for (const market of candidates) {
      const [sec, roundTrip] = await Promise.all([
        security.getSecurity(market.mint),
        jupiter.roundTrip(market.mint, EXECUTION.quoteSizeSol),
      ]);
      result.enriched++;

      if (sec) repo.insertSecurity(sec);

      const score = scoreToken(market, sec, roundTrip, mode);
      const scoreId = repo.insertScore(score);
      // Ook voor geblokkeerde tokens: die vertellen of de gates kloppen.
      outcomes.schedule(scoreId, market);
      result.scores.push(score);

      if (score.verdict === 'BLOCKED') result.blocked++;
      if (score.verdict !== 'TRADE') continue;

      result.tradeable++;
      log.info(`KANS ${score.symbol} score ${score.tradeScore.toFixed(1)} risk ${score.risk.score.toFixed(0)} (${score.risk.band})`);

      if (options.trade && killReasons.length === 0 && roundTrip.routable) {
        const id = openPosition(score, market, roundTrip, solUsd);
        if (id) result.opened++;
      }
    }

    repo.finishScanRun(runId, result);
    return result;
  } catch (err) {
    repo.finishScanRun(runId, result, (err as Error).message);
    throw err;
  }
}

/** Continue loop. Stopt netjes op Ctrl+C. */
export async function runLoop(mode: TradingMode = CONFIG.mode): Promise<void> {
  migrate();
  let stopping = false;
  process.on('SIGINT', () => {
    log.info('Afsluiten na deze ronde...');
    stopping = true;
  });

  log.info(`Paper trading gestart in mode ${mode}, interval ${CONFIG.scanIntervalMs / 1000}s`);

  while (!stopping) {
    const started = Date.now();
    try {
      const result = await runScan(mode, { trade: true });
      const p = portfolio();
      const done = pendingCount();
      log.info(
        `Ronde klaar: ${result.enriched} beoordeeld, ${result.blocked} geblokkeerd, ${result.tradeable} kansen, ` +
          `${result.opened} geopend, ${result.closed} gesloten | equity ${both(p.cashSol + p.deployedSol)} ` +
          `(${p.openPositions} open, ${p.wins}W/${p.losses}L) | dataset ${done.done} uitkomsten`,
      );
    } catch (err) {
      log.error('Scan mislukt', (err as Error).message);
    }

    if (stopping) break;
    const elapsed = Date.now() - started;
    const wait = Math.max(5_000, CONFIG.scanIntervalMs - elapsed);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }

  log.info('Gestopt.');
}

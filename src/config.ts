import { existsSync } from 'node:fs';

if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env');
  } catch {
    // .env is optioneel; alles heeft een default.
  }
}

const num = (key: string, fallback: number): number => {
  const raw = process.env[key];
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export type TradingMode = 'conservative' | 'balanced' | 'aggressive';

/**
 * Hard gates per mode. Dit zijn géén suggesties: als een token hier doorheen
 * valt wordt er niet gehandeld, ongeacht hoe hoog de opportunity score is.
 *
 * De waardes zijn startpunten. Ze horen na een paar duizend paper trades
 * gebacktest en bijgesteld te worden -- dat is exact waar fase 1 voor bestaat.
 */
export type ModeGates = {
  minLiquidityUsd: number;
  minPoolAgeMinutes: number;
  maxPoolAgeDays: number | null;
  maxTop10Pct: number;
  maxCreatorPct: number;
  maxInsiderPct: number;
  minVolumeH24Usd: number;
  minTxnsH1: number;
  /** Maximale price impact bij het verkopen van een volledige positie. */
  maxExitPriceImpactPct: number;
  /** Boven deze rug risk score wordt niet gehandeld. */
  maxRugRisk: number;
  /** Onder deze trade score wordt niet gehandeld. */
  minTradeScore: number;
};

export const MODES: Record<TradingMode, ModeGates> = {
  conservative: {
    minLiquidityUsd: 500_000,
    minPoolAgeMinutes: 60 * 24 * 7,
    maxPoolAgeDays: null,
    maxTop10Pct: 40,
    maxCreatorPct: 5,
    maxInsiderPct: 10,
    minVolumeH24Usd: 250_000,
    minTxnsH1: 100,
    maxExitPriceImpactPct: 1.5,
    maxRugRisk: 20,
    minTradeScore: 75,
  },
  balanced: {
    minLiquidityUsd: 100_000,
    minPoolAgeMinutes: 60 * 6,
    maxPoolAgeDays: null,
    maxTop10Pct: 50,
    maxCreatorPct: 10,
    maxInsiderPct: 20,
    minVolumeH24Usd: 50_000,
    minTxnsH1: 40,
    maxExitPriceImpactPct: 3,
    maxRugRisk: 35,
    minTradeScore: 70,
  },
  aggressive: {
    minLiquidityUsd: 50_000,
    minPoolAgeMinutes: 15,
    maxPoolAgeDays: 30,
    maxTop10Pct: 60,
    maxCreatorPct: 20,
    maxInsiderPct: 30,
    minVolumeH24Usd: 20_000,
    minTxnsH1: 20,
    maxExitPriceImpactPct: 5,
    maxRugRisk: 45,
    minTradeScore: 68,
  },
};

/**
 * Position management. De take-profit ladder verkoopt in stukken zodat een
 * deel van de positie meeloopt met een eventuele doorloop naar boven,
 * terwijl de rest al binnen is.
 */
export const POSITION = {
  /** [winst% vanaf entry, percentage van de originele positie dat verkocht wordt] */
  takeProfitLadder: [
    { gainPct: 20, sellPct: 25 },
    { gainPct: 35, sellPct: 25 },
    { gainPct: 50, sellPct: 25 },
  ],
  /** Initiele stop loss, in procent onder entry. */
  initialStopPct: -12,
  /**
   * Stop wordt opgetrokken naarmate de positie in de winst loopt.
   * Eerste match van boven naar beneden wint.
   */
  stopLadder: [
    { atGainPct: 40, stopAtPct: null }, // null = trailing neemt het over
    { atGainPct: 20, stopAtPct: 5 },
    { atGainPct: 10, stopAtPct: -2 },
  ],
  /** Trailing afstand op basis van gerealiseerde volatiliteit (h1 price change). */
  trailing: {
    lowVolatilityPct: 8,
    mediumVolatilityPct: 12,
    highVolatilityPct: 18,
    /** |priceChange.h1| grenzen die bepalen welke bucket geldt. */
    lowThreshold: 15,
    highThreshold: 40,
  },
  /** Positie sluiten na deze tijd als er niets gebeurt. */
  maxHoldMinutes: 60 * 12,
  /** Positie direct sluiten als de rug risk tijdens de hold boven dit niveau springt. */
  emergencyRugRisk: 60,
} as const;

/** Kostenmodel voor paper fills. Zonder dit is elke backtest te optimistisch. */
export const EXECUTION = {
  /** Slippage die je bovenop de gequote price impact aanneemt. */
  assumedSlippagePct: 0.5,
  /** Priority fee + base fee per swap, in SOL. */
  feePerSwapSol: 0.0008,
  /** Jupiter route quotes worden gebruikt voor de echte executable prijs. */
  quoteSizeSol: 0.5,
} as const;

/**
 * Twee manieren om te bepalen hoe groot een positie wordt. Ze klinken hetzelfde
 * en verschillen bij een stop van -12% een factor acht, dus dit is bewust een
 * expliciete keuze in plaats van een default die je overkomt.
 *
 *   'fixed'  positie = balans x positionPct
 *            "10% van mijn balans per trade" -- max verlies is dan 10% x 12% = 1,2%
 *
 *   'risk'   positie = (balans x riskPerTradePct) / stopafstand
 *            "ik zet 2% van mijn balans op het spel" -- positie wordt dan ~17%
 *            De professionele variant: je verlies per trade is constant,
 *            ongeacht waar de stop staat.
 */
export type SizingMode = 'fixed' | 'risk';

export const CONFIG = {
  mode: (process.env.TRADING_MODE as TradingMode) || 'balanced',
  scanIntervalMs: num('SCAN_INTERVAL_MS', 60_000),
  maxTokensPerScan: num('MAX_TOKENS_PER_SCAN', 30),
  paper: {
    /** Startbalans van het demo-account in euro. Wordt bij aanmaken omgerekend naar SOL. */
    startEur: num('PAPER_START_EUR', 1000),
    sizing: (process.env.PAPER_SIZING as SizingMode) || 'fixed',
    /** Bij sizing 'fixed': hoeveel procent van de balans er per trade in gaat. */
    positionPct: num('PAPER_POSITION_PCT', 10),
    /** Bij sizing 'risk': hoeveel procent van de balans je per trade riskeert. */
    riskPerTradePct: num('PAPER_RISK_PER_TRADE_PCT', 2),
    /** Harde bovengrens, ongeacht de rekensom. Voorkomt dat één trade de portefeuille is. */
    maxPositionPct: num('PAPER_MAX_POSITION_PCT', 25),
    maxOpenPositions: num('PAPER_MAX_OPEN_POSITIONS', 5),
  },
  keys: {
    birdeye: process.env.BIRDEYE_API_KEY || '',
    goplusAppKey: process.env.GOPLUS_APP_KEY || '',
    goplusAppSecret: process.env.GOPLUS_APP_SECRET || '',
  },
  dbPath: process.env.DB_PATH || 'data/coingrabbering.db',
} as const;

export function gates(mode: TradingMode = CONFIG.mode): ModeGates {
  return MODES[mode] ?? MODES.balanced;
}

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

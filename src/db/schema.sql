-- Phase 1 schema. Bewust portable gehouden (TEXT/REAL/INTEGER, geen SQLite-
-- specifieke types) zodat migratie naar Postgres later een kwestie is van
-- INTEGER PRIMARY KEY -> BIGSERIAL en TEXT-timestamps -> timestamptz.

CREATE TABLE IF NOT EXISTS tokens (
  mint             TEXT PRIMARY KEY,
  symbol           TEXT,
  name             TEXT,
  pair_address     TEXT,
  dex_id           TEXT,
  pair_created_at  INTEGER,
  first_seen_at    TEXT NOT NULL,
  last_seen_at     TEXT NOT NULL,
  discovery_source TEXT
);

-- Elke scan legt een marktsnapshot vast. Dit is de trainingsdata voor het
-- ML-model dat pas in fase 2 aan de beurt is.
CREATE TABLE IF NOT EXISTS token_snapshots (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  mint            TEXT NOT NULL,
  ts              TEXT NOT NULL,
  price_usd       REAL,
  price_native    REAL,
  liquidity_usd   REAL,
  market_cap      REAL,
  fdv             REAL,
  volume_m5       REAL,
  volume_h1       REAL,
  volume_h6       REAL,
  volume_h24      REAL,
  change_m5       REAL,
  change_h1       REAL,
  change_h6       REAL,
  change_h24      REAL,
  buys_m5         INTEGER,
  sells_m5        INTEGER,
  buys_h1         INTEGER,
  sells_h1        INTEGER,
  buys_h24        INTEGER,
  sells_h24       INTEGER,
  pool_age_min    REAL,
  FOREIGN KEY (mint) REFERENCES tokens(mint)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_mint_ts ON token_snapshots(mint, ts);

CREATE TABLE IF NOT EXISTS token_security (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  mint              TEXT NOT NULL,
  ts                TEXT NOT NULL,
  mint_authority    INTEGER,   -- 1 = actief (gevaarlijk), 0 = disabled
  freeze_authority  INTEGER,
  mutable_metadata  INTEGER,
  is_token2022      INTEGER,
  transfer_fee_pct  REAL,
  creator           TEXT,
  creator_pct       REAL,
  top1_pct          REAL,
  top5_pct          REAL,
  top10_pct         REAL,
  insider_pct       REAL,
  holder_count      INTEGER,
  lp_locked_pct     REAL,
  rugcheck_score    REAL,
  sources           TEXT,      -- JSON: welke providers hebben bijgedragen
  raw_risks         TEXT,      -- JSON: gerapporteerde risks per provider
  FOREIGN KEY (mint) REFERENCES tokens(mint)
);
CREATE INDEX IF NOT EXISTS idx_security_mint_ts ON token_security(mint, ts);

CREATE TABLE IF NOT EXISTS token_scores (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  mint            TEXT NOT NULL,
  ts              TEXT NOT NULL,
  mode            TEXT NOT NULL,
  opportunity     REAL NOT NULL,
  rug_risk        REAL NOT NULL,
  trade_score     REAL NOT NULL,
  verdict         TEXT NOT NULL,  -- TRADE | NO_TRADE | BLOCKED
  blocks          TEXT,           -- JSON array met hard-block redenen
  breakdown       TEXT,           -- JSON met alle sub-scores
  exit_impact_pct REAL,
  FOREIGN KEY (mint) REFERENCES tokens(mint)
);
CREATE INDEX IF NOT EXISTS idx_scores_mint_ts ON token_scores(mint, ts);
CREATE INDEX IF NOT EXISTS idx_scores_verdict ON token_scores(verdict, ts);

CREATE TABLE IF NOT EXISTS paper_positions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  mint              TEXT NOT NULL,
  symbol            TEXT,
  mode              TEXT NOT NULL,
  status            TEXT NOT NULL,  -- OPEN | CLOSED
  opened_at         TEXT NOT NULL,
  closed_at         TEXT,
  entry_price       REAL NOT NULL,
  entry_score       REAL,
  entry_rug_risk    REAL,
  size_sol          REAL NOT NULL,
  remaining_pct     REAL NOT NULL,  -- 100 -> 0 naarmate de ladder afwikkelt
  peak_price        REAL NOT NULL,
  stop_price        REAL NOT NULL,
  trailing_pct      REAL,
  tp_hits           INTEGER NOT NULL DEFAULT 0,
  realized_sol      REAL NOT NULL DEFAULT 0,
  fees_sol          REAL NOT NULL DEFAULT 0,
  last_price        REAL,   -- laatste markprijs, zodat de webapp geen eigen API-calls hoeft te doen
  last_mark_at      TEXT,
  close_reason      TEXT,
  pnl_sol           REAL,
  pnl_pct           REAL,
  FOREIGN KEY (mint) REFERENCES tokens(mint)
);
CREATE INDEX IF NOT EXISTS idx_positions_status ON paper_positions(status);

CREATE TABLE IF NOT EXISTS paper_fills (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id  INTEGER NOT NULL,
  ts           TEXT NOT NULL,
  side         TEXT NOT NULL,  -- BUY | SELL
  price        REAL NOT NULL,
  pct_of_position REAL NOT NULL,
  sol_amount   REAL NOT NULL,
  fee_sol      REAL NOT NULL,
  slippage_pct REAL,
  reason       TEXT NOT NULL,
  FOREIGN KEY (position_id) REFERENCES paper_positions(id)
);
CREATE INDEX IF NOT EXISTS idx_fills_position ON paper_fills(position_id);

CREATE TABLE IF NOT EXISTS scan_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  mode         TEXT,
  discovered   INTEGER DEFAULT 0,
  enriched     INTEGER DEFAULT 0,
  blocked      INTEGER DEFAULT 0,
  tradeable    INTEGER DEFAULT 0,
  opened       INTEGER DEFAULT 0,
  closed       INTEGER DEFAULT 0,
  error        TEXT
);

-- Losse gebeurtenissen die de kill switch of risk engine registreert.
CREATE TABLE IF NOT EXISTS risk_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       TEXT NOT NULL,
  mint     TEXT,
  kind     TEXT NOT NULL,
  detail   TEXT
);

-- Wat er ná de beoordeling gebeurde. Dit is de tabel die van de scanner een
-- leerbaar systeem maakt: zonder uitkomst is elke score een mening.
--
-- Er wordt voor élke beoordeling een rij aangemaakt, ook voor geblokkeerde
-- tokens. Juist die vertellen of de gates terecht streng zijn.
CREATE TABLE IF NOT EXISTS token_outcomes (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  mint                 TEXT NOT NULL,
  score_id             INTEGER NOT NULL,
  scored_at            TEXT NOT NULL,
  horizon_min          INTEGER NOT NULL,
  due_at               TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | DONE
  checked_at           TEXT,
  checks               INTEGER NOT NULL DEFAULT 0,
  misses               INTEGER NOT NULL DEFAULT 0,       -- pool niet meer gevonden
  price_at_score       REAL,
  liquidity_at_score   REAL,
  price_last           REAL,
  liquidity_last       REAL,
  -- De hoogste prijs sinds de beoordeling. Belangrijker dan de eindprijs:
  -- een positie met take profit op +20% wint ook als het token daarna terugvalt.
  price_max            REAL,
  max_gain_pct         REAL,
  min_gain_pct         REAL,
  change_pct           REAL,
  liquidity_change_pct REAL,
  outcome              TEXT,   -- RUG | DUMP | FLAT | PUMP | MOON
  UNIQUE (score_id, horizon_min),
  FOREIGN KEY (mint) REFERENCES tokens(mint),
  FOREIGN KEY (score_id) REFERENCES token_scores(id)
);
CREATE INDEX IF NOT EXISTS idx_outcomes_pending ON token_outcomes(status, due_at);
CREATE INDEX IF NOT EXISTS idx_outcomes_mint ON token_outcomes(mint);

-- Sleutel/waarde voor dingen die vast moeten liggen zodra ze eenmaal gekozen
-- zijn. De startbalans hoort daarbij: die afleiden uit de actuele SOL-koers
-- zou je rendement laten meebewegen met de markt in plaats van met je trades.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

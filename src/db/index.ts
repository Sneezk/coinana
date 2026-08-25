import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../config.ts';
import { logger } from '../lib/logger.ts';

const log = logger('db');
const here = dirname(fileURLToPath(import.meta.url));

let instance: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (instance) return instance;
  const path = resolve(CONFIG.dbPath);
  mkdirSync(dirname(path), { recursive: true });
  instance = new DatabaseSync(path);
  instance.exec('PRAGMA journal_mode = WAL');
  instance.exec('PRAGMA foreign_keys = ON');
  return instance;
}

/**
 * Kolommen toevoegen aan een bestaande tabel. CREATE TABLE IF NOT EXISTS dekt
 * alleen nieuwe tabellen, dus uitbreidingen van bestaande gaan hier langs.
 */
function addColumn(table: string, column: string, definition: string): void {
  const existing = db().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!existing.some((c) => c.name === column)) {
    db().exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    log.info(`kolom ${table}.${column} toegevoegd`);
  }
}

export function migrate(): void {
  const sql = readFileSync(resolve(here, 'schema.sql'), 'utf8');
  db().exec(sql);
  addColumn('paper_positions', 'last_price', 'REAL');
  addColumn('paper_positions', 'last_mark_at', 'TEXT');
  log.info(`schema up to date at ${resolve(CONFIG.dbPath)}`);
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Wrapper zodat callers geen prepare/run boilerplate herhalen. */
export function run(sql: string, ...params: unknown[]): { lastInsertRowid: number } {
  const res = db().prepare(sql).run(...(params as never[]));
  return { lastInsertRowid: Number(res.lastInsertRowid) };
}

export function all<T>(sql: string, ...params: unknown[]): T[] {
  return db().prepare(sql).all(...(params as never[])) as T[];
}

export function get<T>(sql: string, ...params: unknown[]): T | undefined {
  return db().prepare(sql).get(...(params as never[])) as T | undefined;
}

export function logRiskEvent(kind: string, detail: string, mint?: string): void {
  run('INSERT INTO risk_events (ts, mint, kind, detail) VALUES (?, ?, ?, ?)', nowIso(), mint ?? null, kind, detail);
}

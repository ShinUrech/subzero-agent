import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service TEXT NOT NULL,
  mode TEXT NOT NULL,
  host TEXT NOT NULL,
  owner TEXT,
  started_at TEXT NOT NULL,
  duration_s REAL,
  reached_confirm INTEGER NOT NULL DEFAULT 0,
  handoffs TEXT NOT NULL DEFAULT '[]',
  failure_step TEXT,
  failure_reason TEXT,
  ai_used INTEGER NOT NULL DEFAULT 0,
  ai_calls INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_chf_list REAL,
  blocked_writes INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  script_version TEXT NOT NULL,
  flow_verified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS steps (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  used_ai INTEGER NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS ai_calls (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  model TEXT NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  ok INTEGER NOT NULL
);
`;

export function openDb(path = process.env.DB_PATH ?? 'data/runs.sqlite'): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  // Older databases: add columns introduced later.
  const cols = (db.prepare('PRAGMA table_info(runs)').all() as unknown as { name: string }[]).map((c) => c.name);
  if (!cols.includes('confirmed')) db.exec('ALTER TABLE runs ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 0');
  return db;
}

import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Append-only list: index i brings the schema to user_version i+1. Never edit a shipped entry. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL,              -- queued|running|succeeded|partial|failed|cancelled|no_mobile_change
    step TEXT,                         -- current workflow step (NULL = never started)
    be_base TEXT, be_head TEXT, fe_base TEXT, fe_head TEXT,
    branch TEXT, pr_url TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    worker_id TEXT,
    lease_until TEXT,                  -- heartbeat; expired lease = process died
    engine_mode TEXT,                  -- 'claude' | 'mock'
    not_before TEXT NOT NULL,          -- earliest time the job may be claimed (batch window / engine pause)
    last_failure TEXT,                 -- e.g. engine_rate_limited
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
    error TEXT
  );
  CREATE INDEX jobs_status ON jobs(status, not_before);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT UNIQUE,
    repo TEXT NOT NULL,                -- 'be' | 'fe'
    ref TEXT NOT NULL,
    before_sha TEXT, head_sha TEXT NOT NULL,
    kind TEXT NOT NULL,                -- 'push' | 'pr_merged'
    received_at TEXT NOT NULL,
    job_id INTEGER REFERENCES jobs(id),
    UNIQUE (repo, head_sha)
  );

  CREATE TABLE step_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    step TEXT NOT NULL, status TEXT NOT NULL,
    started_at TEXT NOT NULL, finished_at TEXT, detail_json TEXT
  );

  CREATE TABLE test_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('real','mock','simulated','not_run')),
    result TEXT NOT NULL CHECK (result IN ('pass','fail','skipped','blocked','not_run')),
    note TEXT
  );

  CREATE TABLE lessons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER, module TEXT,
    kind TEXT NOT NULL,                -- error|fix|pattern
    summary TEXT NOT NULL, created_at TEXT NOT NULL
  );

  -- Key/value engine state: paused_until, paused_reason, manual_pause, recovery_pending
  CREATE TABLE engine_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  -- Alert de-duplication: one row per alert key that was already sent
  CREATE TABLE notifications_sent (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL);
  `,
  `
  -- Last web commit per repo whose changes were fully synced to mobile: the true base of the next diff
  CREATE TABLE repo_heads (repo TEXT PRIMARY KEY, sha TEXT NOT NULL, job_id INTEGER, updated_at TEXT NOT NULL);
  `,
];

// Loaded through require so bundlers/test runners that do not know the `node:sqlite` builtin (vite 5) leave it alone.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export type Db = DatabaseSyncType;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

/** Run fn inside a write transaction (BEGIN IMMEDIATE). Not re-entrant. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

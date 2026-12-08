import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, now } from './config.mjs';
export function openStore() {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o750 });
  const db = new DatabaseSync(path.join(config.dataDir, 'jobs.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed')),
      created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
      params TEXT NOT NULL, original_name TEXT NOT NULL, input_size INTEGER NOT NULL,
      error TEXT, results TEXT NOT NULL DEFAULT '[]', child_pid INTEGER
    );
    CREATE INDEX IF NOT EXISTS queue_order ON jobs(state, seq);`);
  return db;
}
export const jobDir = id => path.join(config.dataDir, 'jobs', id);
export function describe(row) {
  return {
    id: row.id, state: row.state, createdAt: row.created_at, startedAt: row.started_at,
    finishedAt: row.finished_at, params: JSON.parse(row.params),
    inputs: [{ name: row.original_name, size: row.input_size }],
    error: row.error ? JSON.parse(row.error) : null,
    results: row.state === 'succeeded' ? JSON.parse(row.results).map(item => ({
      ...item, url: `/api/jobs/${row.id}/results/${item.name}`,
    })) : [],
  };
}
export function claim(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare("SELECT * FROM jobs WHERE state='queued' ORDER BY seq LIMIT 1").get();
    if (row) db.prepare("UPDATE jobs SET state='running', started_at=? WHERE id=? AND state='queued'").run(now(), row.id);
    db.exec('COMMIT');
    return row;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function failJob(db, id, code, message) {
  db.prepare("UPDATE jobs SET state='failed', finished_at=?, error=?, results='[]', child_pid=NULL WHERE id=? AND state='running'")
    .run(now(), JSON.stringify({ code, message }), id);
}

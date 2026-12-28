import Database from 'better-sqlite3';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;
export interface Migration { id: string; sql: string }

export const coreMigrations: Migration[] = [{
  id: 'core-001',
  sql: `
    CREATE TABLE guild_settings (guild_id TEXT NOT NULL, module TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (guild_id, module)) WITHOUT ROWID;
    CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, guild_id TEXT, unique_key TEXT UNIQUE, payload TEXT NOT NULL, run_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX jobs_due ON jobs (run_at);
    CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX audit_guild ON audit (guild_id, id);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  `,
}, { id: 'core-002', sql: 'CREATE INDEX audit_age ON audit (created_at)' }];

export function openDatabase(file: string): Db {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** Applies each migration once, each in its own transaction. Ids are permanent. */
export function migrate(db: Db, migrations: readonly Migration[]): void {
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const seen = new Set<string>();
  for (const { id, sql } of migrations) {
    if (seen.has(id)) throw new Error(`Duplicate migration id ${id}`);
    seen.add(id);
    if (db.prepare('SELECT 1 FROM migrations WHERE id = ?').get(id)) continue;
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO migrations (id, applied_at) VALUES (?, ?)').run(id, Date.now());
    })();
  }
}

export async function backupDatabase(db: Db, dir: string, keep = 24): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `dtempire-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  await db.backup(file);
  const old = readdirSync(dir).filter((f) => /^dtempire-.*\.db$/.test(f)).sort().slice(0, -keep);
  for (const name of old) rmSync(path.join(dir, name), { force: true });
  return file;
}

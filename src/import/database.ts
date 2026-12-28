import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Db } from '../core/db.js';
import { ImportError } from './source.js';

const isBusy = (err: unknown): boolean => err instanceof Database.SqliteError && err.code.startsWith('SQLITE_BUSY');

/**
 * Opens the database for this process alone. A running bot keeps its connection open, which makes this fail,
 * and a bot started meanwhile can't get in. The lock comes from SQLite, so it works alike on Windows and Linux and can't be left behind.
 */
export function openExclusive(file: string): Db {
  const db = new Database(file, { timeout: 1_000 });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec('BEGIN EXCLUSIVE; COMMIT');
    return db;
  } catch (err) {
    db.close();
    if (isBusy(err)) throw new ImportError(`${file} is in use. Stop the bot, then run the import again.`);
    throw err;
  }
}

/** A throwaway copy for a dry run, so that not even a lock file appears next to the real database. */
export function openCopy(file: string): { db: Db; discard: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'dtempire-dry-run-'));
  const copy = path.join(dir, 'dtempire.db');
  const discard = () => rmSync(dir, { recursive: true, force: true });
  let db: Db | undefined;
  try {
    for (const suffix of ['', '-wal']) if (existsSync(file + suffix)) copyFileSync(file + suffix, copy + suffix);
    db = openExclusive(copy);
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new ImportError('The database changed while it was being copied. Stop the bot, then try again.');
    return { db, discard };
  } catch (err) {
    db?.close();
    discard();
    throw err;
  }
}

export function removeDatabase(file: string): void { for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true }); }
export function makeDir(dir: string): void { mkdirSync(dir, { recursive: true }); }

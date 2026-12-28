import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { backupDatabase, coreMigrations, migrate, type Db } from '../core/db.js';
import { modules } from '../modules/index.js';
import { ImportContext } from './context.js';
import { makeDir, openCopy, openExclusive, removeDatabase } from './database.js';
import { importEconomy } from './economy.js';
import { importEconomyGuilds } from './economyGuild.js';
import { importBirthdays, importGiveaways, importLevels, importPolls, importSuggestions } from './engagement.js';
import { importGuildConfigs } from './guildConfig.js';
import { reportLeftovers } from './leftovers.js';
import { importMutes, importTickets, importWarnings } from './moderation.js';
import { importReactionRoles, importStickies } from './posts.js';
import { importProtection } from './protection.js';
import { reconcile, sumsInV3 } from './reconcile.js';
import { Report, type ReportData } from './report.js';
import { saveSettings } from './saveSettings.js';
import { ImportError, jsonFiles, readSource, sourceHash, type Source } from './source.js';

export interface ImportOptions {
  from: string; dataDir: string; dryRun?: boolean; replace?: boolean; now?: number;
  /** For tests: runs after the rows are written and before the totals are compared. */
  beforeCheck?: (db: Db) => void;
}
export interface ImportResult { report: ReportData; reportFile?: string; backupDir?: string }

const kvKey = (hash: string): string => `import:legacy:${hash}`;
const STEPS: readonly ((ctx: ImportContext) => void)[] = [
  importEconomy, importEconomyGuilds, importLevels, importBirthdays, importGiveaways, importPolls, importSuggestions, importWarnings, importMutes, importTickets,
  importProtection, importReactionRoles, importStickies, importGuildConfigs, saveSettings, reportLeftovers,
];

function assertNew(db: Db, hash: string): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()) return;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(kvKey(hash)) as { value: string } | undefined;
  if (row) throw new ImportError(`This exact data was already imported on ${(JSON.parse(row.value) as { at: string }).at}. Nothing was changed. Use --replace only if the old data should overwrite what happened in v3 since then.`);
}

/** Migrations, rows, settings, checks and the "done" marker: all in one transaction. Always ends with commit or rollback. */
function write(db: Db, source: Source, report: Report, options: ImportOptions, now: number): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    migrate(db, [...coreMigrations, ...modules.flatMap((m) => m.migrations ?? [])]);
    const before = sumsInV3(db);
    const ctx = new ImportContext(db, source, report, now, options.replace ?? false);
    for (const step of STEPS) step(ctx);
    options.beforeCheck?.(db);
    const problems = reconcile(ctx, before);
    if (problems.length) throw new ImportError(`The import does not add up: ${problems.join('; ')}.`);
    if (sourceHash(source.dir) !== source.hash) throw new ImportError('The old files changed during the import. Stop the old bot, then try again.');
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(kvKey(source.hash), JSON.stringify({ at: new Date(now).toISOString(), replace: options.replace ?? false }));
    db.exec(options.dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

async function backUp(db: Db, source: Source, dir: string, hadDatabase: boolean): Promise<void> {
  makeDir(path.join(dir, 'old-files'));
  for (const name of jsonFiles(source.dir)) copyFileSync(path.join(source.dir, name), path.join(dir, 'old-files', name));
  if (hadDatabase) await backupDatabase(db, dir);
}

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** Thrown with the report of the failed run attached. */
export class FailedImport extends ImportError {
  constructor(message: string, readonly result: ImportResult, options: ErrorOptions) { super(message, options); }
}

export async function runImport(options: ImportOptions): Promise<ImportResult> {
  const now = options.now ?? Date.now();
  const source = readSource(options.from);
  const file = path.join(path.resolve(options.dataDir), 'dtempire.db');
  const report = new Report();
  const head = { startedAt: new Date(now).toISOString(), source: source.dir, hash: source.hash, replace: options.replace ?? false };
  return options.dryRun ? dryRun() : realRun();

  function dryRun(): ImportResult {
    const { db, discard } = openCopy(file);
    try {
      if (!options.replace) assertNew(db, source.hash);
      write(db, source, report, options, now);
      return { report: report.data({ ...head, status: 'dry-run' }) };
    } catch (err) { throw failed(err); } finally { db.close(); discard(); }
  }

  async function realRun(): Promise<ImportResult> {
    const hadDatabase = existsSync(file);
    makeDir(path.dirname(file));
    const db = openExclusive(file);
    let saved = false;
    let backupDir: string | undefined;
    try {
      if (!options.replace) assertNew(db, source.hash);
      backupDir = path.join(path.dirname(file), `legacy-backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}`);
      await backUp(db, source, backupDir, hadDatabase);
      write(db, source, report, options, now);
      saved = true;
    } catch (err) {
      throw failed(err, backupDir);
    } finally {
      db.close();
      if (!saved && !hadDatabase) removeDatabase(file);
    }
    return finish('imported', backupDir);
  }

  function finish(status: 'imported' | 'failed', backupDir: string, error?: string): ImportResult {
    const data = report.data({ ...head, status, ...(error !== undefined && { error }) });
    const reportFile = path.join(backupDir, 'import-report.json');
    // The data is already saved (or rolled back) here, so a full disk must not turn a success into a failure.
    try { writeFileSync(reportFile, JSON.stringify(data, null, 2)); } catch { return { report: data, backupDir }; }
    return { report: data, reportFile, backupDir };
  }
  function failed(err: unknown, backupDir?: string): Error {
    const message = describe(err);
    const result = backupDir && existsSync(backupDir) ? finish('failed', backupDir, message) : { report: report.data({ ...head, status: 'failed', error: message }) };
    return new FailedImport(message, result, { cause: err });
  }
}

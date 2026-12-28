import type { Db, Migration } from '../../core/db.js';

export const aiMigrations: Migration[] = [{
  id: 'ai-001',
  sql: 'CREATE TABLE ai_usage (guild_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (guild_id, day)) WITHOUT ROWID;',
}];

export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Counts one request if the server is still under its cap. A single statement, so parallel requests can't pass it. */
export function takeDaily(db: Db, guildId: string, limit: number, now = Date.now()): boolean {
  return db.prepare('INSERT INTO ai_usage (guild_id, day, count) VALUES (?, ?, 1) ON CONFLICT (guild_id, day) DO UPDATE SET count = count + 1 WHERE count < ?').run(guildId, dayOf(now), limit).changes === 1;
}
export function refundDaily(db: Db, guildId: string, now = Date.now()): void {
  db.prepare('UPDATE ai_usage SET count = count - 1 WHERE guild_id = ? AND day = ? AND count > 0').run(guildId, dayOf(now));
}
export function pruneUsage(db: Db, now = Date.now()): void {
  db.prepare('DELETE FROM ai_usage WHERE day < ?').run(dayOf(now - 7 * 86_400_000));
}

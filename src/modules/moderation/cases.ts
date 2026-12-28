import type { App } from '../../core/app.js';
import type { CaseRecord, CaseType, NewCase } from '../../core/services.js';
import { caseEmbed } from './embeds.js';
import { settingsFor } from './settings.js';

const DAY_MS = 86_400_000;
export const UNBAN_JOB = 'moderation.unban';
export const unbanKey = (guildId: string, userId: string): string => `${UNBAN_JOB}:${guildId}:${userId}`;

interface CaseRow { guild_id: string; number: number; type: CaseType; user_id: string; moderator_id: string; reason: string; duration_ms: number | null; expires_at: number | null; active: number; created_at: number }

/** Types that stay in force until something ends them. Every other case is a one-off event. */
const LASTING: ReadonlySet<CaseType> = new Set(['ban', 'timeout', 'warn']);
/** Recording the key ends any earlier active case of the value for that user. */
const ENDS: Partial<Record<CaseType, CaseType>> = { ban: 'ban', unban: 'ban', softban: 'ban', timeout: 'timeout', untimeout: 'timeout' };

/** Warnings created at or before this time have expired. */
function warningCutoff(app: App, guildId: string, now: number): number {
  const days = settingsFor(app, guildId).warnExpiryDays;
  return days > 0 ? now - days * DAY_MS : -1;
}

function toRecord(row: CaseRow, now: number, cutoff: number): CaseRecord {
  const expired = row.type === 'warn' ? row.created_at <= cutoff : row.type === 'timeout' && row.expires_at !== null && row.expires_at <= now;
  return {
    guildId: row.guild_id, number: row.number, type: row.type, userId: row.user_id, moderatorId: row.moderator_id, reason: row.reason,
    active: row.active === 1 && !expired, createdAt: row.created_at, ...(row.duration_ms !== null && { durationMs: row.duration_ms }),
  };
}

export function activeWarnings(app: App, guildId: string, userId: string, now = Date.now()): number {
  const row = app.db.prepare("SELECT COUNT(*) AS n FROM moderation_cases WHERE guild_id = ? AND user_id = ? AND type = 'warn' AND active = 1 AND created_at > ?")
    .get(guildId, userId, warningCutoff(app, guildId, now)) as { n: number };
  return row.n;
}

/** Ends the active case of one type, plus appeals that no longer have anything to undo. */
export function endActive(app: App, guildId: string, userId: string, type: CaseType): void {
  app.db.prepare("UPDATE moderation_appeals SET status = 'closed', decided_at = ? WHERE guild_id = ? AND user_id = ? AND status = 'open' AND case_number IN (SELECT number FROM moderation_cases WHERE guild_id = ? AND user_id = ? AND type = ? AND active = 1)")
    .run(Date.now(), guildId, userId, guildId, userId, type);
  app.db.prepare('UPDATE moderation_cases SET active = 0 WHERE guild_id = ? AND user_id = ? AND type = ? AND active = 1').run(guildId, userId, type);
}

/** Numbers and stores the case, ends what it replaces, and keeps the temporary-ban timer in step, all in one transaction. */
export function recordCase(app: App, input: NewCase, now = Date.now()): { record: CaseRecord; warnings: number } {
  const { guildId, type, userId, moderatorId, reason } = input;
  const durationMs = input.durationMs !== undefined && Number.isSafeInteger(input.durationMs) && input.durationMs > 0 ? input.durationMs : undefined;
  return app.db.transaction(() => {
    const { last_number: number } = app.db.prepare('INSERT INTO moderation_counters (guild_id, last_number) VALUES (?, 1) ON CONFLICT (guild_id) DO UPDATE SET last_number = last_number + 1 RETURNING last_number')
      .get(guildId) as { last_number: number };
    const ended = ENDS[type];
    if (ended) endActive(app, guildId, userId, ended);
    if (ended === 'ban') app.scheduler.cancel(unbanKey(guildId, userId));
    const active = LASTING.has(type);
    const expiresAt = durationMs === undefined ? null : now + durationMs;
    app.db.prepare('INSERT INTO moderation_cases (guild_id, number, type, user_id, moderator_id, reason, duration_ms, expires_at, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(guildId, number, type, userId, moderatorId, reason, durationMs ?? null, expiresAt, active ? 1 : 0, now);
    if (type === 'ban' && expiresAt !== null) app.scheduler.schedule(UNBAN_JOB, expiresAt, { userId, caseNumber: number, due: expiresAt }, { guildId, key: unbanKey(guildId, userId) });
    const record: CaseRecord = { guildId, number, type, userId, moderatorId, reason, active, createdAt: now, ...(durationMs !== undefined && { durationMs }) };
    return { record, warnings: activeWarnings(app, guildId, userId, now) };
  }).immediate();
}

/** Records the case and posts it to the moderation log. A log problem never undoes the case. */
export async function createCase(app: App, input: NewCase): Promise<{ record: CaseRecord; warnings: number }> {
  const result = recordCase(app, input);
  try {
    await app.services.tryGet('logs')?.send(input.guildId, 'moderation', caseEmbed(result.record));
  } catch (err) { app.log.warn({ err, guild: input.guildId }, 'could not post case to the log'); }
  return result;
}

export function getCase(app: App, guildId: string, number: number, now = Date.now()): CaseRecord | undefined {
  const row = app.db.prepare('SELECT * FROM moderation_cases WHERE guild_id = ? AND number = ?').get(guildId, number) as CaseRow | undefined;
  return row && toRecord(row, now, warningCutoff(app, guildId, now));
}

/** Newest first. `before` is a case number for paging. */
export function listCases(app: App, guildId: string, filter: { userId?: string; type?: CaseType; before?: number; limit?: number } = {}): CaseRecord[] {
  const rows = app.db.prepare('SELECT * FROM moderation_cases WHERE guild_id = @guildId AND (@userId IS NULL OR user_id = @userId) AND (@type IS NULL OR type = @type) AND (@before IS NULL OR number < @before) ORDER BY number DESC LIMIT @limit')
    .all({ guildId, userId: filter.userId ?? null, type: filter.type ?? null, before: filter.before ?? null, limit: Math.min(200, filter.limit ?? 50) }) as CaseRow[];
  const now = Date.now();
  const cutoff = warningCutoff(app, guildId, now);
  return rows.map((row) => toRecord(row, now, cutoff));
}

/** The ban or timeout currently in force for a user, if this bot recorded it. */
export function activePunishment(app: App, guildId: string, userId: string, type: 'ban' | 'timeout'): CaseRecord | undefined {
  return listCases(app, guildId, { userId, type, limit: 200 }).find((c) => c.active);
}

export function setReason(app: App, guildId: string, number: number, reason: string): boolean {
  return app.db.prepare('UPDATE moderation_cases SET reason = ? WHERE guild_id = ? AND number = ?').run(reason, guildId, number).changes > 0;
}

/** Deletes the record only: a running punishment and its timer stay. The number is never reused. */
export function deleteCase(app: App, guildId: string, number: number, actorId: string): boolean {
  return app.db.transaction(() => {
    if (app.db.prepare('DELETE FROM moderation_cases WHERE guild_id = ? AND number = ?').run(guildId, number).changes === 0) return false;
    app.db.prepare("UPDATE moderation_appeals SET status = 'closed', decided_at = ? WHERE guild_id = ? AND case_number = ? AND status = 'open'").run(Date.now(), guildId, number);
    app.db.prepare('INSERT INTO audit (guild_id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(guildId, actorId, 'moderation.case.delete', JSON.stringify({ number }), Date.now());
    return true;
  })();
}

export function removeWarning(app: App, guildId: string, number: number): boolean {
  return app.db.prepare("UPDATE moderation_cases SET active = 0 WHERE guild_id = ? AND number = ? AND type = 'warn' AND active = 1").run(guildId, number).changes > 0;
}
export function clearWarnings(app: App, guildId: string, userId: string): number {
  return app.db.prepare("UPDATE moderation_cases SET active = 0 WHERE guild_id = ? AND user_id = ? AND type = 'warn' AND active = 1").run(guildId, userId).changes;
}

/** Marks finished timeouts inactive so that stored data matches Discord. */
export function sweepTimeouts(app: App, now = Date.now()): number {
  return app.db.prepare("UPDATE moderation_cases SET active = 0 WHERE type = 'timeout' AND active = 1 AND expires_at <= ?").run(now).changes;
}

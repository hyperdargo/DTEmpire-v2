import type { Guild } from 'discord.js';
import type { App } from '../core/app.js';

const PAGE = 25;
const AUDIT_PAGE = 50;
const CASE_COLUMNS = ['guild_id', 'number', 'type', 'user_id', 'moderator_id', 'reason', 'active', 'created_at'] as const;
interface CaseRow { number: number; type: string; user_id: string; moderator_id: string; reason: string | null; active: number; created_at: number }
interface AuditRow { id: number; user_id: string; action: string; detail: string; created_at: number }

/** Names come from the bot's cache only: old entries must not trigger a burst of Discord requests. */
function nameOf(app: App, guild: Guild, userId: string): string {
  return guild.members.cache.get(userId)?.displayName ?? app.client.users.cache.get(userId)?.displayName ?? userId;
}

/** The moderation module owns this table, so its absence or a different shape means "no cases". */
function hasCases(app: App): boolean {
  const columns = new Set((app.db.pragma('table_info(moderation_cases)') as { name: string }[]).map((c) => c.name));
  return CASE_COLUMNS.every((name) => columns.has(name));
}

export function listCases(app: App, guild: Guild, before = Number.MAX_SAFE_INTEGER) {
  if (!hasCases(app)) return { cases: [], nextBefore: null };
  const rows = app.db.prepare('SELECT number, type, user_id, moderator_id, reason, active, created_at FROM moderation_cases WHERE guild_id = ? AND number < ? ORDER BY number DESC LIMIT ?')
    .all(guild.id, before, PAGE + 1) as CaseRow[];
  const page = rows.slice(0, PAGE);
  return {
    cases: page.map((r) => ({
      number: r.number, type: r.type, userId: r.user_id, userName: nameOf(app, guild, r.user_id), moderatorId: r.moderator_id, moderatorName: nameOf(app, guild, r.moderator_id),
      reason: r.reason ?? '', createdAt: r.created_at, active: !!r.active,
    })),
    nextBefore: rows.length > PAGE ? page.at(-1)!.number : null,
  };
}

export function listAudit(app: App, guild: Guild, before = Number.MAX_SAFE_INTEGER) {
  const rows = app.db.prepare('SELECT id, user_id, action, detail, created_at FROM audit WHERE guild_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(guild.id, before, AUDIT_PAGE + 1) as AuditRow[];
  const page = rows.slice(0, AUDIT_PAGE);
  return {
    entries: page.map((r) => ({ id: r.id, userId: r.user_id, userName: nameOf(app, guild, r.user_id), action: r.action, detail: readable(r.detail), createdAt: r.created_at })),
    nextBefore: rows.length > AUDIT_PAGE ? page.at(-1)!.id : null,
  };
}

/** Settings changes are stored as a JSON list of changed keys. */
function readable(detail: string): string {
  try {
    const value: unknown = JSON.parse(detail);
    return Array.isArray(value) ? value.join(', ') : detail;
  } catch { return detail; }
}

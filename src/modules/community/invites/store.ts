import type { Db } from '../../../core/db.js';
import type { Attribution, InviteKind } from './logic.js';

export interface InviteCounts { joins: number; left: number; fake: number; active: number }
export interface JoinRow { kind: InviteKind; code: string | null; inviterId: string | null; joinedAt: number; fake: boolean }

const COUNTS = 'COUNT(*) AS joins, COALESCE(SUM(left_at IS NOT NULL), 0) AS left, COALESCE(SUM(fake), 0) AS fake, COALESCE(SUM(fake = 0 AND left_at IS NULL), 0) AS active';

/** One row per member, so leaving and coming back never counts twice. */
export function recordJoin(db: Db, guildId: string, userId: string, source: Attribution, fake: boolean, joinedAt: number): void {
  db.prepare(`INSERT INTO community_invite_joins (guild_id, user_id, inviter_id, code, kind, fake, joined_at, left_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET inviter_id = excluded.inviter_id, code = excluded.code, kind = excluded.kind, fake = excluded.fake, joined_at = excluded.joined_at, left_at = NULL`)
    .run(guildId, userId, source.inviterId, source.code, source.kind, Number(fake), joinedAt);
}
export function recordLeave(db: Db, guildId: string, userId: string, leftAt: number): void {
  db.prepare('UPDATE community_invite_joins SET left_at = ? WHERE guild_id = ? AND user_id = ? AND left_at IS NULL').run(leftAt, guildId, userId);
}
export function joinOf(db: Db, guildId: string, userId: string): JoinRow | undefined {
  const row = db.prepare('SELECT kind, code, inviter_id, joined_at, fake FROM community_invite_joins WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as
    { kind: InviteKind; code: string | null; inviter_id: string | null; joined_at: number; fake: number } | undefined;
  return row && { kind: row.kind, code: row.code, inviterId: row.inviter_id, joinedAt: row.joined_at, fake: row.fake === 1 };
}
export function countsFor(db: Db, guildId: string, inviterId: string): InviteCounts {
  return db.prepare(`SELECT ${COUNTS} FROM community_invite_joins WHERE guild_id = ? AND inviter_id = ?`).get(guildId, inviterId) as InviteCounts;
}
export function leaderboard(db: Db, guildId: string, limit = 100): (InviteCounts & { inviterId: string })[] {
  return db.prepare(`SELECT inviter_id AS inviterId, ${COUNTS} FROM community_invite_joins WHERE guild_id = ? AND inviter_id IS NOT NULL GROUP BY inviter_id ORDER BY active DESC, joins DESC, inviter_id LIMIT ?`)
    .all(guildId, limit) as (InviteCounts & { inviterId: string })[];
}
export function resetInvites(db: Db, guildId: string, inviterId?: string): number {
  return inviterId
    ? db.prepare('DELETE FROM community_invite_joins WHERE guild_id = ? AND inviter_id = ?').run(guildId, inviterId).changes
    : db.prepare('DELETE FROM community_invite_joins WHERE guild_id = ?').run(guildId).changes;
}

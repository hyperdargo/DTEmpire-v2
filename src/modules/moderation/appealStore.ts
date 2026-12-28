import type { App } from '../../core/app.js';

export type AppealStatus = 'open' | 'processing' | 'accepted' | 'denied' | 'closed';
export interface Appeal { id: number; guildId: string; caseNumber: number; userId: string; body: string; status: AppealStatus; channelId: string | null; messageId: string | null; reviewerId: string | null; createdAt: number }
interface Row { id: number; guild_id: string; case_number: number; user_id: string; body: string; status: AppealStatus; channel_id: string | null; message_id: string | null; reviewer_id: string | null; created_at: number }

const toAppeal = (r: Row): Appeal => ({ id: r.id, guildId: r.guild_id, caseNumber: r.case_number, userId: r.user_id, body: r.body, status: r.status, channelId: r.channel_id, messageId: r.message_id, reviewerId: r.reviewer_id, createdAt: r.created_at });

export type AppealBlock = { reason: 'open' } | { reason: 'cooldown'; until: number };

/** Why this user can't appeal right now, or null. */
export function appealBlock(app: App, guildId: string, userId: string, caseNumber: number, cooldownMs: number, now = Date.now()): AppealBlock | null {
  if (app.db.prepare("SELECT 1 FROM moderation_appeals WHERE guild_id = ? AND case_number = ? AND status IN ('open', 'processing')").get(guildId, caseNumber)) return { reason: 'open' };
  const { last } = app.db.prepare('SELECT MAX(created_at) AS last FROM moderation_appeals WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as { last: number | null };
  return last !== null && last + cooldownMs > now ? { reason: 'cooldown', until: last + cooldownMs } : null;
}

/** Checks the limits again and stores the appeal in one transaction. */
export function openAppeal(app: App, input: { guildId: string; userId: string; caseNumber: number; body: string }, cooldownMs: number, now = Date.now()): { id: number } | AppealBlock {
  return app.db.transaction(() => {
    const block = appealBlock(app, input.guildId, input.userId, input.caseNumber, cooldownMs, now);
    if (block) return block;
    const result = app.db.prepare('INSERT INTO moderation_appeals (guild_id, case_number, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(input.guildId, input.caseNumber, input.userId, input.body, now);
    return { id: Number(result.lastInsertRowid) };
  }).immediate();
}

export function getAppeal(app: App, guildId: string, id: number): Appeal | undefined {
  const row = app.db.prepare('SELECT * FROM moderation_appeals WHERE guild_id = ? AND id = ?').get(guildId, id) as Row | undefined;
  return row && toAppeal(row);
}
export function openAppeals(app: App, guildId: string): Appeal[] {
  return (app.db.prepare("SELECT * FROM moderation_appeals WHERE guild_id = ? AND status = 'open' ORDER BY id LIMIT 200").all(guildId) as Row[]).map(toAppeal);
}
export function setAppealMessage(app: App, guildId: string, id: number, channelId: string, messageId: string): void {
  app.db.prepare('UPDATE moderation_appeals SET channel_id = ?, message_id = ? WHERE guild_id = ? AND id = ?').run(channelId, messageId, guildId, id);
}
/** For an appeal that never reached staff, so that it does not count towards the limit. */
export function discardAppeal(app: App, guildId: string, id: number): void {
  app.db.prepare('DELETE FROM moderation_appeals WHERE guild_id = ? AND id = ?').run(guildId, id);
}

/** open -> processing. Only one reviewer can win this. */
export function claimAppeal(app: App, guildId: string, id: number, reviewerId: string): boolean {
  return app.db.prepare("UPDATE moderation_appeals SET status = 'processing', reviewer_id = ? WHERE guild_id = ? AND id = ? AND status = 'open'").run(reviewerId, guildId, id).changes === 1;
}
/** processing -> open, when the punishment could not be undone. */
export function releaseAppeal(app: App, guildId: string, id: number): void {
  app.db.prepare("UPDATE moderation_appeals SET status = 'open', reviewer_id = NULL WHERE guild_id = ? AND id = ? AND status = 'processing'").run(guildId, id);
}
export function finishAppeal(app: App, guildId: string, id: number, status: 'accepted' | 'denied' | 'closed'): void {
  app.db.prepare("UPDATE moderation_appeals SET status = ?, decided_at = ? WHERE guild_id = ? AND id = ? AND status = 'processing'").run(status, Date.now(), guildId, id);
}
/** After a crash mid-decision the appeal goes back to staff; undoing twice is harmless. */
export function recoverAppeals(app: App): void {
  app.db.prepare("UPDATE moderation_appeals SET status = 'open', reviewer_id = NULL WHERE status = 'processing'").run();
}

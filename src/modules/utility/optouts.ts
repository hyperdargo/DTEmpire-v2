import type { App } from '../../core/app.js';

export type OptOutKind = 'snipe' | 'dm';

/** `guildId` "*" covers every server. */
export function isOptedOut(app: App, userId: string, kind: OptOutKind, guildId: string): boolean {
  return !!app.db.prepare("SELECT 1 FROM utility_optouts WHERE user_id = ? AND kind = ? AND guild_id IN ('*', ?)").get(userId, kind, guildId);
}
export function setOptOut(app: App, userId: string, kind: OptOutKind, out: boolean, guildId = '*'): void {
  if (out) app.db.prepare('INSERT OR IGNORE INTO utility_optouts (user_id, kind, guild_id) VALUES (?, ?, ?)').run(userId, kind, guildId);
  else app.db.prepare('DELETE FROM utility_optouts WHERE user_id = ? AND kind = ? AND guild_id = ?').run(userId, kind, guildId);
}

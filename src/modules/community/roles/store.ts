import type { Db } from '../../../core/db.js';
import type { Panel, PanelMode, PanelRole, PanelStyle } from './logic.js';

interface Row { id: number; guild_id: string; channel_id: string; message_id: string; style: PanelStyle; mode: PanelMode; title: string; description: string }
export type NewPanel = Omit<Panel, 'id' | 'roles'> & { createdBy: string };

function hydrate(db: Db, row: Row | undefined): Panel | undefined {
  if (!row) return undefined;
  const roles = db.prepare('SELECT role_id AS roleId, emoji, label FROM community_rr_roles WHERE panel_id = ? ORDER BY position, role_id').all(row.id) as PanelRole[];
  return { id: row.id, guildId: row.guild_id, channelId: row.channel_id, messageId: row.message_id, style: row.style, mode: row.mode, title: row.title, description: row.description, roles };
}

export function createPanel(db: Db, panel: NewPanel): number {
  return Number(db.prepare('INSERT INTO community_rr_panels (guild_id, channel_id, message_id, style, mode, title, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(panel.guildId, panel.channelId, panel.messageId, panel.style, panel.mode, panel.title, panel.description, panel.createdBy, Date.now()).lastInsertRowid);
}
export const panelById = (db: Db, guildId: string, id: number): Panel | undefined => hydrate(db, db.prepare('SELECT * FROM community_rr_panels WHERE guild_id = ? AND id = ?').get(guildId, id) as Row | undefined);
export const panelByMessage = (db: Db, guildId: string, messageId: string): Panel | undefined => hydrate(db, db.prepare('SELECT * FROM community_rr_panels WHERE guild_id = ? AND message_id = ?').get(guildId, messageId) as Row | undefined);
export const panelsOf = (db: Db, guildId: string): Panel[] => (db.prepare('SELECT * FROM community_rr_panels WHERE guild_id = ? ORDER BY id').all(guildId) as Row[]).map((row) => hydrate(db, row)!);

export function putPanelRole(db: Db, panelId: number, role: PanelRole): void {
  db.prepare(`INSERT INTO community_rr_roles (panel_id, role_id, emoji, label, position) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM community_rr_roles WHERE panel_id = ?))
    ON CONFLICT (panel_id, role_id) DO UPDATE SET emoji = excluded.emoji, label = excluded.label`).run(panelId, role.roleId, role.emoji, role.label, panelId);
}
export const dropPanelRole = (db: Db, panelId: number, roleId: string): boolean => db.prepare('DELETE FROM community_rr_roles WHERE panel_id = ? AND role_id = ?').run(panelId, roleId).changes > 0;
export const deletePanel = (db: Db, guildId: string, id: number): boolean => db.prepare('DELETE FROM community_rr_panels WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
export const deletePanelsByMessages = (db: Db, guildId: string, messageIds: readonly string[]): void => {
  const statement = db.prepare('DELETE FROM community_rr_panels WHERE guild_id = ? AND message_id = ?');
  db.transaction(() => { for (const id of messageIds) statement.run(guildId, id); })();
};
export const deletePanelsInChannel = (db: Db, guildId: string, channelId: string): void => { db.prepare('DELETE FROM community_rr_panels WHERE guild_id = ? AND channel_id = ?').run(guildId, channelId); };

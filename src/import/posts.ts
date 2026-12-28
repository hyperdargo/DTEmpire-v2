import { parseEmoji } from '../modules/community/roles/logic.js';
import type { ImportContext } from './context.js';
import { BAD_ID, KEPT, skip } from './report.js';
import { NOBODY } from './saveSettings.js';
import { id, list, past, rec, text, type Rec } from './values.js';

const MAX_PANEL_ROLES = 25;

export function importReactionRoles(ctx: ImportContext): void {
  const known = ctx.db.prepare('SELECT 1 FROM community_rr_panels WHERE message_id = ?');
  const add = ctx.db.prepare("INSERT INTO community_rr_panels (guild_id, channel_id, message_id, style, mode, title, description, created_by, created_at) VALUES (?, ?, ?, 'buttons', 'toggle', ?, ?, ?, ?)");
  const addRole = ctx.db.prepare('INSERT INTO community_rr_roles (panel_id, role_id, emoji, label, position) VALUES (?, ?, ?, ?, ?)');
  ctx.each('reaction role panels', Object.entries(rec(ctx.source.database.reactionRoles)), (key, r) => {
    const guildId = id(r.guildId), channelId = id(r.channelId), messageId = id(r.messageId);
    if (!guildId || !channelId || !messageId) return skip(BAD_ID);
    if (known.get(messageId)) return skip(KEPT);
    const roles = new Map(list(r.roles).map(rec).filter((role) => id(role.roleId)).map((role) => [id(role.roleId)!, role]));
    ctx.report.notImported('reaction roles that are repeated or have no valid id', key, list(r.roles).length - roles.size);
    if (!roles.size) return skip('no valid roles');
    const panelId = add.run(guildId, channelId, messageId, text(r.title, 256) ?? '', text(r.description, 4_000) ?? '', id(r.createdBy) ?? NOBODY, past(r.createdAt, ctx.now)).lastInsertRowid;
    [...roles].slice(0, MAX_PANEL_ROLES).forEach(([roleId, role], i) => addRole.run(panelId, roleId, parseEmoji(text(role.emoji, 60) ?? '')?.text ?? null, text(role.roleName, 80) ?? '', i));
    ctx.report.notImported(`reaction roles above the limit of ${MAX_PANEL_ROLES}`, key, Math.max(0, roles.size - MAX_PANEL_ROLES));
    ctx.report.review('Reaction role panel: buttons on the old message no longer work. Post the panel again, and check its roles have no moderation permissions', `${guildId}: message ${messageId}, roles ${[...roles.keys()].join(' ')}`);
    return undefined;
  });
}

function stickyText(r: Rec): { title: string | null; content: string | null; reduced: boolean } {
  const plain = text(r.content, 4_000);
  if (!r.embedData) return { title: null, content: plain, reduced: false };
  let data: Rec;
  try { data = rec(typeof r.embedData === 'string' ? JSON.parse(r.embedData) : r.embedData); } catch { return { title: null, content: plain, reduced: true }; }
  const fields = list(data.fields).map(rec).map((f) => [text(f.name, 256), text(f.value, 1_024)].filter(Boolean).join('\n')).filter(Boolean);
  const content = [text(data.description, 4_000), ...fields].filter(Boolean).join('\n\n').slice(0, 4_000);
  const title = text(data.title, 200);
  const extras = Object.keys(data).some((k) => !['title', 'description', 'color'].includes(k));
  return { title, content: content || plain || title, reduced: extras };
}

export function importStickies(ctx: ImportContext): void {
  const add = ctx.db.prepare('INSERT INTO utility_stickies (channel_id, guild_id, title, content, last_message_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ctx.each('sticky messages', Object.entries(rec(ctx.source.database.stickyMessages)), (key, r) => {
    const channelId = id(key) ?? id(r.channelId), guildId = id(r.guildId);
    if (!channelId || !guildId) return skip(BAD_ID);
    const { title, content, reduced } = stickyText(r);
    if (!content) return skip('no text');
    const out = ctx.claim('utility_stickies', { channel_id: channelId });
    if (out) return out;
    add.run(channelId, guildId, title, content, id(r.lastMessageId), NOBODY, past(r.createdAt, ctx.now));
    if (reduced) ctx.report.review('Sticky embed imported as title and text only, without pictures, links or author', `${guildId}: channel ${channelId}`);
    return undefined;
  });
}

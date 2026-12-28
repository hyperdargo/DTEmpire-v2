import { PermissionFlagsBits, type Guild, type GuildMember, type Role } from 'discord.js';
import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole } from '../../../core/permissions.js';
import { botCanManageRole } from '../guards.js';
import { audit } from '../storage.js';
import { isDangerous } from './logic.js';

const UNKNOWN_MEMBER = 10007;
interface BotRole { id: string; permissions: string }
export interface QuarantineRow { id: number; guild_id: string; user_id: string; roles: string; bot_roles: string; reason: string; created_at: number }
export interface QuarantineResult {
  /** "clear": no dangerous power is left. "partial"/"failed": some is, see `problem`. */
  status: 'clear' | 'partial' | 'failed' | 'gone';
  removed: string[];
  problem?: string;
}

export function activeQuarantine(app: App, guildId: string, userId: string): QuarantineRow | undefined {
  return app.db.prepare('SELECT * FROM protection_quarantine WHERE guild_id = ? AND user_id = ? AND restored_at IS NULL').get(guildId, userId) as QuarantineRow | undefined;
}
export function listQuarantined(app: App, guildId: string): QuarantineRow[] {
  return app.db.prepare('SELECT * FROM protection_quarantine WHERE guild_id = ? AND restored_at IS NULL ORDER BY created_at DESC LIMIT 25').all(guildId) as QuarantineRow[];
}

/** Saved before anything is removed, so a crash halfway can still be undone. Merges with an open record. */
function save(app: App, member: GuildMember, roles: string[], botRoles: BotRole[], reason: string): void {
  app.db.transaction(() => {
    const open = activeQuarantine(app, member.guild.id, member.id);
    if (!open) {
      app.db.prepare('INSERT INTO protection_quarantine (guild_id, user_id, roles, bot_roles, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(member.guild.id, member.id, JSON.stringify(roles), JSON.stringify(botRoles), reason, Date.now());
      return;
    }
    const allRoles = [...new Set([...(JSON.parse(open.roles) as string[]), ...roles])];
    const known = JSON.parse(open.bot_roles) as BotRole[];
    const allBotRoles = [...known, ...botRoles.filter((r) => !known.some((k) => k.id === r.id))];
    app.db.prepare('UPDATE protection_quarantine SET roles = ?, bot_roles = ? WHERE id = ? AND guild_id = ?').run(JSON.stringify(allRoles), JSON.stringify(allBotRoles), open.id, member.guild.id);
  })();
}

/** A bot's own integration role can't be taken away, but its permissions can be emptied. */
function ownBotRoles(member: GuildMember): Role[] {
  const me = member.guild.members.me;
  if (!member.user.bot || !me) return [];
  return [...member.roles.cache.values()].filter((r) => r.managed && r.tags?.botId === member.id && r.permissions.bitfield !== 0n && r.comparePositionTo(me.roles.highest) < 0);
}

/** null: they left. undefined: Discord did not answer and nothing is cached. */
async function findMember(app: App, guild: Guild, userId: string): Promise<GuildMember | null | undefined> {
  try { return await guild.members.fetch({ user: userId, force: true }); } catch (err) {
    if ((err as { code?: unknown } | null)?.code === UNKNOWN_MEMBER) return null;
    app.log.warn({ err, guild: guild.id }, 'quarantine could not look up a member');
    return guild.members.cache.get(userId);
  }
}

export async function quarantine(app: App, guild: Guild, userId: string, reason: string): Promise<QuarantineResult> {
  const me = guild.members.me;
  if (userId === guild.ownerId || userId === me?.id) return { status: 'failed', removed: [], problem: 'I never act on the owner or on myself.' };
  const member = await findMember(app, guild, userId);
  if (member === null) return { status: 'gone', removed: [] };
  if (!member) return { status: 'failed', removed: [], problem: 'Discord did not answer when I tried to look them up, so they may still be here.' };
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) return { status: 'failed', removed: [], problem: 'I need the Manage Roles permission.' };

  const all = [...member.roles.cache.values()].filter((r) => r.id !== guild.id);
  const strip = all.filter((r) => botCanManageRole(guild, r));
  const neutralise = ownBotRoles(member);
  if (strip.length || neutralise.length) save(app, member, strip.map((r) => r.id), neutralise.map((r) => ({ id: r.id, permissions: r.permissions.bitfield.toString() })), reason);

  const removed: Role[] = [];
  if (strip.length) {
    const keep = all.filter((r) => !strip.includes(r)).map((r) => r.id);
    try { await member.roles.set(keep, reason); removed.push(...strip); } catch (err) { app.log.warn({ err, guild: guild.id }, 'quarantine could not remove roles'); }
  }
  for (const role of neutralise) {
    try { await role.setPermissions(0n, reason); removed.push(role); } catch (err) { app.log.warn({ err, guild: guild.id }, 'quarantine could not empty a bot role'); }
  }
  const left = [...all.filter((r) => !removed.includes(r)), guild.roles.everyone].filter((r) => isDangerous(r.permissions.bitfield));
  const names = removed.map((r) => r.name);
  if (!left.length) return { status: 'clear', removed: names };
  return { status: names.length ? 'partial' : 'failed', removed: names, problem: `They still have dangerous permissions through ${left.map((r) => `"${r.name}"`).join(', ')}. My role must be above those roles for me to remove them.` };
}

/** Gives saved roles back. The caller has already checked that `owner` is the server owner. */
export async function restore(app: App, owner: GuildMember, userId: string): Promise<{ restored: string[]; skipped: number }> {
  const { guild } = owner;
  const row = activeQuarantine(app, guild.id, userId);
  if (!row) throw new UserError('That user is not in quarantine.');
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) throw new UserError('That user is not in this server, so I can\'t give roles back. Their roles stay saved.');
  const saved = JSON.parse(row.roles) as string[];
  const botRoles = JSON.parse(row.bot_roles) as BotRole[];
  const roles = saved.map((id) => guild.roles.cache.get(id)).filter((r): r is Role => {
    if (!r) return false;
    try { assertCanManageRole(owner, r); return true; } catch { return false; }
  });
  const claim = app.db.prepare('UPDATE protection_quarantine SET restored_at = ?, restored_by = ? WHERE id = ? AND guild_id = ? AND restored_at IS NULL').run(Date.now(), owner.id, row.id, guild.id);
  if (!claim.changes) throw new UserError('Someone is already restoring that user.');
  const names = roles.map((r) => r.name);
  try {
    if (roles.length) await member.roles.add(roles, `Quarantine lifted by ${owner.user.username}`);
    for (const { id, permissions } of botRoles) {
      const role = guild.roles.cache.get(id);
      if (role) { await role.setPermissions(BigInt(permissions), 'Quarantine lifted'); names.push(role.name); }
    }
  } catch (err) {
    app.db.prepare('UPDATE protection_quarantine SET restored_at = NULL, restored_by = NULL WHERE id = ? AND guild_id = ?').run(row.id, guild.id);
    throw err;
  }
  audit(app.db, guild.id, owner.id, 'quarantine.restore', userId);
  return { restored: names, skipped: saved.length + botRoles.length - names.length };
}

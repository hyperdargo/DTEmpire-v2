import type { GuildMember, PermissionResolvable } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import type { SettingsDef } from '../../core/settings.js';

/** Server-wide permissions; the owner and administrators always pass. */
export function assertHas(member: GuildMember, needed: PermissionResolvable, action: string): void {
  const missing = member.permissions.missing(needed);
  if (missing.length) throw new UserError(`You need ${permissionNames(missing)} to ${action}.`);
}

/** Saves for the member running a command, after the same check the dashboard makes. */
export function saveAs<T extends object>(app: App, member: GuildMember, def: SettingsDef<T>, patch: Partial<T>): Readonly<T> {
  assertMaySave(app, member, def, patch);
  return app.settings.update(member.guild.id, def, patch, member.id);
}
export function assertMaySave<T extends object>(app: App, member: GuildMember, def: SettingsDef<T>, patch: Partial<T>): void {
  const previous = app.settings.get(member.guild.id, def);
  const next = { ...previous, ...patch };
  const changed = (Object.keys(patch) as (keyof T & string)[]).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(previous[key]));
  if (changed.length) def.authorize?.(member, next, previous, changed);
}

/** A role that anyone may mention needs nothing; other roles need the right to mention them. */
export function assertMayPing(member: GuildMember, roleId: string): void {
  if (roleId && !member.guild.roles.cache.get(roleId)?.mentionable) assertHas(member, 'MentionEveryone', 'have me ping that role');
}

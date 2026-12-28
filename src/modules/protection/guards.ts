import type { Guild, GuildMember, PermissionResolvable, Role } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { assertCanManageRole, assertCanModerate, permissionNames } from '../../core/permissions.js';

type Ability = 'moderatable' | 'kickable' | 'bannable';

/** Whether the bot itself may act on this member: hierarchy, owner and its own permissions. */
export function botCan(member: GuildMember, ability: Ability): boolean {
  const me = member.guild.members.me;
  if (!me) return false;
  try { assertCanModerate(me, member); } catch { return false; }
  return member[ability];
}

export function botCanManageRole(guild: Guild, role: Role): boolean {
  const me = guild.members.me;
  if (!me) return false;
  try { assertCanManageRole(me, role); return true; } catch { return false; }
}

/** Server-wide permission behind a setting. Administrators and the owner always have it. */
export function requirePower(actor: GuildMember, needed: PermissionResolvable, what: string): void {
  if (actor.id === actor.guild.ownerId || actor.permissions.has(needed)) return;
  throw new UserError(`You can't set up \`${what}\`, because you are not allowed to do that yourself: you need ${permissionNames(needed)}.`);
}

export function requireServerOwner(guild: Guild, userId: string): void {
  if (guild.ownerId !== userId) throw new UserError('Only the server owner can do this. That way a stolen moderator account can\'t switch anti-nuke off.');
}

/** " I still need X" for a reply that turns something on, or an empty string. */
export function missingNote(guild: Guild, needed: readonly PermissionResolvable[]): string {
  const missing = guild.members.me?.permissions.missing(needed as PermissionResolvable[]) ?? [];
  return missing.length ? `\nIt can't work fully yet: I need ${permissionNames(missing)}.` : '';
}

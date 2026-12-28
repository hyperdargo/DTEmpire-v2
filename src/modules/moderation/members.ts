import type { Guild, GuildMember, PermissionResolvable, User } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { assertCanModerate, permissionNames } from '../../core/permissions.js';
import { settingsFor } from './settings.js';

export const CODES = { unknownChannel: 10003, unknownMessage: 10008, unknownMember: 10007, unknownUser: 10013, unknownBan: 10026, missingAccess: 50001, missingPermissions: 50013 } as const;
export const NO_REASON = 'No reason given';

export function hasCode(err: unknown, ...codes: number[]): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && codes.includes(err.code as number);
}

/** null only when Discord says the user is not a member. Any other failure stops the action, so a hiccup can't skip the hierarchy check. */
export async function fetchMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch(userId);
  } catch (err) {
    if (hasCode(err, CODES.unknownMember, CODES.unknownUser)) return null;
    throw new UserError('Discord did not answer when I looked that member up. Try again in a moment.');
  }
}

/** The member behind a user option after the hierarchy check, or null when they are not in the server. */
export async function resolveTarget(ctx: Ctx, user: User, action: string): Promise<GuildMember | null> {
  if (user.id === ctx.user.id) throw new UserError(`You can't ${action} yourself.`);
  const member = await fetchMember(ctx.guild, user.id);
  if (member) assertCanModerate(ctx.member, member, action);
  return member;
}
export async function requireTarget(ctx: Ctx, user: User, action: string): Promise<GuildMember> {
  const member = await resolveTarget(ctx, user, action);
  if (!member) throw new UserError('That user is not in this server.');
  return member;
}

/** Server-wide permission check. Channel overwrites can grant Manage Roles in one channel only, which must not count here. */
export function requireGuildPermission(member: GuildMember, permission: PermissionResolvable): void {
  if (!member.permissions.has(permission)) throw new UserError(`You need ${permissionNames(permission)} in this server to use this.`);
}
export function requireBotGuildPermission(guild: Guild, permission: PermissionResolvable): void {
  if (!guild.members.me?.permissions.has(permission)) throw new UserError(`I need ${permissionNames(permission)} to do that.`);
}

export function readReason(app: App, guildId: string, args: Args): string {
  const reason = args.str('reason')?.trim();
  if (reason) return reason;
  if (settingsFor(app, guildId).requireReason) throw new UserError('This server requires a reason. Add one and try again.');
  return NO_REASON;
}

const busy = new Set<string>();
/** Two moderators acting on the same user or channel at once: the second is told to wait instead of doubling the punishment. */
export async function withTarget<T>(guildId: string, targetId: string, work: () => Promise<T>): Promise<T> {
  const key = `${guildId}:${targetId}`;
  if (busy.has(key)) throw new UserError('Someone else is already doing that. Check the result first.');
  busy.add(key);
  try { return await work(); } finally { busy.delete(key); }
}

import { PermissionFlagsBits, PermissionsBitField, type GuildChannelResolvable, type GuildMember, type PermissionResolvable, type PermissionsString, type Role } from 'discord.js';
import { UserError } from './errors.js';

/** Permissions that must never be handed out automatically or self-assigned. */
const PRIVILEGED = [
  'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'ManageMessages', 'ManageThreads', 'ManageNicknames', 'ManageGuildExpressions', 'ManageEvents',
  'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone', 'ViewAuditLog', 'MuteMembers', 'DeafenMembers', 'MoveMembers',
] as const satisfies readonly (keyof typeof PermissionFlagsBits)[];

export function isPrivilegedRole(role: Pick<Role, 'permissions'>): boolean {
  return PRIVILEGED.some((name) => role.permissions.has(PermissionFlagsBits[name], false));
}

/** A channel overwrite can grant these inside one channel; server-wide commands must not accept that. */
const SERVER_WIDE = ['ManageRoles', 'ManageChannels', 'ManageWebhooks', 'ManageEvents', 'MuteMembers', 'DeafenMembers', 'MoveMembers'] as const satisfies readonly (keyof typeof PermissionFlagsBits)[];

/** Permissions the member lacks for a command run in `channel`. */
export function missingPermissions(member: GuildMember, channel: GuildChannelResolvable, needed: PermissionResolvable): PermissionsString[] {
  const wanted = new PermissionsBitField(needed);
  const serverWide = SERVER_WIDE.filter((name) => wanted.has(PermissionFlagsBits[name], false));
  return [...new Set([...member.permissionsIn(channel).missing(wanted), ...member.permissions.missing(serverWide)])];
}

export function permissionNames(permissions: PermissionResolvable): string {
  return new PermissionsBitField(permissions).toArray().map((p) => `**${p.replace(/([a-z])([A-Z])/g, '$1 $2')}**`).join(', ');
}

function me(actor: GuildMember): GuildMember {
  const self = actor.guild.members.me;
  if (!self) throw new UserError('I am still starting up. Try again in a moment.');
  return self;
}

/** Guards every action against a member: self, bot, owner, and both role hierarchies. */
export function assertCanModerate(actor: GuildMember, target: GuildMember, action = 'do that to'): void {
  const self = me(actor);
  if (target.id === actor.id) throw new UserError(`You can't ${action} yourself.`);
  if (target.id === self.id) throw new UserError(`I can't ${action} myself.`);
  if (target.id === actor.guild.ownerId) throw new UserError(`Nobody can ${action} the server owner.`);
  if (actor.id !== actor.guild.ownerId && target.roles.highest.comparePositionTo(actor.roles.highest) >= 0) throw new UserError(`You can't ${action} someone whose top role is equal to or above yours.`);
  if (target.roles.highest.comparePositionTo(self.roles.highest) >= 0) throw new UserError(`I can't ${action} them: move my role above their top role first.`);
}

/** Guards every role grant or removal, including roles saved in settings for later use. */
export function assertCanManageRole(actor: GuildMember, role: Role): void {
  const self = me(actor);
  if (role.id === role.guild.id) throw new UserError('That is the @everyone role.');
  if (role.managed) throw new UserError('That role is managed by an integration and can\'t be assigned.');
  if (actor.id !== actor.guild.ownerId && role.comparePositionTo(actor.roles.highest) >= 0) throw new UserError('You can only manage roles below your own top role.');
  if (role.comparePositionTo(self.roles.highest) >= 0) throw new UserError('I can\'t manage that role: move my role above it first.');
}

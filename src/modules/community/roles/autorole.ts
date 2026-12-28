import { DiscordAPIError, PermissionFlagsBits as P, RESTJSONErrorCodes, type GuildMember, type PartialGuildMember } from 'discord.js';
import type { App } from '../../../core/app.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole, isPrivilegedRole } from '../../../core/permissions.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { saveAs } from '../save.js';
import { autoroleSettings } from './autoroleSettings.js';
import { roleProblem } from './roleState.js';

const PENDING_TTL = 30 * 86_400_000;

export async function grantAutoroles(app: App, member: GuildMember): Promise<void> {
  const settings = app.settings.get(member.guild.id, autoroleSettings);
  const wanted = member.user.bot ? settings.botRoles : settings.memberRoles;
  const usable = wanted.filter((id) => !member.roles.cache.has(id) && !roleProblem(member.guild.roles.cache.get(id)));
  if (!usable.length) return;
  try { await member.roles.add(usable, 'Automatic role'); } catch (err) {
    // Some people leave again within the same second.
    if (!(err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownMember)) throw err;
  }
}

/** Roles would skip Discord's rules screen, so members who still have to pass it are remembered. */
export async function autoroleOnJoin(app: App, member: GuildMember): Promise<void> {
  if (!member.pending || member.user.bot) return grantAutoroles(app, member);
  if (!app.settings.get(member.guild.id, autoroleSettings).memberRoles.length) return;
  app.db.prepare('INSERT INTO community_pending_roles (guild_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET created_at = excluded.created_at').run(member.guild.id, member.id, Date.now());
}

export async function autoroleOnUpdate(app: App, member: GuildMember): Promise<void> {
  if (!member.pending && forgetPending(app, member)) await grantAutoroles(app, member);
}

export function forgetPending(app: App, member: Pick<GuildMember | PartialGuildMember, 'id' | 'guild'>): boolean {
  return app.db.prepare('DELETE FROM community_pending_roles WHERE guild_id = ? AND user_id = ?').run(member.guild.id, member.id).changes > 0;
}

/** Catches members who accepted the rules while the bot was offline. */
export async function sweepPending(app: App): Promise<void> {
  app.db.prepare('DELETE FROM community_pending_roles WHERE created_at < ?').run(Date.now() - PENDING_TTL);
  const rows = app.db.prepare('SELECT guild_id, user_id FROM community_pending_roles').all() as { guild_id: string; user_id: string }[];
  for (const row of rows) {
    const member = await app.client.guilds.cache.get(row.guild_id)?.members.fetch(row.user_id).catch(() => null);
    if (member) await autoroleOnUpdate(app, member).catch((err: unknown) => app.log.warn({ err, guild: row.guild_id }, 'automatic role failed'));
  }
}

const target = (args: Args): 'memberRoles' | 'botRoles' => (args.str('for') === 'bots' ? 'botRoles' : 'memberRoles');
/** Saved ids whose role still exists, so deleted roles disappear on the next change. */
const savedRoles = (ctx: Ctx, key: 'memberRoles' | 'botRoles') => ctx.app.settings.get(ctx.guild.id, autoroleSettings)[key].filter((id) => ctx.guild.roles.cache.has(id));
const labels = { memberRoles: 'members', botRoles: 'bots' } as const;

function add(ctx: Ctx, args: Args): Promise<unknown> {
  const role = args.roleReq('role'), key = target(args);
  assertCanManageRole(ctx.member, role);
  if (isPrivilegedRole(role)) throw new UserError('That role has moderation permissions, so it can\'t be given automatically.');
  const current = savedRoles(ctx, key);
  if (current.includes(role.id)) throw new UserError(`New ${labels[key]} already get that role.`);
  saveAs(ctx.app, ctx.member, autoroleSettings, { [key]: [...current, role.id] });
  return ctx.success(`New ${labels[key]} will get <@&${role.id}>.`);
}

function remove(ctx: Ctx, args: Args): Promise<unknown> {
  const role = args.roleReq('role'), key = target(args);
  assertCanManageRole(ctx.member, role);
  const current = savedRoles(ctx, key);
  if (!current.includes(role.id)) throw new UserError(`New ${labels[key]} don't get that role.`);
  saveAs(ctx.app, ctx.member, autoroleSettings, { [key]: current.filter((id) => id !== role.id) });
  return ctx.success(`New ${labels[key]} no longer get <@&${role.id}>.`);
}

function list(ctx: Ctx): Promise<unknown> {
  const settings = ctx.app.settings.get(ctx.guild.id, autoroleSettings);
  const show = (ids: readonly string[]) => ids.map((id) => { const problem = roleProblem(ctx.guild.roles.cache.get(id)); return problem ? `<@&${id}> (skipped: ${problem})` : `<@&${id}>`; }).join('\n').slice(0, 1_000) || 'None';
  return ctx.reply(embed('Automatic roles').addFields({ name: 'Members', value: show(settings.memberRoles) }, { name: 'Bots', value: show(settings.botRoles) }));
}

function clear(ctx: Ctx): Promise<unknown> {
  saveAs(ctx.app, ctx.member, autoroleSettings, { memberRoles: [], botRoles: [] });
  return ctx.success('No roles are given automatically any more.');
}

const options: OptionDef[] = [
  { name: 'role', description: 'The role', type: 'role', required: true },
  { name: 'for', description: 'New members (default) or new bots', type: 'string', choices: [{ name: 'Members', value: 'members' }, { name: 'Bots', value: 'bots' }] },
];
export const autoroleCommand: CommandDef = {
  name: 'autorole', description: 'Give roles automatically to people or bots that join', category: 'community',
  userPermissions: [P.ManageRoles], botPermissions: [P.ManageRoles], defaultSubcommand: 'list',
  subcommands: [
    { name: 'list', description: 'Show the automatic roles', aliases: ['view'], execute: list },
    { name: 'add', description: 'Give a role to everyone who joins', aliases: ['set'], options, execute: add },
    { name: 'remove', description: 'Stop giving a role', options, execute: remove },
    { name: 'clear', description: 'Stop giving all automatic roles', aliases: ['disable', 'off'], execute: clear },
  ],
};

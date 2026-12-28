import type { GuildMember, Role, User } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole } from '../../../core/permissions.js';
import { truncate } from '../../../core/text.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { auditReason } from '../actions.js';
import { nameOf } from '../embeds.js';
import { fetchMember, requireBotGuildPermission, requireGuildPermission } from '../members.js';
import { actionOf, CATEGORY, countForGuard } from './shared.js';

type Mode = 'add' | 'remove';
const EXTRA_ROLES = ['role2', 'role3'] as const;
const EXTRA_USERS = ['user2', 'user3', 'user4', 'user5'] as const;

function readRoles(ctx: Ctx, args: Args): Role[] {
  const roles = [args.roleReq('role'), ...EXTRA_ROLES.map((name) => args.role(name))].filter((r): r is Role => !!r);
  const unique = [...new Map(roles.map((r) => [r.id, r])).values()];
  for (const role of unique) assertCanManageRole(ctx.member, role);
  return unique;
}
function readUsers(args: Args): User[] {
  const users = [args.userReq('user'), ...EXTRA_USERS.map((name) => args.user(name))].filter((u): u is User => !!u);
  return [...new Map(users.map((u) => [u.id, u])).values()];
}

/** One line per member. A failure for one member does not stop the rest. */
async function applyTo(ctx: Ctx, mode: Mode, user: User, member: GuildMember | null, roles: readonly Role[], reason: string): Promise<{ line: string; changed: boolean }> {
  if (!member) return { line: `${nameOf(user)}: not in this server`, changed: false };
  const due = roles.filter((role) => member.roles.cache.has(role.id) === (mode === 'remove'));
  if (!due.length) return { line: `${nameOf(user)}: ${mode === 'add' ? 'already had it' : 'did not have it'}`, changed: false };
  try {
    for (const role of due) await member.roles[mode](role, reason);
    return { line: `${nameOf(user)}: ${mode === 'add' ? 'added' : 'removed'} ${due.map((r) => `<@&${r.id}>`).join(', ')}`, changed: true };
  } catch (err) {
    ctx.app.log.warn({ err, guild: ctx.guild.id }, 'role change failed');
    return { line: `${nameOf(user)}: Discord refused the change`, changed: false };
  }
}

async function changeRoles(ctx: Ctx, args: Args, mode: Mode): Promise<void> {
  requireGuildPermission(ctx.member, 'ManageRoles');
  requireBotGuildPermission(ctx.guild, 'ManageRoles');
  const roles = readRoles(ctx, args);
  const users = readUsers(args);
  await countForGuard(ctx, 'role', users.length * roles.length);
  const reason = auditReason(actionOf(ctx, mode === 'add' ? 'Role added' : 'Role removed'));
  const results: { line: string; changed: boolean }[] = [];
  for (const user of users) results.push(await applyTo(ctx, mode, user, await fetchMember(ctx.guild, user.id), roles, reason));
  const text = truncate(results.map((r) => r.line).join('\n'), 4000);
  if (!results.some((r) => r.changed)) throw new UserError(`Nothing changed.\n${text}`);
  await ctx.success(text);
  await ctx.app.services.tryGet('logs')?.send(ctx.guild.id, 'moderation', embed(mode === 'add' ? 'Roles added' : 'Roles removed', truncate(`By ${nameOf(ctx.user)}\n${text}`, 4000)));
}

/** Prefix order is roles first, then members: `^addrole @role1 @role2 @user1 @user2`. */
function options(verb: string): OptionDef[] {
  return [
    { name: 'role', type: 'role', description: `The role to ${verb}`, required: true },
    ...EXTRA_ROLES.map((name): OptionDef => ({ name, type: 'role', description: `Another role to ${verb}` })),
    { name: 'user', type: 'user', description: 'The member', required: true },
    ...EXTRA_USERS.map((name): OptionDef => ({ name, type: 'user', description: 'Another member' })),
  ];
}

export const roleCommands: CommandDef[] = [
  {
    name: 'addrole', description: 'Give up to 3 roles to up to 5 members', category: CATEGORY, aliases: ['giverole', 'roleadd', 'mod addrole'], defer: true,
    userPermissions: ['ManageRoles'], botPermissions: ['ManageRoles'], options: options('give'), execute: (ctx, args) => changeRoles(ctx, args, 'add'),
  },
  {
    name: 'removerole', description: 'Take up to 3 roles from up to 5 members', category: CATEGORY, aliases: ['takerole', 'roleremove', 'mod removerole'], defer: true,
    userPermissions: ['ManageRoles'], botPermissions: ['ManageRoles'], options: options('take'), execute: (ctx, args) => changeRoles(ctx, args, 'remove'),
  },
];

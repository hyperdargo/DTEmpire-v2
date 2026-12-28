import type { User } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { paginate } from '../../../ui/interactive.js';
import { activeWarnings, clearWarnings, deleteCase, getCase, listCases, removeWarning, setReason } from '../cases.js';
import { caseEmbed, caseLine, linePages, nameOf } from '../embeds.js';
import { resolveTarget } from '../members.js';
import { CATEGORY, userOption } from './shared.js';

const numberOption: OptionDef = { name: 'number', type: 'integer', description: 'The case number', required: true, min: 1 };

function needCase(ctx: Ctx, args: Args) {
  const record = getCase(ctx.app, ctx.guild.id, args.numReq('number'));
  if (!record) throw new UserError('There is no case with that number in this server.');
  return record;
}

async function warningsList(ctx: Ctx, args: Args): Promise<void> {
  const user = args.user('user') ?? ctx.user;
  const records = listCases(ctx.app, ctx.guild.id, { userId: user.id, type: 'warn', limit: 100 });
  if (!records.length) return void (await ctx.reply(`${nameOf(user)} has no warnings.`));
  const active = activeWarnings(ctx.app, ctx.guild.id, user.id);
  await paginate(ctx, linePages(`Warnings: ${active} active`, records.map(caseLine)));
}

/** The same hierarchy as giving a warning, so nobody can wipe their own or a superior's record. */
const assertMayPardon = (ctx: Ctx, user: User) => resolveTarget(ctx, user, 'remove warnings of');

async function warningsClear(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  await assertMayPardon(ctx, user);
  const count = clearWarnings(ctx.app, ctx.guild.id, user.id);
  if (!count) throw new UserError('That user has no active warnings.');
  await ctx.success(`Cleared ${count} warning${count === 1 ? '' : 's'} of ${nameOf(user)}.`);
}

async function warningsRemove(ctx: Ctx, args: Args): Promise<void> {
  const record = needCase(ctx, args);
  if (record.type !== 'warn') throw new UserError('That case is not a warning.');
  await assertMayPardon(ctx, { id: record.userId } as User);
  if (!removeWarning(ctx.app, ctx.guild.id, record.number)) throw new UserError('That warning was already removed.');
  await ctx.success(`Removed warning #${record.number} of <@${record.userId}>.`);
}

async function caseReason(ctx: Ctx, args: Args): Promise<void> {
  const record = needCase(ctx, args);
  if (record.moderatorId !== ctx.user.id && !ctx.member.permissions.has('ManageGuild')) throw new UserError('You can only change the reason of your own cases, unless you have **Manage Guild**.');
  setReason(ctx.app, ctx.guild.id, record.number, args.strReq('reason').trim());
  await ctx.success(`Updated the reason of case #${record.number}.`);
}

async function caseList(ctx: Ctx, args: Args): Promise<void> {
  const user = args.user('user');
  const records = listCases(ctx.app, ctx.guild.id, { limit: 100, ...(user && { userId: user.id }) });
  if (!records.length) throw new UserError(user ? 'That user has no cases.' : 'This server has no cases yet.');
  await paginate(ctx, linePages(user ? `Cases of ${user.username}` : 'Latest cases', records.map(caseLine)));
}

async function caseDelete(ctx: Ctx, args: Args): Promise<void> {
  const record = needCase(ctx, args);
  if (!deleteCase(ctx.app, ctx.guild.id, record.number, ctx.user.id)) throw new UserError('That case was already deleted.');
  await ctx.success(`Deleted case #${record.number}. A ban or timeout that is still running stays in place.`);
}

export const recordCommands: CommandDef[] = [
  {
    name: 'warnings', description: 'See and remove warnings', category: CATEGORY, aliases: ['mod warnings'], userPermissions: ['ModerateMembers'], defaultSubcommand: 'list',
    subcommands: [
      { name: 'list', description: 'Show a member\'s warnings', options: [{ ...userOption('Whose warnings to show, yours if empty'), required: false }], execute: warningsList },
      { name: 'clear', description: 'Remove all active warnings of a member', options: [userOption('Whose warnings to clear')], execute: warningsClear },
      { name: 'remove', description: 'Remove one warning by its case number', options: [numberOption], execute: warningsRemove },
    ],
  },
  {
    name: 'case', description: 'Look up and manage moderation cases', category: CATEGORY, userPermissions: ['ModerateMembers'], defaultSubcommand: 'view',
    subcommands: [
      { name: 'view', description: 'Show one case', options: [numberOption], execute: (ctx, args) => ctx.reply(caseEmbed(needCase(ctx, args))) },
      { name: 'reason', description: 'Change the reason of a case', options: [numberOption, { name: 'reason', type: 'string', description: 'The new reason', required: true, maxLength: 400 }], execute: caseReason },
      { name: 'list', description: 'Show the latest cases, for everyone or one user', options: [{ name: 'user', type: 'user', description: 'Only cases of this user' }], execute: caseList },
      { name: 'delete', description: 'Delete a case record for good', userPermissions: ['ManageGuild'], options: [numberOption], execute: caseDelete },
    ],
  },
];

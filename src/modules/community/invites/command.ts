import { PermissionFlagsBits as P } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { confirm, paginate } from '../../../ui/interactive.js';
import { describeSource } from './logic.js';
import { countsFor, joinOf, leaderboard, resetInvites, type InviteCounts } from './store.js';

const PER_PAGE = 10;
const summary = (c: InviteCounts) => `**${c.active}** (${c.joins} joined, ${c.left} left, ${c.fake} fake)`;
const cannotTrack = (ctx: Ctx) => !ctx.guild.members.me?.permissions.has(P.ManageGuild);
const HINT = 'I need Manage Server to see which invite people use.';

function show(ctx: Ctx, args: Args): Promise<unknown> {
  const user = args.user('user') ?? ctx.user;
  const { db } = ctx.app;
  const box = embed('Invites', `<@${user.id}> has invited ${summary(countsFor(db, ctx.guild.id, user.id))}.`);
  // The inviter and the code are personal: they show who knows whom, and how to get in.
  const mayKnow = user.id === ctx.user.id || ctx.member.permissions.has(P.ManageGuild);
  const source = mayKnow ? joinOf(db, ctx.guild.id, user.id) : undefined;
  if (source) box.addFields({ name: 'Joined through', value: describeSource(source) });
  return ctx.reply(box.setFooter({ text: cannotTrack(ctx) ? HINT : 'Fake means an account younger than 7 days, or someone using their own invite.' }));
}

async function board(ctx: Ctx): Promise<void> {
  const rows = leaderboard(ctx.app.db, ctx.guild.id);
  if (!rows.length) throw new UserError(cannotTrack(ctx) ? HINT : 'Nobody has invited anyone since I started counting.');
  const pages = [];
  for (let i = 0; i < rows.length; i += PER_PAGE) {
    pages.push(embed('Invite leaderboard', rows.slice(i, i + PER_PAGE).map((row, n) => `${i + n + 1}. <@${row.inviterId}> ${summary(row)}`).join('\n')));
  }
  await paginate(ctx, pages);
}

async function reset(ctx: Ctx, args: Args): Promise<void> {
  const user = args.user('user');
  const what = user ? `the invites counted for <@${user.id}>` : 'every invite counted in this server';
  if (!(await confirm(ctx, embed('Reset invites', `This deletes ${what}. It can't be undone.`), 'Reset'))) return;
  const count = resetInvites(ctx.app.db, ctx.guild.id, user?.id);
  await ctx.success(`Removed ${count} counted join(s).`);
}

const userOption = { name: 'user', description: 'Whose invites', type: 'user' } as const;
export const invitesCommand: CommandDef = {
  name: 'invites', description: 'See who invited whom', category: 'community', defaultSubcommand: 'show',
  subcommands: [
    { name: 'show', description: 'Show how many people someone invited', options: [userOption], execute: show },
    { name: 'leaderboard', description: 'Show the top inviters', aliases: ['top', 'lb'], cooldown: 5, execute: board },
    { name: 'reset', description: 'Reset the counts for one person or everyone', userPermissions: [P.ManageGuild], options: [userOption], cooldown: 5, execute: reset },
  ],
};

import { ChannelType } from 'discord.js';
import type { App } from '../../../core/app.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { safeText, truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import { saveAs } from '../save.js';
import { giveawaySettings } from '../settings.js';
import { assertTextAllowed } from '../textFilter.js';
import { postableChannel } from '../util.js';
import { cancelGiveaway, createGiveaway, endGiveaway, giveawayStore, rerollGiveaway } from './service.js';
import type { Giveaway } from './store.js';
import { mentionList } from './view.js';

const MANAGER = ['ManageGuild'] as const;
const MAX_ACTIVE = 50;
/** Whole words, not plain numbers: with `^giveaway create 1h 1 5 gift cards` the 5 must stay part of the prize. */
const LEVEL_CHOICES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 75, 80, 90, 100].map((n) => ({ name: `Level ${n}`, value: `level-${n}` }));

/** In a `^` command a role only counts when it was mentioned; otherwise a prize starting with a role name would lose its first word. */
export function readPrize(ctx: Pick<Ctx, 'message'>, args: Args): { prize: string; roleId: string | null } {
  const role = args.role('required_role');
  const prize = args.strReq('prize');
  if (!role) return { prize, roleId: null };
  if (ctx.message && !ctx.message.content.includes(role.id)) return { prize: `${role.name} ${prize}`, roleId: null };
  return { prize, roleId: role.id === role.guild.id ? null : role.id };
}

async function create(ctx: Ctx, args: Args): Promise<void> {
  const { app, guild } = ctx;
  if (giveawayStore(app).list(guild.id, 'active', MAX_ACTIVE).length >= MAX_ACTIVE) throw new UserError(`A server can run ${MAX_ACTIVE} giveaways at once.`);
  const channel = postableChannel(ctx, args.channel('channel') ?? ctx.channel);
  const { prize, roleId } = readPrize(ctx, args);
  assertTextAllowed(app, ctx.member, channel.id, prize);
  const now = Date.now();
  const giveaway = await createGiveaway(app, channel, {
    guildId: guild.id, channelId: channel.id, hostId: ctx.user.id, prize: truncate(prize, 200), winners: args.numReq('winners'),
    requiredRoleId: roleId, minLevel: Number(args.str('min_level')?.slice('level-'.length) ?? 0), createdAt: now, endsAt: now + args.durationReq('duration'),
  });
  if (ctx.isSlash || channel.id !== ctx.channel.id) await ctx.success(`Giveaway #${giveaway.id} started in <#${channel.id}>.`, true);
  await app.services.tryGet('logs')?.send(guild.id, 'giveaway', embed('Giveaway started', `**${safeText(giveaway.prize)}** (#${giveaway.id}) in <#${channel.id}> by <@${ctx.user.id}>`));
}

function lookup(ctx: Ctx, args: Args): Giveaway {
  const giveaway = giveawayStore(ctx.app).find(ctx.guild.id, args.strReq('giveaway'));
  if (!giveaway) throw new UserError('I can\'t find that giveaway. Use its number or message link; `giveaway list` shows them.');
  return giveaway;
}

async function end(ctx: Ctx, args: Args): Promise<void> {
  const giveaway = lookup(ctx, args);
  const winners = await endGiveaway(ctx.app, ctx.guild, giveaway.id);
  if (!winners) throw new UserError('That giveaway is already over.');
  await ctx.success(winners.length ? `Giveaway #${giveaway.id} ended. Winners: ${mentionList(winners)}` : `Giveaway #${giveaway.id} ended without an eligible entry.`);
}

async function reroll(ctx: Ctx, args: Args): Promise<void> {
  const giveaway = lookup(ctx, args);
  if (giveaway.status !== 'ended') throw new UserError(giveaway.status === 'active' ? 'That giveaway is still running. End it first.' : 'That giveaway was cancelled.');
  const winners = await rerollGiveaway(ctx.app, ctx.guild, giveaway, args.num('winners') ?? 1);
  await ctx.success(`Drew ${mentionList(winners)} for giveaway #${giveaway.id}. Earlier winners can't be drawn again.`);
}

async function cancel(ctx: Ctx, args: Args): Promise<void> {
  const giveaway = lookup(ctx, args);
  if (!(await cancelGiveaway(ctx.app, ctx.guild.id, giveaway.id))) throw new UserError('That giveaway is already over.');
  await ctx.success(`Cancelled giveaway #${giveaway.id}. Nobody wins.`);
}

async function list(ctx: Ctx): Promise<void> {
  const active = giveawayStore(ctx.app).list(ctx.guild.id, 'active')
    .filter((g) => ctx.guild.channels.cache.get(g.channelId)?.permissionsFor(ctx.member)?.has('ViewChannel'));
  if (!active.length) { await ctx.reply(embed('Giveaways', 'No giveaways are running.')); return; }
  const lines = active.map((g) => `**#${g.id}** ${safeText(g.prize, 60)}, ends <t:${Math.floor(g.endsAt / 1000)}:R> in <#${g.channelId}>`);
  await ctx.reply(embed('Running giveaways', truncate(lines.join('\n'), 4000)));
}

async function pingRole(ctx: Ctx, args: Args): Promise<void> {
  const role = args.role('role');
  if (role?.id === ctx.guild.id) throw new UserError('I won\'t ping everyone. Pick another role.');
  if (!role && args.bool('ping') !== false) {
    const { pingRole: current } = ctx.app.settings.get(ctx.guild.id, giveawaySettings);
    await ctx.reply(embed('Giveaway ping', current ? `New giveaways ping <@&${current}>. Turn it off with \`giveaway pingrole off\`.` : 'New giveaways don\'t ping a role.'));
    return;
  }
  saveAs(ctx.app, ctx.member, giveawaySettings, { pingRole: role?.id ?? '' });
  await ctx.success(role ? `New giveaways will ping <@&${role.id}>.` : 'New giveaways won\'t ping a role.');
}

const suggest = (status: Giveaway['status']) => (app: App, guildId: string, typed: string) => giveawayStore(app).list(guildId, status)
  .filter((g) => `#${g.id} ${g.prize}`.toLowerCase().includes(typed.toLowerCase())).map((g) => ({ name: `#${g.id} ${g.prize}`, value: String(g.id) }));
const which = (status: Giveaway['status']): OptionDef => ({ name: 'giveaway', description: 'Its number or message link', type: 'string', required: true, maxLength: 200, autocomplete: suggest(status) });

export const giveawayCommand: CommandDef = {
  name: 'giveaway',
  description: 'Run giveaways with a button to enter',
  category: 'engagement',
  aliases: ['ga', 'giveaways'],
  defaultSubcommand: 'list',
  subcommands: [
    {
      name: 'create', aliases: ['start'], description: 'Start a giveaway', userPermissions: MANAGER, defer: 'ephemeral', execute: create, options: [
        { name: 'channel', description: 'Where to post it; this channel if empty', type: 'channel', channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
        { name: 'duration', description: 'How long it runs, such as 30m, 2h or 7d', type: 'duration', required: true, min: 10_000, max: 90 * 86_400_000 },
        { name: 'winners', description: 'Number of winners, 1 to 20', type: 'integer', required: true, min: 1, max: 20 },
        { name: 'required_role', description: 'Role needed to enter', type: 'role' },
        { name: 'min_level', description: 'Level needed to enter', type: 'string', choices: LEVEL_CHOICES },
        { name: 'prize', description: 'What the winners get', type: 'string', required: true, maxLength: 200 },
      ],
    },
    { name: 'end', description: 'End a giveaway now and draw the winners', userPermissions: MANAGER, defer: true, options: [which('active')], execute: end },
    { name: 'reroll', description: 'Draw new winners for a finished giveaway', userPermissions: MANAGER, defer: true, execute: reroll, options: [which('ended'), { name: 'winners', description: 'How many to draw, 1 if empty', type: 'integer', min: 1, max: 20 }] },
    { name: 'cancel', aliases: ['delete'], description: 'Stop a giveaway without a winner', userPermissions: MANAGER, options: [which('active')], execute: cancel },
    { name: 'list', description: 'Show running giveaways', execute: list },
    { name: 'pingrole', aliases: ['setpingrole'], description: 'Show, choose or turn off the role to ping for new giveaways', userPermissions: MANAGER, options: [{ name: 'role', description: 'Role to ping', type: 'role' }, { name: 'ping', description: 'False turns the ping off', type: 'boolean' }], execute: pingRole },
  ],
};

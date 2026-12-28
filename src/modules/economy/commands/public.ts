import { PermissionFlagsBits } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanPost } from '../../../core/posting.js';
import type { SubcommandDef } from '../../../core/types.js';
import { ANNOUNCE_CHANNELS, announceLottery, lotteryEmbed, runDraw, startTaxDraw } from '../announce.js';
import { LOTTERY_NUMBERS } from '../catalog.js';
import { addAuto, autoRoundPrice, buyTicket, removeAuto } from '../lottery.js';
import { assertGambling, ecoOf, moneyOf } from '../runtime.js';
import { economySettings } from '../settings.js';
import { donate } from '../tax.js';
import { autoView, lotteryResultView, lotteryView, taxView, whoOf } from '../views.js';
import { amountOption } from './bank.js';

async function force(ctx: Ctx): Promise<unknown> {
  const result = runDraw(ctx.app, ctx.guild.id);
  if (!result) throw new UserError('No tickets have been sold this round.');
  await ctx.reply(lotteryEmbed(ctx.app, ctx.guild.id, result));
  return announceLottery(ctx.app, ctx.guild.id, result);
}

function auto(ctx: Ctx, mode: string, number: number | undefined): Promise<unknown> {
  const eco = ecoOf(ctx.app), who = whoOf(ctx.guild, ctx.user), money = moneyOf(ctx.app, ctx.guild.id);
  if (mode === 'status') return ctx.reply(autoView(ctx.app, who));
  if (mode === 'off') {
    if (!removeAuto(eco, who, number)) throw new UserError('You have no such auto ticket.');
    return ctx.success(number === undefined ? 'All your auto tickets are cancelled.' : `Auto ticket #${number} is cancelled.`);
  }
  assertGambling(ctx.app, ctx.guild.id);
  if (number === undefined) throw new UserError('Which number? For example `economy lottery auto on 7`.');
  const { numbers, boughtNow } = addAuto(eco, who, number);
  return ctx.success(`Auto tickets: ${numbers.map((n) => `#${n}`).join(', ')}, ${money(autoRoundPrice(numbers.length))} per round. ${boughtNow ? `#${number} is in this round.` : `#${number} joins from the next round.`}`);
}

/** Results and giveaways are posted for the server, so the person choosing must be able to write there too. */
function saveChannel(ctx: Ctx, args: Args, key: 'lotteryChannelId' | 'taxChannelId', what: string): Promise<unknown> {
  const { id } = assertCanPost(args.channelReq('channel'), ctx.member);
  ctx.app.settings.update(ctx.guild.id, economySettings, { [key]: id }, ctx.user.id);
  return ctx.success(`${what} will be posted in <#${id}>.`);
}
const channelOption = { name: 'channel', description: 'Text channel', type: 'channel', required: true, channelTypes: ANNOUNCE_CHANNELS } as const;

const numberOption = { name: 'number', type: 'integer', min: 1, max: LOTTERY_NUMBERS } as const;

export const publicCommands: readonly SubcommandDef[] = [
  { group: 'lottery', name: 'view', description: 'See the jackpot and your tickets', execute: (ctx) => ctx.reply(lotteryView(ctx.app, whoOf(ctx.guild, ctx.user))) },
  {
    group: 'lottery', name: 'buy', description: 'Buy a lottery ticket', options: [{ ...numberOption, description: 'Your number, 1 to 100', required: true }],
    execute: (ctx, args) => {
      assertGambling(ctx.app, ctx.guild.id);
      const { owned, drawAt } = buyTicket(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.numReq('number'));
      return ctx.success(`Your numbers: ${owned.map((n) => `#${n}`).join(', ')}. The draw is <t:${Math.floor(drawAt / 1000)}:R>.`);
    },
  },
  { group: 'lottery', name: 'result', description: 'See the last draw', execute: (ctx) => ctx.reply(lotteryResultView(ctx.app, ctx.guild.id)) },
  { group: 'lottery', name: 'force', description: 'Draw the lottery now', userPermissions: [PermissionFlagsBits.Administrator], execute: force },
  {
    group: 'lottery', name: 'channel', description: 'Choose where lottery results are posted', userPermissions: [PermissionFlagsBits.ManageGuild],
    options: [channelOption], execute: (ctx, args) => saveChannel(ctx, args, 'lotteryChannelId', 'Lottery results'),
  },
  {
    group: 'lottery', name: 'auto', description: 'Buy the same numbers every round',
    options: [
      { name: 'mode', description: 'Add, remove or show auto tickets', type: 'string', required: true, choices: ['on', 'off', 'status'].map((m) => ({ name: m, value: m })) },
      { ...numberOption, description: 'The number; with off, leave out to cancel all' },
    ],
    execute: (ctx, args) => auto(ctx, args.strReq('mode'), args.num('number')),
  },
  {
    group: 'tax', name: 'channel', aliases: ['setchannel'], description: 'Choose where tax giveaways are posted', userPermissions: [PermissionFlagsBits.ManageGuild],
    options: [channelOption], execute: (ctx, args) => saveChannel(ctx, args, 'taxChannelId', 'Tax giveaways'),
  },
  { group: 'tax', name: 'status', description: 'See the tax pool', execute: (ctx) => ctx.reply(taxView(ctx.app, ctx.guild.id)) },
  {
    group: 'tax', name: 'trigger', description: 'Start the waiting tax giveaway', userPermissions: [PermissionFlagsBits.ManageGuild], defer: 'ephemeral',
    execute: async (ctx) => {
      const draw = await startTaxDraw(ctx.app, ctx.guild);
      return ctx.success(`The giveaway of ${moneyOf(ctx.app, ctx.guild.id)(draw.prize)} is running in <#${draw.channel_id}>.`);
    },
  },
  {
    group: 'tax', name: 'pay', description: 'Donate to the tax pool', options: [amountOption('At least 100')],
    execute: (ctx, args) => {
      const { amount, xp } = donate(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'));
      return ctx.success(`You paid ${moneyOf(ctx.app, ctx.guild.id)(amount)} into the tax pool and earned ${xp} economy XP.`);
    },
  },
];

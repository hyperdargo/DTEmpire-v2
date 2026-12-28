import { setTimeout as sleep } from 'node:timers/promises';
import type { EmbedBuilder } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { safeText } from '../../../core/text.js';
import type { SubcommandDef } from '../../../core/types.js';
import { COLORS, embed } from '../../../ui/embeds.js';
import { football, gamble, pay, race, steal, type BetResult, type BetRules, type Team } from '../games.js';
import { assertGambling, assertStealing, ecoOf, moneyOf, settingsOf } from '../runtime.js';
import { helpView, leaderboardView, profileView, whoOf } from '../views.js';
import { amountOption } from './bank.js';

const SUSPENSE_MS = 2_000;

function betRules(ctx: Ctx): BetRules {
  assertGambling(ctx.app, ctx.guild.id);
  const { maxBet, fullTaxes } = settingsOf(ctx.app, ctx.guild.id);
  return { maxBet, taxed: fullTaxes };
}

/** The bet is already settled in the database; the pause is only for show. */
async function reveal(ctx: Ctx, title: string, story: string, bet: BetResult): Promise<void> {
  const money = moneyOf(ctx.app, ctx.guild.id);
  await ctx.reply(embed(title, `Your bet: ${money(bet.stake)}`));
  await sleep(SUSPENSE_MS);
  const outcome = bet.won ? `You won ${money(bet.payout - bet.stake)}${bet.tax ? `, minus ${money(bet.tax)} tax` : ''}.` : `You lost ${money(bet.stake)}.`;
  await ctx.edit(embed(title, `${story}\n${outcome}`).setColor(bet.won ? COLORS.success : COLORS.error).addFields({ name: 'Wallet', value: money(bet.wallet), inline: true }));
}

/** Someone else, in this server, and not a bot. */
async function otherMember(args: Args, verb: string): Promise<string> {
  if (args.userReq('user').bot) throw new UserError(`You can't ${verb} bots.`);
  return (await args.memberReq('user')).id;
}

function stealView(ctx: Ctx, victimId: string): EmbedBuilder {
  const money = moneyOf(ctx.app, ctx.guild.id);
  const result = steal(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), victimId, settingsOf(ctx.app, ctx.guild.id).fullTaxes);
  return result.success
    ? embed('You got away', `You took ${money(result.amount)} from <@${victimId}>${result.tax ? ` and paid ${money(result.tax)} tax` : ''}.`).setColor(COLORS.success)
    : embed('You got caught', `You paid a fine of ${money(result.fine)}. It goes into the tax pool.`).setColor(COLORS.error);
}

const userOption = (description: string, required = true) => ({ name: 'user', description, type: 'user', required }) as const;
const betOption = amountOption('Your bet, such as 500, 10k or all');

export const socialCommands: readonly SubcommandDef[] = [
  { name: 'leaderboard', description: 'The ten richest players here', execute: (ctx) => ctx.reply(leaderboardView(ctx.app, ctx.guild)) },
  { name: 'profile', description: 'See someone\'s economy profile', options: [userOption('Whose profile; yours if left out', false)], execute: (ctx, args) => ctx.reply(profileView(ctx.app, ctx.guild, args.user('user') ?? ctx.user)) },
  {
    name: 'steal', description: 'Try to steal from someone\'s wallet; half the attempts end in a fine', options: [userOption('Who to steal from')],
    execute: async (ctx, args) => {
      assertStealing(ctx.app, ctx.guild.id);
      return ctx.reply(stealView(ctx, await otherMember(args, 'steal from')));
    },
  },
  {
    name: 'pay', description: 'Send money to someone', options: [userOption('Who gets the money'), amountOption('Such as 500 or 10k')],
    execute: async (ctx, args) => {
      const to = await otherMember(args, 'pay');
      const money = moneyOf(ctx.app, ctx.guild.id), result = pay(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), to, args.strReq('amount'));
      return ctx.success(`You sent <@${to}> ${money(result.amount)}. With ${money(result.tax)} tax${result.fee ? ` and ${money(result.fee)} fee` : ''} it cost you ${money(result.total)}.`);
    },
  },
  {
    name: 'race', description: 'Bet on a random horse; one in five wins three times the bet', options: [betOption],
    execute: (ctx, args) => {
      const bet = race(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'), betRules(ctx));
      return reveal(ctx, 'Horse race', `Winner: **${bet.winner}**. Your horse: **${bet.yours}**.`, bet);
    },
  },
  {
    name: 'football', description: 'Bet on a team to win twice the bet',
    options: [betOption, { name: 'team', description: 'Red or blue', type: 'string', required: true, choices: [{ name: 'red', value: 'red' }, { name: 'blue', value: 'blue' }] }],
    execute: (ctx, args) => {
      const bet = football(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'), args.strReq('team') as Team, betRules(ctx));
      return reveal(ctx, 'Football match', `Red ${bet.score.red} : ${bet.score.blue} Blue. **${bet.winner === 'red' ? 'Red' : 'Blue'}** wins.`, bet);
    },
  },
  {
    name: 'gamble', description: 'Even chance to double your bet or lose it', options: [betOption],
    execute: (ctx, args) => reveal(ctx, 'Dice', 'The dice are down.', gamble(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('amount'), betRules(ctx))),
  },
  { name: 'help', description: 'How the economy works', execute: (ctx) => ctx.reply(helpView(ctx.app, ctx.guild.id, safeText(ctx.prefix, 10))) },
];

import type { EmbedBuilder, GuildMember } from 'discord.js';
import type { App } from '../../../core/app.js';
import type { SubcommandDef } from '../../../core/types.js';
import { embed, successEmbed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { DAY, JOBS, PROPERTIES, PROPERTY_TYPES, type PropertyType } from '../catalog.js';
import { applyForJob, daily, dailyReward, work } from '../earning.js';
import { buyProperty, sellProperty } from '../property.js';
import { ecoOf, moneyOf, playerLevel, settingsOf } from '../runtime.js';
import { account } from '../store.js';
import { catalogView, jobsView, propertyPages, whoOf } from '../views.js';
import { UserError } from '../../../core/errors.js';

export const typeChoices = PROPERTY_TYPES.map((type) => ({ name: type, value: type }));

/** Shared by the command and the dashboard button. */
export function workView(app: App, member: GuildMember): EmbedBuilder {
  const money = moneyOf(app, member.guild.id);
  const result = work(ecoOf(app), whoOf(member.guild, member));
  const view = embed(`Shift done: ${result.job.name}`).addFields(
    { name: 'Salary', value: money(result.job.salary), inline: true }, { name: 'Bonus', value: money(result.bonus), inline: true },
    { name: 'Tax (10%)', value: money(-result.tax), inline: true }, { name: 'You keep', value: money(result.takeHome), inline: true },
  ).setFooter({ text: 'You can work again in 8 hours.' });
  if (result.loan) view.addFields({ name: 'Loan payment', value: `${money(-result.loan.paid)}, ${money(result.loan.remaining)} left`, inline: true });
  if (result.seized !== undefined) view.addFields({ name: 'Loan default', value: `Your loan ran out. Properties worth ${money(result.seized)} were taken.` });
  return view;
}

async function claimDaily(app: App, member: GuildMember): Promise<EmbedBuilder> {
  const { id: guildId } = member.guild;
  const result = daily(ecoOf(app), whoOf(member.guild, member), settingsOf(app, guildId).dailyAmount);
  const leveling = app.services.tryGet('leveling');
  // The coins are already paid; a problem in the leveling module must not turn that into an error.
  if (leveling) await leveling.addXp(member, result.xp).catch((err: unknown) => app.log.warn({ err }, 'daily XP not added'));
  return successEmbed(`You checked in and got ${moneyOf(app, guildId)(result.coins)}${leveling ? `, ${result.xp} XP` : ''} and ${result.points} point${result.points === 1 ? '' : 's'}.\nStreak: **${result.streak}** day${result.streak === 1 ? '' : 's'}.`);
}

function streakView(app: App, member: GuildMember): EmbedBuilder {
  const eco = ecoOf(app), me = account(eco, whoOf(member.guild, member)), now = eco.now();
  const alive = now - me.last_daily <= 2 * DAY;
  const next = me.last_daily + DAY;
  const reward = dailyReward(settingsOf(app, member.guild.id).dailyAmount, alive ? me.daily_streak + 1 : 1);
  return embed('Daily streak').addFields(
    { name: 'Streak', value: `${alive ? me.daily_streak : 0} days`, inline: true }, { name: 'Next reward', value: moneyOf(app, member.guild.id)(reward), inline: true },
    { name: 'Next check-in', value: now >= next ? 'now' : `<t:${Math.floor(next / 1000)}:R>`, inline: true },
  );
}

export const earningCommands: readonly SubcommandDef[] = [
  { name: 'work', description: 'Work a shift for your salary', execute: (ctx) => ctx.reply(workView(ctx.app, ctx.member)) },
  { name: 'daily', aliases: ['checkin'], description: 'Claim your daily check-in reward', execute: async (ctx) => ctx.reply(await claimDaily(ctx.app, ctx.member)) },
  { name: 'streak', description: 'See your check-in streak and next reward', execute: (ctx) => ctx.reply(streakView(ctx.app, ctx.member)) },
  { name: 'jobs', description: 'List the jobs and what they need', execute: (ctx) => ctx.reply(jobsView(ctx.app, whoOf(ctx.guild, ctx.user))) },
  {
    name: 'apply', description: 'Apply for a job',
    options: [{ name: 'job', description: 'The job you want', type: 'string', required: true, choices: JOBS.map((j) => ({ name: j.name, value: j.id })) }],
    execute: (ctx, args) => {
      const who = whoOf(ctx.guild, ctx.user);
      const job = applyForJob(ecoOf(ctx.app), who, args.strReq('job'), playerLevel(ctx.app, who));
      return ctx.success(`You now work as **${job.name}** for ${moneyOf(ctx.app, ctx.guild.id)(job.salary)} per shift.`);
    },
  },
  { name: 'properties', description: 'List what you own', execute: (ctx) => paginate(ctx, propertyPages(ctx.app, whoOf(ctx.guild, ctx.user))) },
  {
    name: 'buy', description: 'Buy a property, or see what is for sale',
    options: [
      { name: 'type', description: 'Show only this type', type: 'string', choices: typeChoices },
      { name: 'property', description: 'The property to buy', type: 'string', choices: PROPERTIES.map((p) => ({ name: p.name, value: p.id })) },
    ],
    execute: (ctx, args) => {
      const type = args.str('type') as PropertyType | undefined, id = args.str('property');
      if (!id) return ctx.reply(catalogView(ctx.app, ctx.guild.id, type));
      if (type && PROPERTIES.find((p) => p.id === id)?.type !== type) throw new UserError(`That property is not a ${type}.`);
      const bought = buyProperty(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), id);
      return ctx.success(`You bought **${bought.name}** for ${moneyOf(ctx.app, ctx.guild.id)(bought.price)}.`);
    },
  },
  {
    name: 'sell', description: 'Sell a property you own',
    options: [
      { name: 'type', description: 'Type of property', type: 'string', required: true, choices: typeChoices },
      { name: 'number', description: 'Its number in /economy properties, starting at 0', type: 'integer', required: true, min: 0, max: 100_000 },
    ],
    execute: (ctx, args) => {
      const sold = sellProperty(ecoOf(ctx.app), whoOf(ctx.guild, ctx.user), args.strReq('type') as PropertyType, args.numReq('number'));
      return ctx.success(`You sold **${sold.info.name}** for ${moneyOf(ctx.app, ctx.guild.id)(sold.price)} after ${sold.days} days.`);
    },
  },
];

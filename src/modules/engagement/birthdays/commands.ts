import { ChannelType } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { assertCanManageRole, isPrivilegedRole } from '../../../core/permissions.js';
import type { CommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { saveAs } from '../save.js';
import { birthdaySettings } from '../settings.js';
import { postableChannel } from '../util.js';
import { formatDay, isTimeZone, localDate, nextBirthday, parseBirthday } from './dates.js';
import { birthdayStore } from './service.js';

const CHANGE_EVERY_MS = 30 * 86_400_000;
const settingsOf = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, birthdaySettings);
const todayIn = (ctx: Ctx) => localDate(settingsOf(ctx).timeZone, Date.now());
const inDaysText = (days: number) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

async function set(ctx: Ctx, args: Args): Promise<void> {
  const date = parseBirthday(args.strReq('date'));
  if (!date) throw new UserError('Write the date as DD/MM or DD/MM/YYYY, such as `15/03` or `15/03/1995`.');
  const showAge = args.bool('show_age') ?? false;
  if (showAge && date.year === null) throw new UserError('Add the year if you want your age shown.');
  const store = birthdayStore(ctx.app), now = Date.now();
  const saved = store.get(ctx.guild.id, ctx.user.id);
  // Only a different date counts as a change; showing or hiding the age is always allowed.
  if (!saved || saved.day !== date.day || saved.month !== date.month || saved.year !== date.year) {
    const free = store.changedAt(ctx.guild.id, ctx.user.id) + CHANGE_EVERY_MS;
    if (free > now) throw new UserError(`You can change your birthday once every 30 days, next <t:${Math.ceil(free / 1000)}:R>. Someone with Manage Server can allow it sooner with \`birthday reset\`.`);
    store.markChanged(ctx.guild.id, ctx.user.id, now);
  }
  store.set(ctx.guild.id, { userId: ctx.user.id, ...date, showAge }, now);
  const age = date.year === null ? '' : showAge ? ' Your age will be shown.' : ' Your year and age stay private.';
  await ctx.success(`Your birthday is saved as ${formatDay(date)}.${age}`, true);
}

async function view(ctx: Ctx, args: Args): Promise<void> {
  const user = args.user('user') ?? ctx.user;
  const own = user.id === ctx.user.id;
  const birthday = birthdayStore(ctx.app).get(ctx.guild.id, user.id);
  if (!birthday) throw new UserError(own ? 'You have not set a birthday. Use `birthday set` with a date such as `15/03`.' : 'They have not set a birthday here.');
  const next = nextBirthday(birthday, todayIn(ctx));
  const age = birthday.showAge && birthday.year !== null ? `, turning ${next.year - birthday.year}` : '';
  await ctx.reply(embed('Birthday', `<@${user.id}>: ${formatDay(birthday)}, ${inDaysText(next.inDays)}${age}`));
}

async function remove(ctx: Ctx): Promise<void> {
  if (!birthdayStore(ctx.app).remove(ctx.guild.id, ctx.user.id)) throw new UserError('You have not set a birthday here.');
  await ctx.success('Your birthday is deleted.', true);
}

async function reset(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  if (!birthdayStore(ctx.app).resetChanges(ctx.guild.id, user.id)) throw new UserError('They can already change their birthday.');
  await ctx.success(`<@${user.id}> can change their birthday again.`);
}

async function sendPages(ctx: Ctx, title: string, lines: readonly string[]): Promise<void> {
  await paginate(ctx, Array.from({ length: Math.ceil(lines.length / 15) }, (_, i) => embed(title, lines.slice(i * 15, i * 15 + 15).join('\n'))));
}

async function list(ctx: Ctx): Promise<void> {
  const all = birthdayStore(ctx.app).all(ctx.guild.id);
  if (!all.length) throw new UserError('Nobody has set a birthday here yet.');
  await sendPages(ctx, 'Birthdays', all.map((b) => `${formatDay(b)}: <@${b.userId}>`));
}

async function upcoming(ctx: Ctx, args: Args): Promise<void> {
  const days = args.num('days') ?? 30;
  const today = todayIn(ctx);
  const next = birthdayStore(ctx.app).all(ctx.guild.id).map((b) => ({ ...b, ...nextBirthday(b, today) })).filter((b) => b.inDays <= days).sort((a, b) => a.inDays - b.inDays);
  if (!next.length) throw new UserError(days ? `No birthdays in the next ${days} days.` : 'No birthdays today.');
  await sendPages(ctx, days ? `Birthdays in the next ${days} days` : 'Birthdays today', next.map((b) => `<@${b.userId}>: ${formatDay(b)}, ${inDaysText(b.inDays)}`));
}

async function setup(ctx: Ctx, args: Args): Promise<void> {
  const channel = args.channel('channel');
  const role = args.role('role');
  const timeZone = args.str('time_zone');
  const hour = args.num('hour');
  if (channel) postableChannel(ctx, channel);
  if (role) {
    assertCanManageRole(ctx.member, role);
    if (isPrivilegedRole(role)) throw new UserError('That role has moderation permissions, so it can\'t be the birthday role.');
  }
  if (timeZone !== undefined && !isTimeZone(timeZone)) throw new UserError('I don\'t know that time zone. Use a name such as `Europe/Copenhagen` or `America/New_York`.');
  const patch = { ...(channel && { channel: channel.id }), ...(role && { role: role.id }), ...(timeZone !== undefined && { timeZone }), ...(hour !== undefined && { hour }) };
  const now = Object.keys(patch).length ? saveAs(ctx.app, ctx.member, birthdaySettings, patch) : settingsOf(ctx);
  await ctx.reply(embed('Birthday settings').addFields(
    { name: 'Channel', value: now.channel ? `<#${now.channel}>` : 'Not set', inline: true },
    { name: 'Role for the day', value: now.role ? `<@&${now.role}>` : 'Not set', inline: true },
    { name: 'Announced at', value: `${String(now.hour).padStart(2, '0')}:00, ${now.timeZone}`, inline: true },
  ));
}

async function disable(ctx: Ctx): Promise<void> {
  saveAs(ctx.app, ctx.member, birthdaySettings, { channel: '', role: '' });
  await ctx.success('Birthdays are no longer announced and no role is given. Saved dates are kept.');
}

const zoneChoices = (typed: string) => ['UTC', ...Intl.supportedValuesOf('timeZone')].filter((z) => z.toLowerCase().includes(typed.toLowerCase().replaceAll(' ', '_'))).slice(0, 25).map((z) => ({ name: z, value: z }));

export const birthdayCommand: CommandDef = {
  name: 'birthday',
  description: 'Save your birthday and see upcoming ones',
  category: 'engagement',
  aliases: ['bday', 'bd'],
  defaultSubcommand: 'view',
  subcommands: [
    {
      name: 'set', description: 'Save your birthday', execute: set, options: [
        { name: 'date', description: 'DD/MM or DD/MM/YYYY', type: 'string', required: true, maxLength: 10 },
        { name: 'show_age', description: 'Show your age; off unless you turn it on', type: 'boolean' },
      ],
    },
    { name: 'view', aliases: ['check'], description: 'Show a birthday', options: [{ name: 'user', description: 'Whose birthday', type: 'user' }], execute: view },
    { name: 'remove', aliases: ['delete'], description: 'Delete your birthday', execute: remove },
    { name: 'list', description: 'All birthdays in this server', cooldown: 5, execute: list },
    { name: 'upcoming', description: 'Birthdays coming up', cooldown: 5, options: [{ name: 'days', description: 'How far ahead, 30 days if empty, 0 for today', type: 'integer', min: 0, max: 366 }], execute: upcoming },
    {
      name: 'setup', aliases: ['setchannel', 'channel'], description: 'Choose the channel, role, time zone and hour', userPermissions: ['ManageGuild'], execute: setup, options: [
        { name: 'channel', description: 'Where to announce birthdays', type: 'channel', channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
        { name: 'role', description: 'Role to give for 24 hours', type: 'role' },
        { name: 'hour', description: 'Hour of the day to announce, 0 to 23', type: 'integer', min: 0, max: 23 },
        { name: 'time_zone', description: 'Such as Europe/Copenhagen', type: 'string', maxLength: 64, autocomplete: (_app, _guildId, typed) => zoneChoices(typed) },
      ],
    },
    { name: 'reset', description: 'Let a member change their birthday before the 30 days are over', userPermissions: ['ManageGuild'], options: [{ name: 'user', description: 'The member', type: 'user', required: true }], execute: reset },
    { name: 'disable', description: 'Stop announcing birthdays', userPermissions: ['ManageGuild'], execute: disable },
  ],
};

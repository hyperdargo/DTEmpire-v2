import { ChannelType, PermissionFlagsBits as P, type Guild, type GuildBasedChannel, type GuildMember } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { permissionNames } from '../../../core/permissions.js';
import { assertCanPost } from '../../../core/posting.js';
import type { LogCategory } from '../../../core/services.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed, successEmbed, warningEmbed } from '../../../ui/embeds.js';
import { saveAs } from '../save.js';
import { stateOf } from '../state.js';
import { logEmbed } from './describe.js';
import { logChannelProblem } from './service.js';
import { assertMayLogMessages, CATEGORY_IDS, LOG_CATEGORIES, logSettings, type LogSettings } from './settings.js';

const categoryOption: OptionDef = {
  name: 'category', description: 'Which logs, or all of them', type: 'string',
  choices: [{ name: 'All', value: 'all' }, ...CATEGORY_IDS.map((id) => ({ name: LOG_CATEGORIES[id], value: id }))],
};
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chosen = (args: Args): LogCategory[] => { const value = args.str('category') ?? 'all'; return value === 'all' ? CATEGORY_IDS : [value as LogCategory]; };

/** New log channels are hidden from @everyone; the bot and the person who asked can see them. */
export function privateOverwrites(guild: Pick<Guild, 'id'>, botId: string, managerId: string) {
  return [
    { id: guild.id, deny: [P.ViewChannel] },
    { id: botId, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks] },
    { id: managerId, allow: [P.ViewChannel, P.ReadMessageHistory] },
  ];
}

export const missingCategories = (guild: Guild, settings: Readonly<LogSettings>, wanted: readonly LogCategory[]): LogCategory[] =>
  wanted.filter((id) => { const channelId = settings[id]; return !channelId || !guild.channels.cache.has(channelId); });

async function createChannels(ctx: Ctx, wanted: readonly LogCategory[]): Promise<Partial<LogSettings>> {
  const { guild } = ctx;
  const me = guild.members.me;
  const needed = [P.ManageChannels, P.ViewChannel, P.SendMessages, P.EmbedLinks];
  const missing = me?.permissions.missing(needed) ?? needed;
  if (!me || missing.length) throw new UserError(`I need ${permissionNames(missing)} to create log channels.`);
  if (!ctx.member.permissions.has(P.ManageChannels)) throw new UserError(`You need ${permissionNames(P.ManageChannels)} to have me create channels.`);
  const permissionOverwrites = privateOverwrites(guild, me.id, ctx.user.id);
  const reason = `Log channels requested by ${ctx.user.username}`;
  const folder = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === 'logs' && !c.permissionsFor(guild.roles.everyone).has(P.ViewChannel))
    ?? await guild.channels.create({ name: 'Logs', type: ChannelType.GuildCategory, permissionOverwrites, reason });
  const patch: Partial<LogSettings> = {};
  for (const id of wanted) {
    const channel = await guild.channels.create({ name: `log-${id}`, type: ChannelType.GuildText, parent: folder.id, permissionOverwrites, reason });
    // Saved one by one, so a failure half way does not orphan the channels already made.
    saveAs(ctx.app, ctx.member, logSettings, { [id]: channel.id });
    patch[id] = channel.id;
  }
  return patch;
}

function assertUsable(guild: Guild, member: GuildMember, channel: GuildBasedChannel): void {
  assertCanPost(channel, member);
  const problem = logChannelProblem(guild, channel.id);
  if (problem) throw new UserError(`I can't log to that channel: ${problem}.`);
}

async function set(ctx: Ctx, args: Args): Promise<void> {
  const wanted = chosen(args), channel = args.channel('channel');
  if (channel) {
    assertUsable(ctx.guild, ctx.member, channel);
    saveAs(ctx.app, ctx.member, logSettings, Object.fromEntries(wanted.map((id) => [id, channel.id])));
    const open = channel.permissionsFor(ctx.guild.roles.everyone).has(P.ViewChannel);
    const names = wanted.length === CATEGORY_IDS.length ? 'All logs' : `${LOG_CATEGORIES[wanted[0]!]} logs`;
    const text = `${names} now go to <#${channel.id}>.`;
    await ctx.reply(open ? warningEmbed(`${text}\nEveryone can see that channel. Logs can contain deleted messages, so a staff-only channel is safer.`) : successEmbed(text));
    return;
  }
  if (!args.bool('create')) throw new UserError('Pick a channel, or set `create` to yes and I will make private ones.');
  const missing = missingCategories(ctx.guild, ctx.app.settings.get(ctx.guild.id, logSettings), wanted);
  if (!missing.length) throw new UserError('Those logs already have a channel.');
  if (missing.includes('message')) assertMayLogMessages(ctx.member, ctx.app.settings.get(ctx.guild.id, logSettings).includePrivateChannels);
  await ctx.defer();
  const made = await stateOf(ctx.app).locks.run(`logs:${ctx.guild.id}`, () => createChannels(ctx, missing));
  await ctx.success(`Created ${Object.keys(made).length} private channel(s): ${Object.values(made).map((id) => `<#${String(id)}>`).join(', ')}`);
}

function view(ctx: Ctx): Promise<unknown> {
  const settings = ctx.app.settings.get(ctx.guild.id, logSettings);
  const lines = CATEGORY_IDS.map((id) => {
    const channelId = settings[id];
    const problem = channelId && logChannelProblem(ctx.guild, channelId);
    return `**${LOG_CATEGORIES[id]}:** ${channelId ? `<#${channelId}>${problem ? ` (not working: ${problem})` : ''}` : 'off'}`;
  });
  lines.push('', `**Messages from private channels:** ${settings.includePrivateChannels ? 'logged' : 'left out'}`);
  return ctx.reply(embed('Logs', lines.join('\n')).setFooter({ text: 'Use logs set to choose a channel' }));
}

async function test(ctx: Ctx, args: Args): Promise<void> {
  const settings = ctx.app.settings.get(ctx.guild.id, logSettings);
  const active = chosen(args).filter((id) => settings[id]);
  if (!active.length) throw new UserError('No log channel is set for that yet.');
  const lines = active.map((id) => { const problem = logChannelProblem(ctx.guild, settings[id]!); return `**${LOG_CATEGORIES[id]}:** ${problem ?? 'test sent'}`; });
  for (const id of active) await stateOf(ctx.app).logs.send(ctx.guild.id, id, logEmbed('changed', `${LOG_CATEGORIES[id]} log test`, ['If you can read this, the log works.']));
  await ctx.reply(embed('Log test', lines.join('\n')));
}

function disable(ctx: Ctx, args: Args): Promise<unknown> {
  const wanted = chosen(args);
  saveAs(ctx.app, ctx.member, logSettings, Object.fromEntries(wanted.map((id) => [id, null])));
  return ctx.success(wanted.length === CATEGORY_IDS.length ? 'All logs are off.' : `${LOG_CATEGORIES[wanted[0]!]} logs are off.`);
}

function includePrivate(ctx: Ctx, args: Args): Promise<unknown> {
  const { includePrivateChannels } = saveAs(ctx.app, ctx.member, logSettings, { includePrivateChannels: args.bool('enabled') ?? false });
  return ctx.success(includePrivateChannels ? 'Message logs now include channels that @everyone can\'t see. Anyone who can read the log channel can read what was deleted there.' : 'Message logs leave out channels that @everyone can\'t see.');
}

export const logsCommand: CommandDef = {
  name: 'logs', description: 'Choose where this server\'s logs go', category: 'community', aliases: ['setlogs', 'autologs', 'createlogs', 'setup-logs', 'mod logs'],
  userPermissions: [P.ManageGuild], defaultSubcommand: 'view',
  subcommands: [
    { name: 'view', description: 'Show the current log channels', execute: view },
    {
      name: 'set', description: 'Send logs to a channel, or create private log channels', cooldown: 5, execute: set,
      options: [
        { ...categoryOption, description: 'Which logs, all of them if empty' },
        { name: 'channel', description: 'Channel that receives the logs', type: 'channel', channelTypes: TEXT_TYPES },
        { name: 'create', description: 'Create private channels for logs that have none', type: 'boolean' },
      ],
    },
    { name: 'test', description: 'Send a test entry', options: [categoryOption], cooldown: 15, execute: test },
    { name: 'private', description: 'Log messages from channels hidden from @everyone too (administrators)', options: [{ name: 'enabled', description: 'On or off', type: 'boolean', required: true }], execute: includePrivate },
    { name: 'disable', description: 'Stop logging', aliases: ['off'], options: [categoryOption], execute: disable },
  ],
};

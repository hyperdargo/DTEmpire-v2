import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import { safeText } from '../../../core/text.js';
import type { CommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { saveAs } from '../save.js';
import { assertTextAllowed } from '../textFilter.js';
import { roomName } from './logic.js';
import { missingRoomPermissions, occupants, sweepRooms } from './service.js';
import { autoroomSettings } from './settings.js';
import { roomsOf } from './store.js';

type Patch = Partial<ReturnType<typeof autoroomSettings.schema.parse>>;
const read = (ctx: Ctx) => ctx.app.settings.get(ctx.guild.id, autoroomSettings);
const save = (ctx: Ctx, patch: Patch) => saveAs(ctx.app, ctx.member, autoroomSettings, patch);

async function setup(ctx: Ctx, args: Args): Promise<void> {
  const problem = missingRoomPermissions(ctx.guild);
  if (problem) throw new UserError(problem);
  const given = args.channel('channel');
  if (given && roomsOf(ctx.app.db, ctx.guild.id).some((room) => room.channelId === given.id)) throw new UserError('That is someone\'s personal room. Pick another voice channel.');
  const hub = given ?? await ctx.guild.channels.create({ name: 'Join to create a room', type: ChannelType.GuildVoice, reason: `Personal rooms set up by ${ctx.user.username}` });
  save(ctx, { hubChannelId: hub.id });
  await ctx.success(`Join <#${hub.id}> to get a personal voice room.`);
}

function view(ctx: Ctx): Promise<unknown> {
  const s = read(ctx), exists = (id: string) => (ctx.guild.channels.cache.has(id) ? `<#${id}>` : 'a deleted channel');
  const problem = s.hubChannelId ? missingRoomPermissions(ctx.guild) : null;
  return ctx.reply(embed('Personal voice rooms', [
    `**Hub:** ${s.hubChannelId ? exists(s.hubChannelId) : 'off, use `autoroom setup`'}`, `**Category:** ${s.categoryId ? exists(s.categoryId) : 'same as the hub'}`,
    `**Name:** ${safeText(s.nameTemplate, 100)}`, `**User limit:** ${s.userLimit || 'none'}`, `**Bitrate:** ${s.bitrate} kbps`, `**New rooms locked:** ${s.private ? 'yes' : 'no'}`,
    `**Open rooms:** ${roomsOf(ctx.app.db, ctx.guild.id).length}`, ...(problem ? [`**Problem:** ${problem}`] : []),
  ].join('\n')));
}

function category(ctx: Ctx, args: Args): Promise<unknown> {
  const channel = args.channel('category');
  save(ctx, { categoryId: channel?.id ?? null });
  return ctx.success(channel ? `New rooms go to **${safeText(channel.name, 100)}**.` : 'New rooms go to the category of the hub.');
}
function name(ctx: Ctx, args: Args): Promise<unknown> {
  assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, args.strReq('template'));
  const { nameTemplate } = save(ctx, { nameTemplate: args.strReq('template') });
  return ctx.success(`New rooms will be named like **${safeText(roomName(nameTemplate, ctx.member.displayName, 1), 100)}**.`);
}
function limit(ctx: Ctx, args: Args): Promise<unknown> {
  const { userLimit } = save(ctx, { userLimit: args.numReq('limit') });
  return ctx.success(userLimit ? `New rooms take ${userLimit} people.` : 'New rooms have no user limit.');
}
function bitrate(ctx: Ctx, args: Args): Promise<unknown> {
  const { bitrate: value } = save(ctx, { bitrate: args.numReq('kbps') });
  const max = Math.floor(ctx.guild.maximumBitrate / 1_000);
  return ctx.success(value > max ? `Saved ${value} kbps. This server allows ${max} kbps, so rooms use that for now.` : `New rooms use ${value} kbps.`);
}
function setPrivate(ctx: Ctx, args: Args): Promise<unknown> {
  save(ctx, { private: args.bool('enabled')! });
  return ctx.success(args.bool('enabled') ? 'New rooms start locked.' : 'New rooms start open.');
}
function list(ctx: Ctx): Promise<unknown> {
  const rooms = roomsOf(ctx.app.db, ctx.guild.id);
  if (!rooms.length) throw new UserError('No personal rooms are open.');
  return ctx.reply(embed('Open rooms', rooms.map((r) => `<#${r.channelId}> owned by <@${r.ownerId}>, ${occupants(ctx.guild, r.channelId).people.length} inside`).join('\n').slice(0, 4_000)));
}
async function cleanup(ctx: Ctx): Promise<void> { await ctx.success(`Deleted ${await sweepRooms(ctx.app, ctx.guild.id)} empty room(s).`); }
function disable(ctx: Ctx): Promise<unknown> {
  save(ctx, { hubChannelId: null });
  return ctx.success('Personal rooms are off. Rooms that are open now stay until they are empty.');
}

export const autoroomCommand: CommandDef = {
  name: 'autoroom', description: 'Give people a personal voice room when they join a hub channel', category: 'community', aliases: ['autovc', 'voicecreator'],
  userPermissions: [P.ManageChannels], defaultSubcommand: 'view',
  subcommands: [
    { name: 'view', description: 'Show the settings', execute: view },
    { name: 'setup', description: 'Choose the hub channel, or let me create one', aliases: ['create'], cooldown: 5, defer: true, execute: setup, options: [{ name: 'channel', description: 'Voice channel to use as hub', type: 'channel', channelTypes: [ChannelType.GuildVoice] }] },
    { name: 'category', description: 'Choose where new rooms go', execute: category, options: [{ name: 'category', description: 'Leave empty to use the hub\'s category', type: 'channel', channelTypes: [ChannelType.GuildCategory] }] },
    { name: 'name', description: 'Set the name of new rooms', execute: name, options: [{ name: 'template', description: 'You can use {username} and {count}', type: 'string', required: true, maxLength: 100 }] },
    { name: 'limit', description: 'Set the user limit of new rooms', execute: limit, options: [{ name: 'limit', description: '0 means no limit', type: 'integer', required: true, min: 0, max: 99 }] },
    { name: 'bitrate', description: 'Set the bitrate of new rooms', execute: bitrate, options: [{ name: 'kbps', description: '8 to 384', type: 'integer', required: true, min: 8, max: 384 }] },
    { name: 'private', description: 'Start new rooms locked', execute: setPrivate, options: [{ name: 'enabled', description: 'On or off', type: 'boolean', required: true }] },
    { name: 'list', description: 'Show open rooms', execute: list },
    { name: 'cleanup', description: 'Delete empty rooms now', cooldown: 10, defer: true, execute: cleanup },
    { name: 'disable', description: 'Turn personal rooms off', aliases: ['delete', 'remove', 'off'], execute: disable },
  ],
};

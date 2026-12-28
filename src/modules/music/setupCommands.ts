import { ChannelType } from 'discord.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { assertCanPost } from '../../core/posting.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { musicOf } from './registry.js';
import { musicSettings, PROFILE_IDS, type MusicSettings, type ProfileId } from './settings.js';

const category = 'music';
const manager = ['ManageGuild'] as const;

function save(ctx: Ctx, patch: Partial<MusicSettings>): Readonly<MusicSettings> {
  musicOf(ctx.app).service.assertOnline();
  return ctx.app.settings.update(ctx.guild.id, musicSettings, patch, ctx.user.id);
}
function read(ctx: Ctx): Readonly<MusicSettings> {
  const { service } = musicOf(ctx.app);
  service.assertOnline();
  return service.settings(ctx.guild.id);
}

const djmode: CommandDef = {
  name: 'djmode', description: 'Keep the music going with similar tracks', category, aliases: ['dj', 'djprofile'], defaultSubcommand: 'status',
  subcommands: [
    { name: 'on', description: 'Add similar tracks when the queue runs out', aliases: ['enable'], userPermissions: manager, execute: (ctx) => { const { djProfile } = save(ctx, { djMode: true }); return ctx.success(`DJ mode is on, profile **${djProfile}**.`); } },
    { name: 'off', description: 'Stop when the queue runs out', aliases: ['disable'], userPermissions: manager, execute: (ctx) => { save(ctx, { djMode: false }); return ctx.success('DJ mode is off.'); } },
    {
      name: 'profile', description: 'Choose what DJ mode plays', userPermissions: manager,
      options: [{ name: 'name', description: 'default follows the last track', type: 'string', required: true, choices: PROFILE_IDS.map((id) => ({ name: id, value: id })) }],
      execute: (ctx, args) => { const { djProfile, djMode } = save(ctx, { djProfile: args.strReq('name') as ProfileId }); return ctx.success(`DJ profile set to **${djProfile}**.${djMode ? '' : ' DJ mode is still off.'}`); },
    },
    { name: 'status', description: 'Show whether DJ mode is on', execute: (ctx) => { const { djMode, djProfile } = read(ctx); return ctx.reply(embed('DJ mode', `${djMode ? 'On' : 'Off'}, profile **${djProfile}**.`)); } },
  ],
};

const setmusicchannel: CommandDef = {
  name: 'setmusicchannel', description: 'Choose a channel where song names play without a prefix', category, aliases: ['setmc', 'setmusic'], userPermissions: manager, defaultSubcommand: 'set',
  subcommands: [
    {
      name: 'set', description: 'Set the music channel, or show the current one',
      options: [{ name: 'channel', description: 'A text channel', type: 'channel', channelTypes: [ChannelType.GuildText] }],
      execute: (ctx, args) => {
        const channel = args.channel('channel');
        if (!channel) return show(ctx);
        if (channel.type !== ChannelType.GuildText) throw new UserError('Pick a text channel.');
        assertCanPost(channel, ctx.member);
        save(ctx, { musicChannelId: channel.id });
        return ctx.success(`Type a song name or \`play <song>\` in <#${channel.id}> and I will play it.`);
      },
    },
    { name: 'off', description: 'Turn the music channel off', aliases: ['disable', 'none'], execute: (ctx) => { save(ctx, { musicChannelId: null }); return ctx.success('The music channel is off.'); } },
  ],
};
function show(ctx: Ctx) {
  const { musicChannelId } = read(ctx);
  const known = musicChannelId && ctx.guild.channels.cache.has(musicChannelId);
  return ctx.reply(embed('Music channel', known ? `<#${musicChannelId}>` : 'Not set.'));
}

export const setupCommands: CommandDef[] = [djmode, setmusicchannel];

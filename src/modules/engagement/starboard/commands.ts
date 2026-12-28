import { ChannelType } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { starboardSettings } from '../settings.js';
import { postableChannel } from '../util.js';
import { parseStarEmoji } from './logic.js';

async function setup(ctx: Ctx, args: Args): Promise<void> {
  const channel = postableChannel(ctx, args.channelReq('channel'));
  const emoji = args.str('emoji');
  if (emoji !== undefined) {
    const id = parseStarEmoji(emoji);
    if (!id) throw new UserError('Pick one emoji.');
    if (/^\d{17,20}$/.test(id) && !ctx.guild.emojis.cache.has(id)) throw new UserError('Use a standard emoji or one from this server.');
  }
  const threshold = args.num('threshold');
  const now = ctx.app.settings.update(ctx.guild.id, starboardSettings, { enabled: true, channel: channel.id, ...(threshold !== undefined && { threshold }), ...(emoji !== undefined && { emoji: emoji.trim() }) }, ctx.user.id);
  await ctx.success(`Messages with ${now.threshold} ${now.emoji} or more will be posted in <#${channel.id}>. Private channels are never reposted, and age-restricted ones only to an age-restricted starboard.`);
}

async function disable(ctx: Ctx): Promise<void> {
  ctx.app.settings.update(ctx.guild.id, starboardSettings, { enabled: false }, ctx.user.id);
  await ctx.success('The starboard is off. Earlier posts stay.');
}

async function view(ctx: Ctx): Promise<void> {
  const config = ctx.app.settings.get(ctx.guild.id, starboardSettings);
  await ctx.reply(embed('Starboard', config.enabled && config.channel ? `Messages with ${config.threshold} ${config.emoji} or more go to <#${config.channel}>.` : 'The starboard is off. Turn it on with `starboard setup` and a channel.'));
}

export const starboardCommand: CommandDef = {
  name: 'starboard',
  description: 'Repost messages that members star',
  category: 'engagement',
  defaultSubcommand: 'view',
  subcommands: [
    { name: 'view', description: 'Show the starboard settings', execute: view },
    {
      name: 'setup', description: 'Turn the starboard on', userPermissions: ['ManageGuild'], execute: setup, options: [
        { name: 'channel', description: 'Where starred messages are posted', type: 'channel', required: true, channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
        { name: 'threshold', description: 'Reactions needed, 3 at first', type: 'integer', min: 1, max: 100 },
        { name: 'emoji', description: 'Emoji to count, a star at first', type: 'string', maxLength: 64 },
      ],
    },
    { name: 'disable', description: 'Turn the starboard off', userPermissions: ['ManageGuild'], execute: disable },
  ],
};

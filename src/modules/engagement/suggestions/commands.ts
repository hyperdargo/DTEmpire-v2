import { ChannelType } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { suggestionSettings } from '../settings.js';
import { assertTextAllowed } from '../textFilter.js';
import { assertBotCan, POST_PERMISSIONS, postableChannel, textChannel } from '../util.js';
import { refreshSuggestion, submitSuggestion, suggestionStore } from './service.js';

const MANAGER = ['ManageGuild'] as const;

async function suggest(ctx: Ctx, args: Args): Promise<void> {
  const text = args.strReq('suggestion').trim();
  if (text.length < 10) throw new UserError('Describe your suggestion in at least 10 characters.');
  const channel = textChannel(ctx.guild, ctx.app.settings.get(ctx.guild.id, suggestionSettings).channel);
  if (!channel) throw new UserError('Suggestions are not set up here. Someone with Manage Server can do it with `suggestions setup`.');
  assertBotCan(channel, POST_PERMISSIONS);
  assertTextAllowed(ctx.app, ctx.member, channel.id, text);
  const { number } = await submitSuggestion(ctx.app, channel, ctx.user.id, text);
  await ctx.success(`Thanks. Your suggestion is #${number} in <#${channel.id}>.`, true);
}

async function setup(ctx: Ctx, args: Args): Promise<void> {
  const channel = args.channel('channel');
  if (!channel) {
    const current = textChannel(ctx.guild, ctx.app.settings.get(ctx.guild.id, suggestionSettings).channel);
    await ctx.reply(current ? `Suggestions go to <#${current.id}>.` : 'No suggestion channel is set. Pick one with `suggestions setup` and a channel.');
    return;
  }
  postableChannel(ctx, channel);
  ctx.app.settings.update(ctx.guild.id, suggestionSettings, { channel: channel.id }, ctx.user.id);
  await ctx.success(`Suggestions will be posted in <#${channel.id}>. Members use \`suggest\`.`);
}

async function disable(ctx: Ctx): Promise<void> {
  ctx.app.settings.update(ctx.guild.id, suggestionSettings, { channel: '' }, ctx.user.id);
  await ctx.success('Suggestions are off. Earlier ones stay where they are.');
}

const review = (status: 'approved' | 'denied') => async (ctx: Ctx, args: Args): Promise<void> => {
  const number = args.numReq('number');
  assertTextAllowed(ctx.app, ctx.member, suggestionStore(ctx.app).get(ctx.guild.id, number)?.channelId ?? ctx.channel.id, args.str('reason'));
  if (!suggestionStore(ctx.app).review(ctx.guild.id, number, status, ctx.user.id, args.str('reason') ?? null, Date.now())) throw new UserError(`There is no suggestion #${number}.`);
  const updated = await refreshSuggestion(ctx.app, ctx.guild.id, number);
  await ctx.success(`Suggestion #${number} is ${status}.${updated ? '' : ' I could not update its message; it may have been deleted.'}`);
};

const number: OptionDef = {
  name: 'number', description: 'The suggestion\'s number', type: 'integer', required: true, min: 1, max: 1_000_000_000,
};
const reason: OptionDef = { name: 'reason', description: 'Shown on the suggestion', type: 'string', maxLength: 500 };

export const suggestCommand: CommandDef = {
  name: 'suggest', description: 'Suggest something for this server', category: 'engagement', aliases: ['suggestion'], cooldown: 30, defer: 'ephemeral',
  options: [{ name: 'suggestion', description: 'Your idea', type: 'string', required: true, maxLength: 1_000 }],
  execute: suggest,
};

export const suggestionsCommand: CommandDef = {
  name: 'suggestions', description: 'Set up and review suggestions', category: 'engagement', userPermissions: MANAGER,
  aliases: ['setsuggestionchannel', 'setsuggest', 'suggestchannel', 'setsuggestions'],
  defaultSubcommand: 'setup',
  subcommands: [
    { name: 'setup', description: 'Choose where suggestions are posted', options: [{ name: 'channel', description: 'Suggestion channel', type: 'channel', channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] }], execute: setup },
    { name: 'disable', description: 'Stop taking suggestions', execute: disable },
    { name: 'approve', aliases: ['accept'], description: 'Approve a suggestion', options: [number, reason], defer: true, execute: review('approved') },
    { name: 'deny', aliases: ['reject'], description: 'Deny a suggestion', options: [number, reason], defer: true, execute: review('denied') },
  ],
};

import { AttachmentBuilder, ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { assertCanPost } from '../../core/posting.js';
import type { CommandDef } from '../../core/types.js';
import { safeMessages } from './output.js';
import { aiFor, MAX_INPUT, MAX_SPEECH_INPUT, type Speaker } from './service.js';
import { aiSettings } from './settings.js';
import { LANGUAGES, parseSpeechFlags, type Language } from './speech.js';
import { requireChat } from './upstream.js';

/** Flags such as "--lang ja --ai " come on top of the text itself. */
const FLAG_ROOM = 30;
const LANGUAGE_PREFIX = 'lang:';
const managers = { userPermissions: ['ManageGuild'] } as const;
const speakerOf = (ctx: Ctx): Speaker => ({ guildId: ctx.guild.id, channelId: ctx.channel.id, userId: ctx.user.id });

async function ask(ctx: Ctx, args: Args): Promise<void> {
  const text = await aiFor(ctx.app).chat(speakerOf(ctx), args.strReq('message'));
  for (const part of safeMessages(text)) await ctx.reply(part);
}

async function setup(ctx: Ctx, args: Args): Promise<void> {
  requireChat(ctx.app);
  const channel = assertCanPost(args.channelReq('channel'), ctx.member);
  ctx.app.settings.update(ctx.guild.id, aiSettings, { channel: channel.id }, ctx.user.id);
  await ctx.success(`I answer every message in <#${channel.id}> now. Messages there are sent to an AI provider, so let members know.`);
}

async function disable(ctx: Ctx): Promise<void> {
  ctx.app.settings.update(ctx.guild.id, aiSettings, { channel: '' }, ctx.user.id);
  await ctx.success('The AI channel is off. `/aichat ask` still works.');
}

async function personality(ctx: Ctx, args: Args): Promise<void> {
  const text = args.str('text') ?? '';
  ctx.app.settings.update(ctx.guild.id, aiSettings, { personality: text }, ctx.user.id);
  await ctx.success(text ? 'Personality saved. It applies from the next message.' : 'Personality cleared. I am back to my usual tone.');
}

async function speak(ctx: Ctx, args: Args): Promise<void> {
  const raw = args.strReq('text');
  const request = ctx.isSlash
    ? { text: raw, language: (args.str('language')?.slice(LANGUAGE_PREFIX.length) ?? 'en') as Language, ai: args.str('ai') !== undefined }
    : parseSpeechFlags(raw);
  const { audio, spoken } = await aiFor(ctx.app).speech(speakerOf(ctx), request.text, request.language, request.ai);
  await ctx.reply({
    ...(request.ai && { content: safeMessages(spoken)[0]?.content }),
    files: [new AttachmentBuilder(audio.data, { name: `speech.${audio.extension}` })],
    allowedMentions: { parse: [], repliedUser: false },
  });
}

export const aiCommands: CommandDef[] = [
  {
    name: 'aichat', description: 'Chat with the AI', category: 'AI', aliases: ['ai', 'chat', 'ask'], defaultSubcommand: 'ask',
    subcommands: [
      { name: 'ask', description: 'Ask the AI something', defer: true, cooldown: 3, execute: ask, options: [{ name: 'message', description: 'Your message', type: 'string', required: true, maxLength: MAX_INPUT }] },
      { name: 'setup', description: 'Choose a channel where the AI answers every message', ...managers, execute: setup, options: [{ name: 'channel', description: 'Channel', type: 'channel', required: true, channelTypes: [ChannelType.GuildText] }] },
      { name: 'disable', description: 'Stop answering in the AI channel', ...managers, execute: disable },
      { name: 'reset', description: 'Forget our conversation in this channel', execute: async (ctx) => {
        const had = aiFor(ctx.app).reset(speakerOf(ctx));
        await ctx.success(had ? 'I forgot our conversation in this channel.' : 'There was nothing to forget in this channel.', true);
      } },
      { name: 'personality', description: 'Set the tone of the AI. Leave empty to clear it', ...managers, execute: personality, options: [{ name: 'text', description: 'Tone and style', type: 'string', maxLength: 500 }] },
    ],
  },
  {
    name: 'tts', description: 'Turn text into an audio file', category: 'AI', aliases: ['texttospeech', 'speak', 'say'], defer: true, cooldown: 10, botPermissions: ['AttachFiles'], execute: speak,
    options: [
      // Prefix parsing matches single words against choices. These names and values are not words anyone
      // would say, so `^tts hi everyone` keeps its first word. Prefix users write --lang and --ai instead.
      { name: 'language', description: 'Language of the text. Default: English', type: 'string', choices: Object.entries(LANGUAGES).map(([code, name]) => ({ name: `${name} (${code})`, value: `${LANGUAGE_PREFIX}${code}` })) },
      { name: 'ai', description: 'Let the AI answer the text, then read the answer out', type: 'string', choices: [{ name: 'Yes, answer it first', value: 'ai:on' }] },
      { name: 'text', description: 'Text to read out, up to 500 characters', type: 'string', required: true, maxLength: MAX_SPEECH_INPUT + FLAG_ROOM },
    ],
  },
];

import { PermissionFlagsBits, type Message } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { replyOrSend } from '../../core/posting.js';
import { TtlMap } from '../../core/ttlMap.js';
import type { MessageHandlerDef } from '../../core/types.js';
import { errorEmbed } from '../../ui/embeds.js';
import { safeMessages } from './output.js';
import { aiFor } from './service.js';
import { aiSettings } from './settings.js';
import { aiConfig } from './upstream.js';

/** One notice per member and half minute, so a flood of messages does not become a flood of replies. */
const noticed = new TtlMap<string, true>(30_000, 10_000);

/** Discord hides the typing sign after 10 seconds. */
const TYPING_MS = 8_000;

/** Shows the typing sign until `work` settles, so a slow answer does not look like silence. */
export async function whileTyping<T>(channel: Pick<Message<true>['channel'], 'sendTyping'>, work: () => Promise<T>): Promise<T> {
  const show = () => { channel.sendTyping().catch(() => undefined); };
  show();
  const timer = setInterval(show, TYPING_MS);
  try { return await work(); } finally { clearInterval(timer); }
}

function shouldAnswer(app: App, message: Message<true>): boolean {
  if (app.settings.get(message.guildId, aiSettings).channel !== message.channelId) return false;
  // Mistyped commands are not questions.
  if (!message.content.trim() || message.content.startsWith(app.dispatcher.prefixFor(message.guildId))) return false;
  if (!aiConfig(app)?.model) return false;
  const me = message.guild.members.me;
  return !!me?.permissionsIn(message.channel).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
}

export async function answerInChannel(app: App, message: Message<true>): Promise<void> {
  try {
    const speaker = { guildId: message.guildId, channelId: message.channelId, userId: message.author.id };
    const text = await whileTyping(message.channel, () => aiFor(app).chat(speaker, message.content));
    const [first, ...rest] = safeMessages(text);
    if (first) await replyOrSend(message, first);
    for (const part of rest) await message.channel.send(part);
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    const key = `${message.guildId}:${message.author.id}`;
    if (noticed.has(key)) return;
    noticed.set(key, true);
    await replyOrSend(message, { embeds: [errorEmbed(err.message)], allowedMentions: { parse: [], repliedUser: false } });
  }
}

/** Answers in the background: a slow provider must not hold up handlers that run later. */
export const aiChannelHandler: MessageHandlerDef = {
  name: 'ai-channel',
  priority: 80,
  run: (app, message) => { if (shouldAnswer(app, message)) app.safely('ai:channel', () => answerInChannel(app, message)); },
};

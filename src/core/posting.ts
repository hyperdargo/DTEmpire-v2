import { DiscordAPIError, type GuildBasedChannel, type GuildMember, type GuildTextBasedChannel, type Message, type MessageCreateOptions, type PermissionResolvable } from 'discord.js';
import { UserError } from './errors.js';
import { permissionNames } from './permissions.js';

/** Permissions the bot lacks for posting an embed in the channel, or null when it can post. */
export function cannotPost(channel: GuildBasedChannel): string | null {
  const me = channel.guild.members.me;
  const needed: PermissionResolvable[] = ['ViewChannel', channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages', 'EmbedLinks'];
  const missing = me ? channel.permissionsFor(me)?.missing(needed) ?? needed : needed;
  return missing.length ? permissionNames(missing as PermissionResolvable) : null;
}

/** Both the bot and the person asking must be able to post there. */
export function assertCanPost(channel: GuildBasedChannel, member: GuildMember): GuildTextBasedChannel {
  if (!channel.isTextBased()) throw new UserError('Pick a text channel.');
  const send = channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages';
  if (!channel.permissionsFor(member)?.has(['ViewChannel', send])) throw new UserError(`You can't send messages in ${channel}.`);
  const missing = cannotPost(channel);
  if (missing) throw new UserError(`I need ${missing} in ${channel}.`);
  return channel;
}

const REPLY_NEEDS_HISTORY = 160002;
/** Replies to a message, or posts normally where the bot may not read history (Discord refuses replies there). */
export async function replyOrSend(message: Message<true>, payload: MessageCreateOptions): Promise<Message<true>> {
  try {
    return await message.reply({ ...payload, failIfNotExists: false });
  } catch (err) {
    if (!isHistoryRefusal(err)) throw err;
    return message.channel.send(payload);
  }
}

const isHistoryRefusal = (err: unknown): boolean => err instanceof DiscordAPIError && err.code === REPLY_NEEDS_HISTORY;

/** Sends `reply`; if Discord refuses it because the bot may not read history there, sends `plain`. */
export async function sendOrPlain(channel: GuildTextBasedChannel, reply: MessageCreateOptions, plain: MessageCreateOptions): Promise<Message<true>> {
  try {
    return await channel.send(reply);
  } catch (err) {
    if (!isHistoryRefusal(err)) throw err;
    return channel.send(plain);
  }
}

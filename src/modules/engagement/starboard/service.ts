import { ChannelType, PermissionFlagsBits, type GuildBasedChannel, type GuildTextBasedChannel, type Message, type MessageReaction, type PartialMessage, type PartialMessageReaction, type EmbedBuilder } from 'discord.js';
import type { App } from '../../../core/app.js';
import type { Db } from '../../../core/db.js';
import { truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import { starboardSettings } from '../settings.js';
import { isPermanent, perApp, SerialRunner, textChannel } from '../util.js';
import { countStars, matchesEmoji, mayRepost } from './logic.js';

export interface StarPost { channelId: string; postChannelId: string; postId: string; stars: number }

export class StarStore {
  constructor(private readonly db: Db) {}
  get(guildId: string, messageId: string): StarPost | undefined {
    return this.db.prepare('SELECT channel_id AS channelId, post_channel_id AS postChannelId, post_id AS postId, stars FROM engagement_starboard WHERE guild_id = ? AND message_id = ?').get(guildId, messageId) as StarPost | undefined;
  }
  save(guildId: string, message: { id: string; authorId: string }, post: StarPost, now: number): void {
    this.db.prepare(`INSERT INTO engagement_starboard (guild_id, message_id, channel_id, author_id, post_channel_id, post_id, stars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(guildId, message.id, post.channelId, message.authorId, post.postChannelId, post.postId, post.stars, now);
  }
  setStars(guildId: string, messageId: string, stars: number): void { this.db.prepare('UPDATE engagement_starboard SET stars = ? WHERE guild_id = ? AND message_id = ?').run(stars, guildId, messageId); }
  remove(guildId: string, messageId: string): void { this.db.prepare('DELETE FROM engagement_starboard WHERE guild_id = ? AND message_id = ?').run(guildId, messageId); }
}

export const starStore = perApp((app) => new StarStore(app.db));
const runner = perApp(() => new SerialRunner());

const isNsfw = (channel: GuildBasedChannel): boolean => {
  const owner = channel.isThread() ? channel.parent : channel;
  // A thread whose parent is unknown counts as age-restricted, so nothing slips through.
  return owner ? 'nsfw' in owner && owner.nsfw : true;
};

/** Everyone in the server can read it: private threads never qualify. */
export function everyoneCanView(channel: GuildBasedChannel): boolean {
  if (channel.isThread() && (channel.type === ChannelType.PrivateThread || !channel.parent)) return false;
  return channel.permissionsFor(channel.guild.roles.everyone)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]) ?? false;
}

/** Entry point for every reaction change. Work for one message never overlaps, so there is one post at most. */
export async function onReaction(app: App, reaction: MessageReaction | PartialMessageReaction): Promise<void> {
  const { guildId } = reaction.message;
  if (!guildId || !matchesEmoji(app.settings.get(guildId, starboardSettings).emoji, reaction.emoji)) return;
  await onStarsChanged(app, reaction.message);
}

export async function onStarsChanged(app: App, message: Message | PartialMessage): Promise<void> {
  const { guildId, channelId, id } = message;
  if (!guildId) return;
  const config = app.settings.get(guildId, starboardSettings);
  if (!config.enabled || !config.channel || channelId === config.channel) return;
  await runner(app).run(`${guildId}:${id}`, () => sync(app, guildId, channelId, id));
}

/** Reads the current state from Discord and brings the starboard post in line with it. */
async function sync(app: App, guildId: string, channelId: string, messageId: string): Promise<void> {
  const config = app.settings.get(guildId, starboardSettings);
  const guild = app.client.guilds.cache.get(guildId);
  const source = guild && textChannel(guild, channelId);
  const board = guild && textChannel(guild, config.channel);
  if (!source || !board) return;
  const everyone = everyoneCanView(source);
  if (!everyone) return;
  const message = await source.messages.fetch({ message: messageId, force: true }).catch((err: unknown) => {
    if (isPermanent(err)) return null;
    throw err;
  });
  if (!message) return;
  const allowed = mayRepost(
    { channelId, parentId: source.parentId, nsfw: isNsfw(source), everyoneCanView: everyone, authorIsBot: message.author.bot || !!message.webhookId, system: message.system },
    { channelId: board.id, nsfw: isNsfw(board), ignoredChannels: config.ignoredChannels },
  );
  if (!allowed) return;
  const stars = await starCount(message, config.emoji);
  const post = starStore(app).get(guildId, messageId);
  if (post) await updatePost(app, guildId, messageId, post, stars, config.emoji);
  else if (stars >= config.threshold) await createPost(app, board, message, stars, config.emoji);
}

async function starCount(message: Message, emoji: string): Promise<number> {
  const reaction = message.reactions.cache.find((r) => matchesEmoji(emoji, r.emoji));
  if (!reaction?.count) return 0;
  const users = await reaction.users.fetch({ limit: 100 });
  return countStars(reaction.count, [...users.values()], message.author.id);
}

const header = (emoji: string, stars: number, channelId: string) => `${emoji} **${stars}** in <#${channelId}>`;

async function createPost(app: App, board: GuildTextBasedChannel, message: Message, stars: number, emoji: string): Promise<void> {
  try {
    const sent = await board.send({ content: header(emoji, stars, message.channelId), embeds: [starEmbed(message)], allowedMentions: { parse: [] } });
    starStore(app).save(board.guild.id, { id: message.id, authorId: message.author.id }, { channelId: message.channelId, postChannelId: board.id, postId: sent.id, stars }, Date.now());
  } catch (err) { app.log.warn({ err, guild: board.guild.id }, 'could not post to the starboard'); }
}

async function updatePost(app: App, guildId: string, messageId: string, post: StarPost, stars: number, emoji: string): Promise<void> {
  if (post.stars === stars) return;
  const guild = app.client.guilds.cache.get(guildId);
  const board = guild && textChannel(guild, post.postChannelId);
  starStore(app).setStars(guildId, messageId, stars);
  // A post that staff deleted stays deleted: the record remains, so it is not posted again.
  await board?.messages.edit(post.postId, { content: header(emoji, stars, post.channelId), allowedMentions: { parse: [] } })
    .catch((err: unknown) => app.log.debug({ err, guild: guildId }, 'could not update starboard post'));
}

/** When the original is deleted its copy goes too. A post being made right now is waited for first. */
export async function onMessageDeleted(app: App, message: Message | PartialMessage): Promise<void> {
  const { guildId, id } = message;
  if (!guildId) return;
  await runner(app).idle(`${guildId}:${id}`);
  const post = starStore(app).get(guildId, id);
  if (!post) return;
  starStore(app).remove(guildId, id);
  const guild = app.client.guilds.cache.get(guildId);
  const board = guild && textChannel(guild, post.postChannelId);
  await board?.messages.delete(post.postId).catch((err: unknown) => app.log.debug({ err, guild: guildId }, 'could not delete starboard post'));
}

export function starEmbed(message: Message): EmbedBuilder {
  const card = embed(undefined, truncate(message.content, 3_500) || undefined)
    .setAuthor({ name: truncate(message.member?.displayName ?? message.author.displayName, 100), iconURL: message.author.displayAvatarURL() })
    .setTimestamp(message.createdTimestamp)
    .addFields({ name: 'Original', value: `[Go to message](${message.url})` });
  const files = [...message.attachments.values()];
  const image = files.find((f) => !f.spoiler && f.contentType?.startsWith('image/'));
  if (image) card.setImage(image.url);
  const others = files.length - (image ? 1 : 0);
  if (others) card.addFields({ name: 'Attachments', value: `${others} more in the original message` });
  return card;
}

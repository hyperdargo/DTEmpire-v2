import type { GuildTextBasedChannel, Message } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import { UserError } from '../../core/errors.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import type { Ctx } from '../../core/context.js';
import { embed } from '../../ui/embeds.js';
import { Debouncer } from './debouncer.js';
import { assertCanPost, cannotPost, locate, NO_PINGS, withLineBreaks } from './shared.js';
import { assertTextAllowed } from './textFilter.js';

const FOOTER = 'Sticky message';
const MAX_STICKIES = 50;
const MAX_TITLE = 200;
const MAX_TEXT = 3500;
export interface Sticky { channel_id: string; guild_id: string; title: string | null; content: string; last_message_id: string | null; created_by: string; created_at: number }

const debouncers = new WeakMap<App, Debouncer>();
function debouncer(app: App): Debouncer {
  const existing = debouncers.get(app);
  if (existing) return existing;
  const created = new Debouncer({ quietMs: 5_000, maxWaitMs: 20_000, gapMs: 15_000 }, (id) => repost(app, id), (err) => app.log.warn({ err }, 'sticky message failed'));
  debouncers.set(app, created);
  return created;
}
export function stopStickies(app: App): void { debouncers.get(app)?.stop(); }

export const getSticky = (app: App, guildId: string, channelId: string): Sticky | undefined => app.db.prepare('SELECT * FROM utility_stickies WHERE channel_id = ? AND guild_id = ?').get(channelId, guildId) as Sticky | undefined;

/** One per channel: setting it again replaces the text and keeps the old post id for cleanup. */
export function saveSticky(app: App, input: { guildId: string; channelId: string; title: string | null; content: string; userId: string }): void {
  app.db.transaction(() => {
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_stickies WHERE guild_id = ? AND channel_id <> ?').get(input.guildId, input.channelId) as { n: number };
    if (n >= MAX_STICKIES) throw new UserError(`This server already has ${MAX_STICKIES} sticky messages.`);
    app.db.prepare('INSERT INTO utility_stickies (channel_id, guild_id, title, content, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (channel_id) DO UPDATE SET title = excluded.title, content = excluded.content, created_by = excluded.created_by, created_at = excluded.created_at')
      .run(input.channelId, input.guildId, input.title, input.content, input.userId, Date.now());
  })();
}

const remove = (channel: GuildTextBasedChannel, messageId: string | null) => (messageId ? channel.messages.delete(messageId).catch(() => undefined) : undefined);

/** Posts the sticky at the bottom, then deletes the older post. */
export async function repost(app: App, channelId: string, force = false): Promise<void> {
  const row = app.db.prepare('SELECT * FROM utility_stickies WHERE channel_id = ?').get(channelId) as Sticky | undefined;
  if (!row) return;
  const place = locate(app, row.guild_id, channelId);
  if (place.state === 'gone') {
    if (app.client.guilds.cache.has(row.guild_id)) app.db.prepare('DELETE FROM utility_stickies WHERE channel_id = ? AND guild_id = ?').run(channelId, row.guild_id);
    return;
  }
  if (place.state !== 'ok' || cannotPost(place.channel)) return;
  const { channel } = place;
  if (!force && row.last_message_id && channel.lastMessageId === row.last_message_id) return;
  const sent = await channel.send({ embeds: [embed(row.title ?? undefined, row.content).setFooter({ text: FOOTER })], allowedMentions: NO_PINGS });
  const kept = app.db.prepare('UPDATE utility_stickies SET last_message_id = ? WHERE channel_id = ? AND last_message_id IS ?').run(sent.id, channelId, row.last_message_id).changes > 0;
  // Removed or reposted by someone else meanwhile: ours is the extra one.
  await remove(channel, kept ? row.last_message_id : sent.id);
}

const isStickyPost = (message: Message): boolean => message.author.id === message.client.user.id && message.embeds[0]?.footer?.text === FOOTER;

export function onStickyMessage(app: App, message: Message): void {
  if (!message.guildId || message.webhookId || isStickyPost(message)) return;
  // Other bots are ignored, or two sticky bots would push each other down forever.
  if (message.author.bot && message.author.id !== message.client.user.id) return;
  if (getSticky(app, message.guildId, message.channelId)) debouncer(app).touch(message.channelId);
}

/** After a restart, catch up on channels that moved on meanwhile. */
export function restoreStickies(app: App): void {
  const rows = app.db.prepare('SELECT channel_id FROM utility_stickies').all() as { channel_id: string }[];
  for (const { channel_id } of rows) debouncer(app).touch(channel_id);
}

async function set(ctx: Ctx, title: string | null, text: string) {
  const channel = assertCanPost(ctx.channel, ctx.member);
  assertTextAllowed(ctx.app, ctx.member, channel.id, title, text);
  saveSticky(ctx.app, { guildId: ctx.guild.id, channelId: channel.id, title, content: withLineBreaks(text), userId: ctx.user.id });
  await ctx.success('Sticky message set. It returns to the bottom shortly after people talk.', true);
  await repost(ctx.app, channel.id, true);
}

/** v2 took embed JSON: `^sticky embed {"title": "Rules", "description": "..."}`. Only the title and text are used. */
export function readStickyJson(content: string): { title: string | null; text: string } | null {
  const start = content.indexOf('{');
  if (start < 0) return null;
  let data: unknown;
  try { data = JSON.parse(content.slice(start)); } catch { throw new UserError('That is not valid JSON. You can also write `sticky embed "Title" Text`.'); }
  const { title, description } = data as { title?: unknown; description?: unknown };
  if (typeof description !== 'string' || !description.trim()) throw new UserError('The JSON needs a `description` with the text.');
  if (title !== undefined && typeof title !== 'string') throw new UserError('The `title` must be text.');
  if ((title?.length ?? 0) > MAX_TITLE || description.length > MAX_TEXT) throw new UserError(`The title can be at most ${MAX_TITLE} characters and the text ${MAX_TEXT}.`);
  return { title: title || null, text: description };
}

function setEmbed(ctx: Ctx, args: Args) {
  const title = args.strReq('title'), text = args.str('text');
  const json = ctx.message && title.startsWith('{') ? readStickyJson(ctx.message.content) : null;
  if (json) return set(ctx, json.title, json.text);
  if (!text) throw new UserError('Write the text after the title, such as `sticky embed "Title" Text`.');
  return set(ctx, title, text);
}

export const stickyCommand: CommandDef = {
  name: 'sticky', description: 'Keeps one message at the bottom of a channel', category: 'utility', aliases: ['stickymessage', 'pinmessage'], userPermissions: ['ManageMessages'], defaultSubcommand: 'view',
  subcommands: [
    { name: 'set', description: 'Sets the sticky message of this channel', aliases: ['add', 'create'], cooldown: 10, options: [{ name: 'text', description: 'The message. Use \\n for a new line', type: 'string', required: true, maxLength: 3500 }], execute: (ctx, args) => set(ctx, null, args.strReq('text')) },
    {
      name: 'embed', description: 'Sets a sticky message with a title', cooldown: 10,
      options: [{ name: 'title', description: 'Title, in quotes when using the prefix', type: 'string', required: true, maxLength: MAX_TITLE }, { name: 'text', description: 'The message. Use \\n for a new line', type: 'string', maxLength: MAX_TEXT }],
      execute: setEmbed,
    },
    {
      name: 'view', description: 'Shows the sticky message of this channel',
      execute: (ctx) => {
        const row = getSticky(ctx.app, ctx.guild.id, ctx.channel.id);
        return ctx.reply({ embeds: [row ? embed(row.title ?? 'Sticky message', row.content) : embed('Sticky message', 'This channel has none. Use `/sticky set`.')], ephemeral: true });
      },
    },
    {
      name: 'remove', description: 'Removes the sticky message of this channel', aliases: ['delete', 'unsticky'],
      execute: async (ctx) => {
        const row = ctx.app.db.prepare('DELETE FROM utility_stickies WHERE channel_id = ? AND guild_id = ? RETURNING last_message_id').get(ctx.channel.id, ctx.guild.id) as { last_message_id: string | null } | undefined;
        if (!row) throw new UserError('This channel has no sticky message.');
        await remove(ctx.channel, row.last_message_id);
        return ctx.success('Sticky message removed.', true);
      },
    },
    {
      name: 'list', description: 'Shows every sticky message in this server',
      execute: (ctx) => {
        const rows = ctx.app.db.prepare('SELECT * FROM utility_stickies WHERE guild_id = ? ORDER BY created_at').all(ctx.guild.id) as Sticky[];
        const shown = rows.filter((r) => ctx.guild.channels.cache.get(r.channel_id)?.permissionsFor(ctx.member)?.has('ViewChannel'));
        return ctx.reply({ embeds: [embed('Sticky messages', truncate(shown.map((r) => `<#${r.channel_id}> ${safeText(r.content.replaceAll('\n', ' '), 60)}`).join('\n') || 'None.', 4096))], ephemeral: true });
      },
    },
  ],
};

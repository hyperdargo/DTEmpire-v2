import type { Message } from 'discord.js';
import type { App } from '../../core/app.js';
import { replyOrSend } from '../../core/posting.js';
import { safeText } from '../../core/text.js';
import { TtlMap } from '../../core/ttlMap.js';
import type { CommandDef, MessageHandlerDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { cannotPost, NO_PINGS, when } from './shared.js';
import { assertTextAllowed } from './textFilter.js';

interface Afk { reason: string; since: number }
/** One notice per away person and channel each minute, so mentions cannot be used to flood. */
const noticed = new TtlMap<string, true>(60_000, 20_000);

export function setAfk(app: App, guildId: string, userId: string, reason: string, now = Date.now()): void {
  app.db.prepare('INSERT INTO utility_afk (guild_id, user_id, reason, since) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET reason = excluded.reason, since = excluded.since').run(guildId, userId, reason, now);
}
export const getAfk = (app: App, guildId: string, userId: string): Afk | undefined => app.db.prepare('SELECT reason, since FROM utility_afk WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as Afk | undefined;
export const clearAfk = (app: App, guildId: string, userId: string): boolean => app.db.prepare('DELETE FROM utility_afk WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0;

async function onMessage(app: App, message: Message<true>): Promise<void> {
  const { guildId, author, channel } = message;
  const back = clearAfk(app, guildId, author.id);
  const away = [...message.mentions.users.values()].filter((u) => u.id !== author.id).slice(0, 10).flatMap((user) => {
    const afk = getAfk(app, guildId, user.id);
    const key = `${channel.id}:${user.id}`;
    if (!afk || noticed.has(key)) return [];
    noticed.set(key, true);
    return [`${safeText(user.displayName, 50)} is away since ${when(afk.since)}: ${safeText(afk.reason)}`];
  }).slice(0, 3);
  const lines = [...(back ? ['Welcome back. You are no longer marked as away.'] : []), ...away];
  if (!lines.length || cannotPost(channel)) return;
  await replyOrSend(message, { embeds: [embed(undefined, lines.join('\n'))], allowedMentions: NO_PINGS });
}
export const afkHandler: MessageHandlerDef = { name: 'afk', priority: 62, run: onMessage };

export const afkCommand: CommandDef = {
  name: 'afk', description: 'Marks you as away until your next message', category: 'utility', cooldown: 10,
  options: [{ name: 'reason', description: 'Shown to people who mention you', type: 'string', maxLength: 200 }],
  execute: (ctx, args) => {
    const reason = args.str('reason') ?? 'Away';
    assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, reason);
    setAfk(ctx.app, ctx.guild.id, ctx.user.id, reason);
    return ctx.success(`You are marked as away: ${safeText(reason)}`);
  },
};

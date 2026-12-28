import type { Guild } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { formatNumber, safeText } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed, warningEmbed } from '../../ui/embeds.js';
import { confirm, paginate } from '../../ui/interactive.js';
import { assertCanPost, cannotPost, NO_PINGS, POST_CHANNELS, when } from './shared.js';

const KEY = 'utility.guild_notice';
export interface NoticeChannels { join: string | null; leave: string | null }

export function getNotice(app: App): NoticeChannels {
  const row = app.db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  const saved = row ? JSON.parse(row.value) as Partial<NoticeChannels> : {};
  return { join: saved.join ?? null, leave: saved.leave ?? null };
}
export function setNotice(app: App, patch: Partial<NoticeChannels>): void {
  app.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify({ ...getNotice(app), ...patch }));
}

export async function sendNotice(app: App, kind: keyof NoticeChannels, guild: Guild): Promise<void> {
  const id = getNotice(app)[kind];
  const channel = id ? app.client.channels.cache.get(id) : undefined;
  if (!channel || channel.isDMBased() || !channel.isTextBased() || cannotPost(channel)) return;
  const card = embed(kind === 'join' ? 'Joined a server' : 'Left a server', `**${safeText(guild.name ?? 'Unknown', 100)}** (${guild.id})`).addFields(
    { name: 'Members', value: formatNumber(guild.memberCount ?? 0), inline: true }, { name: 'Owner', value: guild.ownerId ? `<@${guild.ownerId}>` : 'Unknown', inline: true }, { name: 'Servers now', value: formatNumber(app.client.guilds.cache.size), inline: true },
  );
  await channel.send({ embeds: [card], allowedMentions: NO_PINGS });
}

export const serversCommand: CommandDef = {
  name: 'servers', description: 'Lists the servers the bot is in', category: 'utility', aliases: ['guilds', 'listservers', 'getguilds', 'multiguild', 'serverbatch'], ownerOnly: true,
  execute: (ctx) => {
    const guilds = [...ctx.app.client.guilds.cache.values()].sort((a, b) => b.memberCount - a.memberCount);
    const pages = Array.from({ length: Math.ceil(guilds.length / 10) }, (_, i) => embed(`Servers (${guilds.length})`, guilds.slice(i * 10, i * 10 + 10)
      .map((g, n) => `**${i * 10 + n + 1}. ${safeText(g.name, 80)}** ${g.id}\n${formatNumber(g.memberCount)} members, owner <@${g.ownerId}>${g.joinedTimestamp ? `, joined ${when(g.joinedTimestamp)}` : ''}`).join('\n')));
    return paginate(ctx, pages);
  },
};

const viewNotice = (ctx: Ctx) => { const n = getNotice(ctx.app); return ctx.reply(embed('Server notices', `Joins: ${n.join ? `<#${n.join}>` : 'off'}\nLeaves: ${n.leave ? `<#${n.leave}>` : 'off'}`)); };

const setter = (name: string, description: string, kinds: readonly (keyof NoticeChannels)[]): NonNullable<CommandDef['subcommands']>[number] => ({
  name, description, options: [{ name: 'channel', description: 'A channel in this server', type: 'channel', required: kinds.length === 1, channelTypes: POST_CHANNELS }],
  execute: (ctx, args) => {
    const picked = args.channel('channel');
    if (!picked) return viewNotice(ctx);
    const channel = assertCanPost(picked, ctx.member);
    setNotice(ctx.app, Object.fromEntries(kinds.map((k) => [k, channel.id])));
    return ctx.success(`${kinds.map((k) => (k === 'join' ? 'Join' : 'Leave')).join(' and ')} notices go to ${channel}.`);
  },
});
export const setguildjoinCommand: CommandDef = {
  name: 'setguildjoin', description: 'Notices when the bot joins or leaves a server', category: 'utility', aliases: ['setjoinchannel', 'guildjoinchannel', 'setguildnotify'], ownerOnly: true, defaultSubcommand: 'both',
  subcommands: [
    setter('join', 'Sets the channel for joins', ['join']), setter('leave', 'Sets the channel for leaves', ['leave']), setter('both', 'Sets one channel for both', ['join', 'leave']),
    { name: 'view', description: 'Shows the channels', execute: viewNotice },
    { name: 'disable', description: 'Turns the notices off', execute: (ctx) => { setNotice(ctx.app, { join: null, leave: null }); return ctx.success('Server notices are off.'); } },
    {
      name: 'test', description: 'Sends a sample join notice',
      execute: async (ctx) => { if (!getNotice(ctx.app).join) throw new UserError('Set a join channel first.'); await sendNotice(ctx.app, 'join', ctx.guild); return ctx.success('Sent.'); },
    },
  ],
};

/** Exit code 1 so that panels which only restart after a failure also bring the bot back. */
export async function restartProcess(app: App, exit: (code: number) => void = (code) => process.exit(code)): Promise<void> {
  const force = setTimeout(() => exit(1), 10_000);
  force.unref();
  try { await app.stop(); } catch (err) { app.log.error({ err }, 'shutdown failed'); }
  clearTimeout(force);
  exit(1);
}
export const restartCommand: CommandDef = {
  name: 'restart', description: 'Shuts down cleanly so the panel starts the bot again', category: 'utility', aliases: ['reboot'], ownerOnly: true,
  execute: async (ctx) => {
    if (!(await confirm(ctx, warningEmbed('Restart now? Music stops, everything else continues afterwards. This only comes back if your panel restarts the bot.'), 'Restart'))) return ctx.reply('Cancelled.');
    await ctx.reply('Restarting.').catch(() => undefined);
    ctx.app.log.info({ user: ctx.user.id }, 'restart requested');
    return restartProcess(ctx.app);
  },
};

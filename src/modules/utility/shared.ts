import { ChannelType, DiscordAPIError, type Guild, type GuildBasedChannel, type GuildMember, type GuildTextBasedChannel, type PermissionResolvable } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';

export { assertCanPost, cannotPost } from '../../core/posting.js';
export const POST_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const YEAR = 365 * DAY;

/** Slash text options are one line, so a typed "\n" becomes a real line break. */
export const withLineBreaks = (text: string): string => text.replaceAll('\\n', '\n');
export const when = (ms: number, style: 'R' | 'F' | 'f' | 'D' = 'R'): string => `<t:${Math.floor(ms / 1000)}:${style}>`;
export const NO_PINGS = { parse: [] as never[] };
export const pingOnly = (...users: string[]) => ({ parse: [] as never[], users });

/** Discord said no for a reason that a retry will not change. */
export function isPermanent(err: unknown): boolean {
  return err instanceof DiscordAPIError && err.status >= 400 && err.status < 500 && err.status !== 429;
}

export type Place = { state: 'ok'; guild: Guild; channel: GuildTextBasedChannel } | { state: 'gone' } | { state: 'later' };
/** Finds a stored channel. `later` means a Discord outage, not a deleted channel. */
export function locate(app: App, guildId: string, channelId: string): Place {
  const guild = app.client.guilds.cache.get(guildId);
  if (!guild) return { state: 'gone' };
  if (!guild.available) return { state: 'later' };
  const channel = guild.channels.cache.get(channelId);
  return channel?.isTextBased() ? { state: 'ok', guild, channel } : { state: 'gone' };
}

/** Next run after `now`, skipping the ones missed while the bot was offline. */
export function nextRun(runAt: number, everyMs: number, now: number): number {
  return now < runAt ? runAt : runAt + (Math.floor((now - runAt) / everyMs) + 1) * everyMs;
}

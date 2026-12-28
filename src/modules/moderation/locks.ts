import { ChannelType, PermissionFlagsBits, type GuildBasedChannel, type PermissionOverwriteOptions, type NonThreadGuildBasedChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';

export const LOCKABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia, ChannelType.GuildVoice, ChannelType.GuildStageVoice] as const;
type Flag = keyof typeof PermissionFlagsBits;
const TEXT: readonly Flag[] = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];
const VOICE: readonly Flag[] = ['SendMessages', 'Connect'];

export interface Overwrite { existed: boolean; allow: bigint; deny: bigint }
interface LockRow { existed: number; allow_bits: string; deny_bits: string }

export const lockFlags = (type: ChannelType): readonly Flag[] => (type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice ? VOICE : TEXT);
const maskOf = (flags: readonly Flag[]): bigint => flags.reduce((bits, flag) => bits | PermissionFlagsBits[flag], 0n);
export const isDenied = (overwrite: Overwrite, flags: readonly Flag[]): boolean => (overwrite.deny & maskOf(flags)) === maskOf(flags);

/** What to put back: the saved value of each flag the lock touched. Changes made to other permissions since then are kept. */
export function restorePlan(saved: Overwrite, current: Overwrite, flags: readonly Flag[]): { remove: boolean; options: PermissionOverwriteOptions } {
  const mask = maskOf(flags);
  const allow = (current.allow & ~mask) | (saved.allow & mask);
  const deny = (current.deny & ~mask) | (saved.deny & mask);
  const options = Object.fromEntries(flags.map((flag) => {
    const bit = PermissionFlagsBits[flag];
    return [flag, saved.allow & bit ? true : saved.deny & bit ? false : null];
  }));
  return { remove: !saved.existed && allow === 0n && deny === 0n, options };
}

export function lockable(channel: GuildBasedChannel): NonThreadGuildBasedChannel {
  if (channel.isThread() || !(LOCKABLE as readonly ChannelType[]).includes(channel.type)) throw new UserError('Pick a text, announcement, forum or voice channel.');
  return channel;
}

/** Discord only lets the bot deny what it holds itself, in the server or in the category. */
export function missingToLock(channel: NonThreadGuildBasedChannel): Flag[] {
  const { me } = channel.guild.members;
  if (!me) return [];
  const category = channel.parent?.permissionsFor(me);
  return lockFlags(channel.type).filter((flag) => !me.permissions.has(flag) && !category?.has(flag));
}

function readOverwrite(channel: NonThreadGuildBasedChannel): Overwrite {
  const found = channel.permissionOverwrites.cache.get(channel.guild.id);
  return { existed: !!found, allow: found?.allow.bitfield ?? 0n, deny: found?.deny.bitfield ?? 0n };
}

export async function lockChannel(app: App, channel: NonThreadGuildBasedChannel, actorId: string, reason: string): Promise<void> {
  const flags = lockFlags(channel.type);
  const current = readOverwrite(channel);
  if (isDenied(current, flags)) throw new UserError('That channel is already locked.');
  // A leftover row means someone unlocked by hand, so the present state is the one to come back to.
  app.db.prepare('INSERT INTO moderation_locks (guild_id, channel_id, existed, allow_bits, deny_bits, locked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (guild_id, channel_id) DO UPDATE SET existed = excluded.existed, allow_bits = excluded.allow_bits, deny_bits = excluded.deny_bits, locked_by = excluded.locked_by, created_at = excluded.created_at')
    .run(channel.guild.id, channel.id, current.existed ? 1 : 0, current.allow.toString(), current.deny.toString(), actorId, Date.now());
  try {
    await channel.permissionOverwrites.edit(channel.guild.id, Object.fromEntries(flags.map((flag) => [flag, false])), { reason });
  } catch (err) {
    forgetLock(app, channel.guild.id, channel.id);
    throw err;
  }
}

/** The record goes only after Discord accepted the change, so a failed unlock can be tried again. */
export async function unlockChannel(app: App, channel: NonThreadGuildBasedChannel, reason: string): Promise<void> {
  const row = app.db.prepare('SELECT existed, allow_bits, deny_bits FROM moderation_locks WHERE guild_id = ? AND channel_id = ?').get(channel.guild.id, channel.id) as LockRow | undefined;
  if (!row) throw new UserError('I did not lock that channel, so I don\'t know what to restore. Change its permissions in Discord.');
  const saved: Overwrite = { existed: row.existed === 1, allow: BigInt(row.allow_bits), deny: BigInt(row.deny_bits) };
  const plan = restorePlan(saved, readOverwrite(channel), lockFlags(channel.type));
  if (plan.remove) await channel.permissionOverwrites.delete(channel.guild.id, reason);
  else await channel.permissionOverwrites.edit(channel.guild.id, plan.options, { reason });
  forgetLock(app, channel.guild.id, channel.id);
}

export function forgetLock(app: App, guildId: string, channelId: string): void {
  app.db.prepare('DELETE FROM moderation_locks WHERE guild_id = ? AND channel_id = ?').run(guildId, channelId);
}

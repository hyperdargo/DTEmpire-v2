import { ChannelType, OverwriteType, type Guild } from 'discord.js';
import { z } from 'zod';
import type { App } from '../../../core/app.js';

const bits = z.string().regex(/^\d{1,25}$/);
const roleSchema = z.object({ id: z.string(), name: z.string(), color: z.number().int(), hoist: z.boolean(), mentionable: z.boolean(), permissions: bits, position: z.number().int(), managed: z.boolean() });
const channelSchema = z.object({
  id: z.string(), name: z.string(), type: z.number().int(), parentId: z.string().nullable(), position: z.number().int(), topic: z.string().nullable(), nsfw: z.boolean(), slowmode: z.number().int(),
  bitrate: z.number().int().nullable(), userLimit: z.number().int().nullable(), overwrites: z.array(z.object({ id: z.string(), type: z.enum(['role', 'member']), allow: bits, deny: bits })),
});
export const snapshotSchema = z.object({
  version: z.literal(1), guildId: z.string(), guildName: z.string(),
  /** Top role of the bot when the backup was made: roles from here up were out of its reach. */
  botPosition: z.number().int(),
  server: z.object({ verificationLevel: z.number(), notifications: z.number(), contentFilter: z.number(), afkTimeout: z.number(), locale: z.string() }),
  roles: z.array(roleSchema), channels: z.array(channelSchema),
  /** The bot's own settings of this server, by settings id. */
  settings: z.record(z.string(), z.unknown()),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type RoleSnapshot = z.infer<typeof roleSchema>;
export type ChannelSnapshot = z.infer<typeof channelSchema>;

export const BACKUP_CHANNELS: ReadonlySet<ChannelType> = new Set([ChannelType.GuildCategory, ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia]);

function channelsOf(guild: Guild): ChannelSnapshot[] {
  return [...guild.channels.cache.values()].flatMap((c) => {
    if (c.isThread() || !BACKUP_CHANNELS.has(c.type)) return [];
    const voice = c.isVoiceBased();
    return [{
      id: c.id, name: c.name, type: c.type, parentId: c.parentId, position: c.rawPosition,
      topic: 'topic' in c ? c.topic ?? null : null, nsfw: 'nsfw' in c ? !!c.nsfw : false, slowmode: 'rateLimitPerUser' in c ? c.rateLimitPerUser ?? 0 : 0,
      bitrate: voice ? c.bitrate : null, userLimit: voice ? c.userLimit : null,
      overwrites: [...c.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type === OverwriteType.Role ? 'role' as const : 'member' as const, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() })),
    }];
  }).sort((a, b) => a.position - b.position);
}

export function takeSnapshot(app: App, guild: Guild): Snapshot {
  const rows = app.db.prepare('SELECT module, data FROM guild_settings WHERE guild_id = ?').all(guild.id) as { module: string; data: string }[];
  return {
    version: 1, guildId: guild.id, guildName: guild.name, botPosition: guild.members.me?.roles.highest.position ?? 0,
    server: { verificationLevel: guild.verificationLevel, notifications: guild.defaultMessageNotifications, contentFilter: guild.explicitContentFilter, afkTimeout: guild.afkTimeout, locale: guild.preferredLocale },
    roles: [...guild.roles.cache.values()].filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions.bitfield.toString(), position: r.position, managed: r.managed })),
    channels: channelsOf(guild),
    settings: Object.fromEntries(rows.map((r) => [r.module, JSON.parse(r.data) as unknown])),
  };
}

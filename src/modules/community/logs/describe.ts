import { PermissionsBitField, type EmbedBuilder, type Guild, type GuildBasedChannel, type GuildMember, type PartialGuildMember, type Role } from 'discord.js';
import { safeText } from '../../../core/text.js';
import { COLORS, embed } from '../../../ui/embeds.js';

export type Tone = 'added' | 'removed' | 'changed';
const TONES = { added: COLORS.success, removed: COLORS.error, changed: COLORS.brand } as const;

export const logEmbed = (tone: Tone, title: string, lines: readonly string[]): EmbedBuilder => embed(title, lines.join('\n').slice(0, 2_000) || undefined).setColor(TONES[tone]);
export const who = (user: { id: string; username?: string | null }): string => `<@${user.id}> (${user.username ? `${safeText(user.username, 40)}, ` : ''}\`${user.id}\`)`;
export const change = (label: string, before: unknown, after: unknown): string => `**${label}:** ${show(before)} → ${show(after)}`;

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return safeText(String(value), 200);
}
/** Lines for every labelled value that differs. */
export function diff<T>(before: T, after: T, labels: readonly (readonly [string, (item: T) => unknown])[]): string[] {
  return labels.flatMap(([label, read]) => (read(before) === read(after) ? [] : [change(label, read(before), read(after))]));
}

const permissionList = (bits: bigint) => new PermissionsBitField(bits).toArray().join(', ');
export function roleChanges(before: Role, after: Role): string[] {
  const added = after.permissions.bitfield & ~before.permissions.bitfield, removed = before.permissions.bitfield & ~after.permissions.bitfield;
  return [
    ...diff(before, after, [['Name', (r) => r.name], ['Color', (r) => r.hexColor], ['Shown separately', (r) => r.hoist], ['Mentionable', (r) => r.mentionable]]),
    ...(added ? [`**Permissions added:** ${permissionList(added)}`] : []),
    ...(removed ? [`**Permissions removed:** ${permissionList(removed)}`] : []),
  ];
}

interface ChannelView { name: string; topic?: string | null; nsfw?: boolean; rateLimitPerUser?: number | null; parentId: string | null; bitrate?: number; userLimit?: number }
const overwriteKey = (channel: GuildBasedChannel) => ('permissionOverwrites' in channel
  ? [...channel.permissionOverwrites.cache.values()].map((o) => `${o.id}:${o.allow.bitfield}:${o.deny.bitfield}`).sort().join('|') : '');
export function channelChanges(before: GuildBasedChannel, after: GuildBasedChannel): string[] {
  const lines = diff<ChannelView>(before as ChannelView, after as ChannelView, [
    ['Name', (c) => c.name], ['Topic', (c) => c.topic || null], ['Age restricted', (c) => c.nsfw], ['Slowmode (seconds)', (c) => c.rateLimitPerUser || 0],
    ['Category id', (c) => c.parentId], ['Bitrate', (c) => c.bitrate], ['User limit', (c) => c.userLimit],
  ]);
  return overwriteKey(before) === overwriteKey(after) ? lines : [...lines, 'Permission overrides changed.'];
}

export function memberChanges(before: GuildMember | PartialGuildMember, after: GuildMember): string[] {
  if (before.partial) return [];
  const mentions = (from: GuildMember, other: GuildMember) => [...from.roles.cache.keys()].filter((id) => !other.roles.cache.has(id)).map((id) => `<@&${id}>`).join(', ');
  const added = mentions(after, before), removed = mentions(before, after);
  return [
    ...diff<GuildMember>(before, after, [['Nickname', (m) => m.nickname]]),
    ...(added ? [`**Roles added:** ${added}`] : []),
    ...(removed ? [`**Roles removed:** ${removed}`] : []),
  ];
}

export const guildChanges = (before: Guild, after: Guild): string[] => diff(before, after, [
  ['Name', (g) => g.name], ['Icon', (g) => g.icon], ['Banner', (g) => g.banner], ['Owner', (g) => g.ownerId], ['Vanity link', (g) => g.vanityURLCode], ['Description', (g) => g.description],
  ['Verification level', (g) => g.verificationLevel], ['Content filter', (g) => g.explicitContentFilter], ['Staff 2FA level', (g) => g.mfaLevel],
  ['Inactive channel', (g) => g.afkChannelId], ['System channel', (g) => g.systemChannelId], ['Rules channel', (g) => g.rulesChannelId],
]);

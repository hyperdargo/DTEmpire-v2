import { AuditLogEvent, PermissionFlagsBits, type Guild, type GuildAuditLogsEntry, type GuildTextBasedChannel, type Message, type PartialMessage } from 'discord.js';
import type { App } from '../../../core/app.js';
import { safeText } from '../../../core/text.js';
import { on, type EventDef } from '../../../core/types.js';
import { communityEnabled, stateOf } from '../state.js';
import { channelChanges, guildChanges, logEmbed, memberChanges, roleChanges, who } from './describe.js';
import { isPrivateChannel, isUnlogged, logSettings } from './settings.js';
import type { LogCategory } from '../../../core/services.js';

const send = (app: App, guildId: string, category: LogCategory, ...entry: Parameters<typeof logEmbed>) => stateOf(app).logs.send(guildId, category, logEmbed(...entry));

type AnyMessage = Message | PartialMessage;
function skipMessage(app: App, message: AnyMessage): boolean {
  if (!message.guildId || message.author?.bot || message.webhookId) return true;
  return skipChannel(app, message.guildId, message.channelId, message.channel as GuildTextBasedChannel);
}
function skipChannel(app: App, guildId: string, channelId: string, channel: GuildTextBasedChannel): boolean {
  const settings = app.settings.get(guildId, logSettings);
  if (isUnlogged(settings, channelId, channel.isThread() ? channel.parentId : null)) return true;
  return !settings.includePrivateChannels && isPrivateChannel(channel);
}
function contentLine(label: string, message: AnyMessage): string {
  if (message.partial || message.content === null) return `**${label}:** not available, the message was too old`;
  return message.content ? `**${label}:** ${safeText(message.content, 800)}` : `**${label}:** no text`;
}

export async function logMessageDelete(app: App, message: AnyMessage): Promise<void> {
  if (skipMessage(app, message)) return;
  const files = message.partial ? [] : [...message.attachments.values()].slice(0, 5).map((a) => safeText(a.name, 80));
  await send(app, message.guildId!, 'message', 'removed', 'Message deleted', [
    `**Channel:** <#${message.channelId}>`,
    ...(message.author ? [`**Author:** ${who(message.author)}`] : []),
    contentLine('Content', message),
    ...(files.length ? [`**Files:** ${files.join(', ')}`] : []),
  ]);
}

export async function logMessageEdit(app: App, before: AnyMessage, after: Message): Promise<void> {
  // Link previews also raise this event, without an edit timestamp or a content change.
  if (skipMessage(app, after) || !after.editedTimestamp || (!before.partial && before.content === after.content)) return;
  await send(app, after.guildId!, 'message', 'changed', 'Message edited', [
    `**Channel:** <#${after.channelId}> ([open](${after.url}))`, `**Author:** ${who(after.author)}`, contentLine('Before', before), contentLine('After', after),
  ]);
}

export async function logBulkDelete(app: App, messages: Iterable<AnyMessage>, channel: GuildTextBasedChannel): Promise<void> {
  if (skipChannel(app, channel.guildId, channel.id, channel)) return;
  const all = [...messages];
  const lines = all.filter((m) => !m.partial && m.content && !m.author?.bot).slice(0, 10).map((m) => `${safeText(m.author?.username ?? 'unknown', 32)}: ${safeText(m.content ?? '', 120)}`);
  await send(app, channel.guildId, 'message', 'removed', `${all.length} messages deleted at once`, [`**Channel:** <#${channel.id}>`, ...lines]);
}

const canReadAudit = (guild: Guild) => guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog) ?? false;

/** With View Audit Log we learn who did it; bans made by this bot are already logged as cases. */
export async function logAuditEntry(app: App, entry: GuildAuditLogsEntry, guild: Guild): Promise<void> {
  const titles: Partial<Record<AuditLogEvent, string>> = { [AuditLogEvent.MemberBanAdd]: 'Member banned', [AuditLogEvent.MemberBanRemove]: 'Member unbanned', [AuditLogEvent.MemberKick]: 'Member kicked' };
  const title = titles[entry.action];
  if (!title || !entry.targetId || !communityEnabled(app, guild.id)) return;
  if (entry.executorId === app.client.user?.id && app.services.tryGet('cases')) return;
  await send(app, guild.id, 'moderation', entry.action === AuditLogEvent.MemberBanRemove ? 'added' : 'removed', title, [
    `**Member:** ${who({ id: entry.targetId })}`,
    ...(entry.executorId ? [`**By:** ${who({ id: entry.executorId })}`] : []),
    `**Reason:** ${entry.reason ? safeText(entry.reason, 400) : 'none given'}`,
  ]);
}

/** Joins are logged by joins.ts, which also knows the inviter. */
export const logEvents: EventDef[] = [
  on('messageDelete', logMessageDelete),
  on('messageUpdate', logMessageEdit),
  on('messageDeleteBulk', (app, messages, channel) => logBulkDelete(app, messages.values(), channel)),
  on('guildAuditLogEntryCreate', logAuditEntry),
  on('guildBanAdd', (app, ban) => (canReadAudit(ban.guild) ? undefined : send(app, ban.guild.id, 'moderation', 'removed', 'Member banned', [`**Member:** ${who(ban.user)}`]))),
  on('guildBanRemove', (app, ban) => (canReadAudit(ban.guild) ? undefined : send(app, ban.guild.id, 'moderation', 'added', 'Member unbanned', [`**Member:** ${who(ban.user)}`]))),
  on('guildMemberUpdate', async (app, before, after) => {
    const lines = memberChanges(before, after);
    if (lines.length) await send(app, after.guild.id, 'member', 'changed', 'Member updated', [`**Member:** ${who(after.user)}`, ...lines]);
  }),
  on('roleCreate', (app, role) => send(app, role.guild.id, 'role', 'added', 'Role created', [`${safeText(role.name, 100)} (\`${role.id}\`)`])),
  on('roleDelete', (app, role) => send(app, role.guild.id, 'role', 'removed', 'Role deleted', [`${safeText(role.name, 100)} (\`${role.id}\`)`])),
  on('roleUpdate', async (app, before, after) => {
    const lines = roleChanges(before, after);
    if (lines.length) await send(app, after.guild.id, 'role', 'changed', 'Role updated', [`**Role:** <@&${after.id}> (\`${after.id}\`)`, ...lines]);
  }),
  on('channelCreate', (app, channel) => send(app, channel.guild.id, 'channel', 'added', 'Channel created', [`<#${channel.id}> ${safeText(channel.name, 100)} (\`${channel.id}\`)`])),
  on('channelDelete', async (app, channel) => {
    if (!channel.isDMBased()) await send(app, channel.guild.id, 'channel', 'removed', 'Channel deleted', [`${safeText(channel.name, 100)} (\`${channel.id}\`)`]);
  }),
  on('channelUpdate', async (app, before, after) => {
    if (before.isDMBased() || after.isDMBased()) return;
    const lines = channelChanges(before, after);
    if (lines.length) await send(app, after.guild.id, 'channel', 'changed', 'Channel updated', [`**Channel:** <#${after.id}>`, ...lines]);
  }),
  on('voiceStateUpdate', async (app, before, after) => {
    if (before.channelId === after.channelId) return;
    const settings = app.settings.get(after.guild.id, logSettings);
    if ([before, after].some((s) => s.channelId && isUnlogged(settings, s.channelId, s.channel?.parentId))) return;
    const member = who({ id: after.id, username: after.member?.user.username ?? null });
    if (!before.channelId) return send(app, after.guild.id, 'voice', 'added', 'Joined voice', [`${member} joined <#${after.channelId}>`]);
    if (!after.channelId) return send(app, after.guild.id, 'voice', 'removed', 'Left voice', [`${member} left <#${before.channelId}>`]);
    return send(app, after.guild.id, 'voice', 'changed', 'Moved voice channel', [`${member} moved from <#${before.channelId}> to <#${after.channelId}>`]);
  }),
  on('inviteCreate', async (app, invite) => {
    if (!invite.guild) return;
    await send(app, invite.guild.id, 'invite', 'added', 'Invite created', [
      `**Code:** \`${invite.code}\``, ...(invite.channelId ? [`**Channel:** <#${invite.channelId}>`] : []), ...(invite.inviter ? [`**By:** ${who(invite.inviter)}`] : []),
      `**Uses:** ${invite.maxUses || 'unlimited'}`, `**Expires:** ${invite.expiresTimestamp ? `<t:${Math.floor(invite.expiresTimestamp / 1000)}:R>` : 'never'}`,
    ]);
  }),
  on('inviteDelete', async (app, invite) => { if (invite.guild) await send(app, invite.guild.id, 'invite', 'removed', 'Invite deleted', [`**Code:** \`${invite.code}\``]); }),
  on('guildUpdate', async (app, before, after) => {
    const lines = guildChanges(before, after);
    if (lines.length) await send(app, after.id, 'server', 'changed', 'Server updated', lines);
  }),
];

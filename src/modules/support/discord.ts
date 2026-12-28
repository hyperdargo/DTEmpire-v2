import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, DiscordAPIError, OverwriteType, PermissionFlagsBits, PermissionsBitField, type Guild, type GuildBasedChannel, type OverwriteData, type PermissionResolvable, type TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import { errorEmbed, warningEmbed } from '../../ui/embeds.js';
import { supportSettings } from './settings.js';
import type { Ticket } from './types.js';

const F = PermissionFlagsBits;
const MEMBER_ACCESS = [F.ViewChannel, F.SendMessages, F.ReadMessageHistory, F.AttachFiles, F.EmbedLinks];
const BOT_ACCESS = [...MEMBER_ACCESS, F.ManageChannels];
export const LOG_ACCESS = [F.ViewChannel, F.SendMessages, F.EmbedLinks, F.AttachFiles];

const UNKNOWN_CHANNEL = 10003, MISSING_ACCESS = 50001, MISSING_PERMISSIONS = 50013;
const codeOf = (err: unknown): unknown => (err instanceof DiscordAPIError ? err.code : undefined);
export const isUnknownChannel = (err: unknown): boolean => codeOf(err) === UNKNOWN_CHANNEL;
export const isForbidden = (err: unknown): boolean => codeOf(err) === MISSING_ACCESS || codeOf(err) === MISSING_PERMISSIONS;

export function assertBotCan(guild: Guild, needed: PermissionResolvable, channel?: GuildBasedChannel): void {
  const me = guild.members.me;
  if (!me) throw new UserError('I am still starting up. Try again in a moment.');
  const missing = (channel ? me.permissionsIn(channel) : me.permissions).missing(needed);
  if (missing.length) throw new UserError(`I need ${permissionNames(missing)}${channel ? ` in <#${channel.id}>` : ''} to do that.`);
}
export const assertBotCanOpen = (guild: Guild): void => assertBotCan(guild, BOT_ACCESS);

/** Hidden from everyone except the opener, the staff role and the bot. */
export function ticketOverwrites(guild: Guild, openerId: string, staffRole: string | undefined): OverwriteData[] {
  return [
    { id: guild.id, type: OverwriteType.Role, deny: [F.ViewChannel] },
    { id: openerId, type: OverwriteType.Member, allow: MEMBER_ACCESS },
    { id: guild.client.user.id, type: OverwriteType.Member, allow: BOT_ACCESS },
    ...(staffRole ? [{ id: staffRole, type: OverwriteType.Role, allow: MEMBER_ACCESS }] : []),
  ];
}

export function ticketChannel(guild: Guild, ticket: Ticket): TextChannel | undefined {
  const channel = ticket.channel_id ? guild.channels.cache.get(ticket.channel_id) : undefined;
  return channel?.type === ChannelType.GuildText ? channel : undefined;
}

/** Added members and the opener are the only member overwrites besides the bot. */
export async function setMembersCanWrite(channel: TextChannel, canWrite: boolean): Promise<void> {
  const members = [...channel.permissionOverwrites.cache.values()].filter((o) => o.type === OverwriteType.Member && o.id !== channel.client.user.id);
  for (const { id } of members) await channel.permissionOverwrites.edit(id, { SendMessages: canWrite }, { type: OverwriteType.Member });
}

/** The configured log channel, or why it can't be used. Both are undefined when none is set. */
export function logChannel(app: App, guild: Guild): { channel?: TextChannel; problem?: string } {
  const { logChannel: id } = app.settings.get(guild.id, supportSettings);
  if (!id) return {};
  const channel = guild.channels.cache.get(id);
  if (channel?.type !== ChannelType.GuildText) return { problem: 'the ticket log channel no longer exists.' };
  const missing = guild.members.me?.permissionsIn(channel).missing(LOG_ACCESS) ?? [];
  if (missing.length) return { problem: `I need ${permissionNames(missing)} in <#${id}>.` };
  return { channel };
}
export const everyoneCanSee = (channel: GuildBasedChannel): boolean =>
  (channel.permissionsFor(channel.guild.roles.everyone) ?? new PermissionsBitField()).has(F.ViewChannel);

const button = (id: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
export const openControls = () => [row(button('support:close', 'Close', ButtonStyle.Danger), button('support:claim', 'Claim', ButtonStyle.Secondary))];
export const closedControls = () => [row(button('support:reopen', 'Reopen', ButtonStyle.Secondary), button('support:delete', 'Delete', ButtonStyle.Danger))];
export const deleteConfirm = () => ({ embeds: [warningEmbed('Delete this ticket channel? This can\'t be undone. The transcript is kept.')], components: [row(button('support:delete-yes', 'Delete channel', ButtonStyle.Danger))] });

/** A notice in the ticket channel. Failing to post one never undoes the action it describes. */
export async function notify(app: App, channel: TextChannel, payload: Parameters<TextChannel['send']>[0]): Promise<void> {
  const options = typeof payload === 'string' ? { content: payload } : payload;
  try { await channel.send({ allowedMentions: { parse: [] }, ...options } as Parameters<TextChannel['send']>[0]); } catch (err) { app.log.warn({ err, channel: channel.id }, 'could not post in a ticket channel'); }
}
export const notifyProblem = (app: App, channel: TextChannel, text: string): Promise<void> => notify(app, channel, { embeds: [errorEmbed(text)] });

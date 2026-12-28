import { OverwriteType, type Guild, type GuildMember, type TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { embed } from '../../ui/embeds.js';
import { assertBotCan, notify, ticketChannel } from './discord.js';
import { claimTicket, unclaimTicket } from './store.js';
import { typeSettings } from './settings.js';
import type { Ticket } from './types.js';

/** Discord allows two renames per channel in ten minutes; past that the request would hang. */
const renames = new RateLimiter(2, 600_000);

export function requireChannel(guild: Guild, ticket: Ticket): TextChannel {
  const channel = ticketChannel(guild, ticket);
  if (!channel) throw new UserError('That ticket channel no longer exists.');
  return channel;
}

export async function claim(app: App, guild: Guild, ticket: Ticket, member: GuildMember): Promise<void> {
  if (!claimTicket(app.db, ticket.id, member.id)) throw new UserError('Someone has already claimed this ticket.');
  await notify(app, requireChannel(guild, ticket), { embeds: [embed(undefined, `<@${member.id}> is handling this ticket.`)] });
}

export async function unclaim(app: App, guild: Guild, ticket: Ticket): Promise<void> {
  if (!ticket.claimed_by || !unclaimTicket(app.db, ticket.id, ticket.claimed_by)) throw new UserError('Nobody has claimed this ticket.');
  await notify(app, requireChannel(guild, ticket), { embeds: [embed(undefined, 'This ticket is free to claim again.')] });
}

export async function addMember(app: App, guild: Guild, ticket: Ticket, target: GuildMember): Promise<void> {
  const channel = requireChannel(guild, ticket);
  if (target.user.bot) throw new UserError('Bots can\'t be added to a ticket.');
  if (channel.permissionOverwrites.cache.has(target.id)) throw new UserError('That member is already in this ticket.');
  const { staffRole } = app.settings.get(guild.id, typeSettings[ticket.type]);
  if (staffRole && target.roles.cache.has(staffRole)) throw new UserError('That member can already see this ticket.');
  assertBotCan(guild, ['ManageRoles'], channel);
  await channel.permissionOverwrites.edit(target.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true }, { type: OverwriteType.Member });
  await notify(app, channel, { content: `<@${target.id}> was added to this ticket.`, allowedMentions: { users: [target.id] } });
}

/** Works for people who have left the server too, so it takes an ID. */
export async function removeMember(app: App, guild: Guild, ticket: Ticket, targetId: string): Promise<void> {
  const channel = requireChannel(guild, ticket);
  if (targetId === ticket.user_id) throw new UserError('The person who opened the ticket can\'t be removed. Close it instead.');
  if (targetId === guild.client.user.id) throw new UserError('I need to stay in the ticket.');
  if (channel.permissionOverwrites.cache.get(targetId)?.type !== OverwriteType.Member) throw new UserError('That member was not added to this ticket.');
  assertBotCan(guild, ['ManageRoles'], channel);
  await channel.permissionOverwrites.delete(targetId);
}

export function channelName(input: string): string {
  const name = input.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
  if (!name) throw new UserError('Use letters or numbers in the name.');
  return name;
}

export async function rename(guild: Guild, ticket: Ticket, input: string): Promise<string> {
  const channel = requireChannel(guild, ticket);
  const name = channelName(input);
  assertBotCan(guild, ['ManageChannels'], channel);
  const wait = renames.take(channel.id);
  if (wait) throw new UserError(`Discord limits renames. Try again in ${Math.ceil(wait / 60_000)} minutes.`);
  await channel.setName(name);
  return name;
}

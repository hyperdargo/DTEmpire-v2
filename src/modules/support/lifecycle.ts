import { SnowflakeUtil, type Guild } from 'discord.js';
import type { App } from '../../core/app.js';
import { on, type EventDef, type IntervalDef, type MessageHandlerDef } from '../../core/types.js';
import { warningEmbed } from '../../ui/embeds.js';
import { closeTicket, forgetChannel, rearmDelete } from './close.js';
import { notify, ticketChannel } from './discord.js';
import { supportSettings } from './settings.js';
import { dropStaleReservations, guildsWithOpenTickets, guildsWithTranscripts, idleTickets, openTicketsOf, pruneTranscripts, ticketByChannel, ticketsWithChannel, touchTicket, wroteLater } from './store.js';
import type { Ticket } from './types.js';

const HOUR = 3_600_000;

/** One ticket failing must not stop the others. */
async function closeQuietly(app: App, guild: Guild, ticket: Ticket, reason: string): Promise<void> {
  try { await closeTicket(app, guild, ticket, null, reason); } catch (err) { app.log.warn({ err, ticket: ticket.id }, 'automatic close failed'); }
}

export async function openerLeft(app: App, guild: Guild, userId: string): Promise<void> {
  const { closeOnLeave } = app.settings.get(guild.id, supportSettings);
  for (const ticket of openTicketsOf(app.db, guild.id, userId)) {
    if (closeOnLeave) { await closeQuietly(app, guild, ticket, 'The opener left the server'); continue; }
    const channel = ticketChannel(guild, ticket);
    if (channel) await notify(app, channel, { embeds: [warningEmbed('The person who opened this ticket left the server.')] });
  }
}

export const supportEvents: EventDef[] = [
  on('guildMemberRemove', (app, member) => openerLeft(app, member.guild, member.id)),
  on('channelDelete', (app, channel) => {
    const ticket = 'guildId' in channel ? ticketByChannel(app.db, channel.guildId, channel.id) : undefined;
    if (ticket) forgetChannel(app, ticket);
  }),
];

export const activityHandler: MessageHandlerDef = { name: 'support-activity', priority: 60, run: (app, message) => touchTicket(app.db, message.guildId, message.channelId) };

/** Messages sent while the bot was offline never reached the activity handler, but the channel knows its last one. */
function wroteMeanwhile(app: App, guild: Guild, ticket: Ticket, before: number): boolean {
  const last = ticketChannel(guild, ticket)?.lastMessageId;
  const at = last ? SnowflakeUtil.timestampFrom(last) : 0;
  if (at > ticket.last_activity_at) wroteLater(app.db, ticket.id, at);
  return at >= before;
}

export async function closeIdle(app: App, now = Date.now()): Promise<void> {
  const module = app.registry.modules.find((m) => m.id === 'support');
  for (const guildId of guildsWithOpenTickets(app.db)) {
    const guild = app.client.guilds.cache.get(guildId);
    const { autoCloseHours } = app.settings.get(guildId, supportSettings);
    if (!guild?.available || !autoCloseHours || (module && !app.dispatcher.moduleEnabled(guildId, module))) continue;
    const before = now - autoCloseHours * HOUR;
    for (const ticket of idleTickets(app.db, guildId, before)) if (!wroteMeanwhile(app, guild, ticket, before)) await closeQuietly(app, guild, ticket, `No messages for ${autoCloseHours} hours`);
  }
}

export function pruneOld(app: App, now = Date.now()): void {
  for (const guildId of guildsWithTranscripts(app.db)) pruneTranscripts(app.db, guildId, now - app.settings.get(guildId, supportSettings).transcriptDays * 24 * HOUR);
}

/** Catches up with channels deleted while the bot was offline, and with deletions that lost their timer. */
export function reconcile(app: App): void {
  dropStaleReservations(app.db);
  for (const ticket of ticketsWithChannel(app.db)) {
    const guild = app.client.guilds.cache.get(ticket.guild_id);
    if (!guild?.available) continue;
    if (guild.channels.cache.has(ticket.channel_id ?? '')) rearmDelete(app, ticket); else forgetChannel(app, ticket);
  }
}

export const supportIntervals: IntervalDef[] = [
  { name: 'auto-close', everyMs: 600_000, run: (app) => closeIdle(app) },
  { name: 'prune-transcripts', everyMs: 6 * HOUR, run: (app) => pruneOld(app) },
];

import { AttachmentBuilder, DiscordAPIError, type EmbedBuilder, type Guild, type TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { isOutage, OutageError, UserError } from '../../core/errors.js';
import type { Job } from '../../core/scheduler.js';
import { safeText } from '../../core/text.js';
import { COLORS, embed } from '../../ui/embeds.js';
import { storeTranscript } from './collect.js';
import { assertBotCan, closedControls, isForbidden, isUnknownChannel, logChannel, notify, notifyProblem, openControls, setMembersCanWrite, ticketChannel } from './discord.js';
import { supportSettings } from './settings.js';
import { loadTranscript, markClosed, markDeleted, markGone, markReopened, ticketById, undoDeleted } from './store.js';
import { renderHtml, renderText, type Transcript } from './transcript.js';
import { TYPE_NAMES, type Ticket } from './types.js';

export const DELETE_JOB = 'support.delete';
const deleteKey = (id: number): string => `${DELETE_JOB}:${id}`;
const inSeconds = (ms: number): number => Math.floor(ms / 1000);

export function transcriptFiles(transcript: Transcript): AttachmentBuilder[] {
  const name = `ticket-${transcript.number}`;
  return [
    new AttachmentBuilder(Buffer.from(renderHtml(transcript)), { name: `${name}.html` }),
    new AttachmentBuilder(Buffer.from(renderText(transcript)), { name: `${name}.txt` }),
  ];
}

function summary(ticket: Ticket): EmbedBuilder {
  return embed(`Ticket ${ticket.number} closed`).setColor(COLORS.neutral).addFields(
    { name: 'Type', value: TYPE_NAMES[ticket.type], inline: true },
    { name: 'Opened by', value: `<@${ticket.user_id}>`, inline: true },
    { name: 'Closed by', value: ticket.closed_by ? `<@${ticket.closed_by}>` : 'Automatic', inline: true },
    { name: 'Reason', value: safeText(ticket.close_reason || 'None given', 400) },
  );
}

/** Returns a sentence when staff need to fix something. */
async function deliver(app: App, guild: Guild, ticket: Ticket, transcript: Transcript | undefined): Promise<string | undefined> {
  const { channel, problem } = logChannel(app, guild);
  const files = transcript ? transcriptFiles(transcript) : [];
  let failed = problem;
  if (channel) {
    try { await channel.send({ embeds: [summary(ticket)], files, allowedMentions: { parse: [] } }); } catch (err) {
      app.log.warn({ err, guild: guild.id, ticket: ticket.id }, 'could not post a transcript');
      failed = 'Discord refused the upload.';
    }
  } else await app.services.tryGet('logs')?.send(guild.id, 'ticket', summary(ticket));
  if (transcript && app.settings.get(guild.id, supportSettings).dmTranscript) {
    const user = await app.client.users.fetch(ticket.user_id).catch(() => undefined);
    // Closed DMs are normal and not worth a log entry.
    await user?.send({ content: `Your ticket ${ticket.number} in ${safeText(guild.name, 100)} was closed. Here is the transcript.`, files: transcriptFiles(transcript), allowedMentions: { parse: [] } }).catch(() => undefined);
  }
  return failed && `I could not post the transcript in the log channel: ${failed}`;
}

/** The state change and the deletion timer commit together; everything after that may fail without losing the ticket. */
function commitClose(app: App, ticket: Ticket, by: string | null, reason: string): number | null {
  const minutes = app.settings.get(ticket.guild_id, supportSettings).deleteAfterMinutes;
  const deleteAt = minutes > 0 ? Date.now() + minutes * 60_000 : null;
  app.db.transaction(() => {
    if (!markClosed(app.db, ticket.id, by, reason)) throw new UserError('This ticket is already closed.');
    if (deleteAt !== null) scheduleDelete(app, ticket, deleteAt);
  })();
  return deleteAt;
}

export async function closeTicket(app: App, guild: Guild, ticket: Ticket, by: string | null, reason: string): Promise<void> {
  const deleteAt = commitClose(app, ticket, by, reason);
  const closed = ticketById(app.db, guild.id, ticket.id) ?? ticket;
  const channel = ticketChannel(guild, ticket);
  if (!channel) { markGone(app.db, ticket.id); app.scheduler.cancel(deleteKey(ticket.id)); return; }
  const problems: string[] = [];
  try { await setMembersCanWrite(channel, false); } catch (err) {
    if (!isForbidden(err)) app.log.warn({ err, ticket: ticket.id }, 'could not lock a ticket channel');
    problems.push('I could not lock this channel. I need **Manage Roles** here.');
  }
  let transcript: Transcript | undefined;
  try { transcript = await storeTranscript(app, guild, closed, channel); } catch (err) {
    app.log.warn({ err, ticket: ticket.id }, 'could not save a transcript');
    problems.push('I could not save the transcript. I will try again before the channel is deleted.');
  }
  const undelivered = await deliver(app, guild, closed, transcript);
  if (undelivered) problems.push(undelivered);
  if (ticketById(app.db, guild.id, ticket.id)?.status !== 'closed') return; // reopened meanwhile
  const when = deleteAt === null ? 'Staff can reopen or delete it.' : `The channel is deleted <t:${inSeconds(deleteAt)}:R>. Staff can reopen it until then.`;
  await notify(app, channel, { embeds: [summary(closed).setDescription([when, ...problems].join('\n'))], components: closedControls() });
}

export async function reopenTicket(app: App, guild: Guild, ticket: Ticket, by: string): Promise<void> {
  const channel = ticketChannel(guild, ticket);
  if (!channel) { markGone(app.db, ticket.id); throw new UserError('That ticket channel no longer exists.'); }
  const opener = await guild.members.fetch(ticket.user_id).catch((err: unknown) => { if (isOutage(err)) throw err; return undefined; });
  if (!opener) throw new UserError('The person who opened this ticket is no longer in the server.');
  const { maxOpenPerType } = app.settings.get(guild.id, supportSettings);
  if (!markReopened(app.db, ticket, maxOpenPerType)) throw new UserError('This ticket is not closed any more.');
  app.scheduler.cancel(deleteKey(ticket.id));
  try { await setMembersCanWrite(channel, true); } catch (err) {
    app.log.warn({ err, ticket: ticket.id }, 'could not unlock a ticket channel');
    await notifyProblem(app, channel, 'I could not let members write here again. I need **Manage Roles** in this channel.');
  }
  await notify(app, channel, { embeds: [embed('Ticket reopened', `Reopened by <@${by}>.`)], components: openControls() });
}

function scheduleDelete(app: App, ticket: Ticket, at: number): void {
  app.scheduler.schedule(DELETE_JOB, at, { ticketId: ticket.id }, { guildId: ticket.guild_id, key: deleteKey(ticket.id) });
}

/** Restores the deletion timer of a closed ticket that lost it, for example after repeated errors. */
export function rearmDelete(app: App, ticket: Ticket, now = Date.now()): void {
  const minutes = app.settings.get(ticket.guild_id, supportSettings).deleteAfterMinutes;
  if (ticket.status !== 'closed' || minutes === 0 || app.db.prepare('SELECT 1 FROM jobs WHERE unique_key = ?').get(deleteKey(ticket.id))) return;
  const planned = (ticket.closed_at ?? now) + minutes * 60_000;
  // An overdue channel gets the full delay again, so staff see it before it goes.
  scheduleDelete(app, ticket, planned > now ? planned : now + minutes * 60_000);
}

/** Closes first when needed, so a transcript always exists, then lets the scheduler delete the channel. */
export async function requestDelete(app: App, guild: Guild, ticket: Ticket, by: string): Promise<void> {
  const channel = ticketChannel(guild, ticket);
  if (channel) assertBotCan(guild, 'ManageChannels', channel);
  if (ticket.status === 'open') await closeTicket(app, guild, ticket, by, 'Deleted by staff');
  const current = ticketById(app.db, guild.id, ticket.id);
  if (current?.status === 'closed') scheduleDelete(app, current, Date.now());
}

/** Safe to run twice: only a closed ticket is deleted, and a missing channel counts as done. */
export async function runDeleteJob(app: App, job: Job): Promise<void> {
  const ticketId = (job.payload as { ticketId?: unknown }).ticketId;
  const guild = job.guildId ? app.client.guilds.cache.get(job.guildId) : undefined;
  const ticket = job.guildId && typeof ticketId === 'number' ? ticketById(app.db, job.guildId, ticketId) : undefined;
  if (!guild || ticket?.status !== 'closed') return;
  if (!guild.available) throw new OutageError('Guild is unavailable');
  const channel = ticketChannel(guild, ticket);
  if (!channel) { markGone(app.db, ticket.id); return; }
  try {
    // A transcript from before a reopen is out of date.
    if ((loadTranscript(app.db, guild.id, ticket.id)?.created_at ?? 0) < (ticket.closed_at ?? 0)) await deliver(app, guild, ticket, await storeTranscript(app, guild, ticket, channel));
    if (!markDeleted(app.db, ticket.id)) return;
    await channel.delete(`Ticket ${ticket.number} closed`);
  } catch (err) {
    if (isUnknownChannel(err)) { markGone(app.db, ticket.id); return; }
    undoDeleted(app.db, ticket.id);
    if (!(err instanceof DiscordAPIError) || !isForbidden(err)) throw err;
    app.log.warn({ guild: guild.id, ticket: ticket.id }, 'missing permission to delete a ticket channel');
    await notifyProblem(app, channel, 'I can\'t delete this channel. I need **View Channel**, **Read Message History** and **Manage Channels** here.');
  }
}

export function forgetChannel(app: App, ticket: Ticket): void {
  if (markGone(app.db, ticket.id)) app.scheduler.cancel(deleteKey(ticket.id));
}

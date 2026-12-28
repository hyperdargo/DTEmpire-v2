import type { GuildMember, GuildTextBasedChannel, PermissionResolvable } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatDuration } from '../../core/duration.js';
import { isOutage, OutageError, UserError } from '../../core/errors.js';
import type { Job } from '../../core/scheduler.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { assertCanPost, cannotPost, HOUR, isPermanent, locate, nextRun, NO_PINGS, pingOnly, when, withLineBreaks, YEAR } from './shared.js';
import { assertTextAllowed } from './textFilter.js';
import { parseWhen } from './when.js';

export const MAX_REMINDERS = 25;
/** Per server, for reminders posted in its channels. */
export const MAX_CHANNEL_REMINDERS = 100;
const JOB = 'utility.remind';
const LAST_ATTEMPT = 4;

export interface Reminder { id: number; user_id: string; guild_id: string; channel_id: string; text: string; run_at: number; repeat_ms: number | null; deliver: 'dm' | 'here'; created_at: number }
export interface NewReminder { userId: string; guildId: string; channelId: string; text: string; runAt: number; repeatMs?: number | undefined; deliver: 'dm' | 'here' }

const plan = (app: App, id: number, guildId: string, runAt: number) => app.scheduler.schedule(JOB, runAt, { id, runAt }, { guildId, key: `${JOB}:${id}` });

export function createReminder(app: App, input: NewReminder, now = Date.now()): number {
  if (input.repeatMs !== undefined && (input.repeatMs < HOUR || input.repeatMs > YEAR)) throw new UserError('A repeat must be between 1 hour and 365 days.');
  return app.db.transaction(() => {
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_reminders WHERE user_id = ?').get(input.userId) as { n: number };
    if (n >= MAX_REMINDERS) throw new UserError(`You already have ${MAX_REMINDERS} reminders. Delete one first.`);
    if (input.deliver === 'here') {
      const { n: here } = app.db.prepare("SELECT COUNT(*) AS n FROM utility_reminders WHERE guild_id = ? AND deliver = 'here'").get(input.guildId) as { n: number };
      if (here >= MAX_CHANNEL_REMINDERS) throw new UserError(`This server already has ${MAX_CHANNEL_REMINDERS} channel reminders. Choose DM instead.`);
    }
    const { lastInsertRowid } = app.db.prepare('INSERT INTO utility_reminders (user_id, guild_id, channel_id, text, run_at, repeat_ms, deliver, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.userId, input.guildId, input.channelId, input.text, input.runAt, input.repeatMs ?? null, input.deliver, now);
    const id = Number(lastInsertRowid);
    plan(app, id, input.guildId, input.runAt);
    return id;
  })();
}
export const listReminders = (app: App, userId: string): Reminder[] => app.db.prepare('SELECT * FROM utility_reminders WHERE user_id = ? ORDER BY run_at').all(userId) as Reminder[];
export function deleteReminder(app: App, userId: string, id: number): boolean {
  const gone = app.db.prepare('DELETE FROM utility_reminders WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  if (gone) app.scheduler.cancel(`${JOB}:${id}`);
  return gone;
}

/** Moves a repeating reminder on, or removes a finished one. */
function finish(app: App, row: Reminder, now: number): void {
  if (row.repeat_ms === null) { app.db.prepare('DELETE FROM utility_reminders WHERE id = ?').run(row.id); return; }
  const next = nextRun(row.run_at, row.repeat_ms, now);
  app.db.transaction(() => {
    app.db.prepare('UPDATE utility_reminders SET run_at = ? WHERE id = ?').run(next, row.id);
    plan(app, row.id, row.guild_id, next);
  })();
}

/** Rights can change between setting a reminder and sending it, so the author is checked as if posting it now. */
function authorMayPost(app: App, row: Reminder, member: GuildMember, channel: GuildTextBasedChannel, now: number): boolean {
  const needed: PermissionResolvable[] = ['ViewChannel', channel.isThread() ? 'SendMessagesInThreads' : 'SendMessages', ...(row.repeat_ms && row.deliver === 'here' ? ['ManageMessages'] as const : [])];
  if ((member.communicationDisabledUntilTimestamp ?? 0) > now || !channel.permissionsFor(member)?.has(needed)) return false;
  return row.deliver !== 'here' || !app.services.tryGet('textFilter')?.check(member, channel.id, row.text);
}
async function sendHere(app: App, row: Reminder, body: Parameters<typeof buildBody>[1], now: number): Promise<boolean> {
  const place = locate(app, row.guild_id, row.channel_id);
  if (place.state === 'later') throw new OutageError('Guild is unavailable');
  if (place.state === 'gone' || cannotPost(place.channel)) return false;
  const member = await place.guild.members.fetch(row.user_id).catch((err: unknown) => { if (isPermanent(err)) return null; throw err; });
  if (!member || !authorMayPost(app, row, member, place.channel, now)) return false;
  await place.channel.send(buildBody(row, body, true));
  return true;
}
function buildBody(row: Reminder, kind: 'full' | 'notice', isPublic: boolean) {
  const text = kind === 'full' ? (isPublic ? truncate(safeText(row.text, 3900), 4096) : truncate(row.text, 3900)) : `I could not send you reminder #${row.id} by DM. Allow DMs from server members to get the next one.`;
  const card = embed('Reminder', text);
  if (kind === 'full') card.setFooter({ text: row.repeat_ms ? `Repeats every ${formatDuration(row.repeat_ms)}. Stop it with /remind delete ${row.id}` : 'Set by you' }).setTimestamp(row.created_at);
  return { content: `<@${row.user_id}>`, embeds: [card], allowedMentions: pingOnly(row.user_id) };
}
async function sendDm(app: App, row: Reminder): Promise<boolean> {
  try {
    const user = await app.client.users.fetch(row.user_id);
    await user.send({ ...buildBody(row, 'full', false), content: undefined });
    return true;
  } catch (err) { if (isPermanent(err)) return false; throw err; }
}

/** The private text goes only where the author asked. If a DM fails, the channel gets a notice without it. */
export async function runReminder(app: App, job: Pick<Job, 'payload' | 'attempts'>, now = Date.now()): Promise<void> {
  const { id, runAt } = job.payload as { id: number; runAt: number };
  const row = app.db.prepare('SELECT * FROM utility_reminders WHERE id = ?').get(id) as Reminder | undefined;
  if (!row || row.run_at !== runAt) return;
  try {
    if (row.deliver === 'here') { if (!(await sendHere(app, row, 'full', now))) await sendDm(app, row); }
    else if (!(await sendDm(app, row))) await sendHere(app, row, 'notice', now);
  } catch (err) {
    if (isOutage(err) || (!isPermanent(err) && job.attempts < LAST_ATTEMPT)) throw err;
    app.log.warn({ err, reminder: id }, 'reminder could not be delivered');
  }
  // Deleted while sending: do not bring it back.
  if (app.db.prepare('SELECT 1 FROM utility_reminders WHERE id = ?').get(id)) finish(app, row, now);
}

/** Rows without a timer (imported, or given up on) get one again. */
export function restoreReminders(app: App): void {
  const rows = app.db.prepare(`SELECT * FROM utility_reminders r WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE unique_key = '${JOB}:' || r.id)`).all() as Reminder[];
  for (const row of rows) plan(app, row.id, row.guild_id, row.run_at);
}

export const remindCommand: CommandDef = {
  name: 'remind', description: 'Reminds you about something later', category: 'utility', aliases: ['reminder'], defaultSubcommand: 'create',
  subcommands: [
    {
      name: 'create', description: 'Sets a reminder', cooldown: 5,
      options: [
        { name: 'when', description: 'A delay like 2h, or a UTC date like 2026-05-31 20:00', type: 'string', required: true, maxLength: 40 },
        { name: 'repeat', description: 'Repeat every, at least 1h', type: 'duration' },
        { name: 'deliver', description: 'Where to remind you (default: DM)', type: 'string', choices: [{ name: 'DM', value: 'dm' }, { name: 'This channel', value: 'here' }] },
        { name: 'text', description: 'What to remind you about', type: 'string', required: true, maxLength: 1500 },
      ],
      execute: (ctx, args) => {
        const runAt = parseWhen(args.strReq('when'), Date.now(), YEAR);
        const repeatMs = args.duration('repeat');
        const deliver = args.str('deliver') === 'here' ? 'here' : 'dm';
        const text = withLineBreaks(args.strReq('text'));
        if (deliver === 'here') {
          assertCanPost(ctx.channel, ctx.member);
          if (repeatMs && !ctx.channel.permissionsFor(ctx.member)?.has('ManageMessages')) throw new UserError('Repeating reminders in a channel need **Manage Messages**. Choose DM instead.');
          assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, text);
        }
        const id = createReminder(ctx.app, { userId: ctx.user.id, guildId: ctx.guild.id, channelId: ctx.channel.id, text, runAt, repeatMs, deliver });
        return ctx.success(`Reminder #${id} is set for ${when(runAt, 'f')} (${when(runAt)})${repeatMs ? `, then every ${formatDuration(repeatMs)}` : ''}. I'll ${deliver === 'dm' ? 'DM you' : 'ping you here'}.`, true);
      },
    },
    {
      name: 'list', description: 'Shows your reminders',
      execute: (ctx) => {
        const rows = listReminders(ctx.app, ctx.user.id);
        const lines = rows.map((r) => `**#${r.id}** ${when(r.run_at)}${r.repeat_ms ? `, every ${formatDuration(r.repeat_ms)}` : ''}: ${r.guild_id === ctx.guild.id || ctx.isSlash ? safeText(r.text.replaceAll('\n', ' '), 80) : 'set in another server'}`);
        return ctx.reply({ embeds: [embed('Your reminders', lines.join('\n') || 'You have none. Set one with `/remind create`.')], ephemeral: true, allowedMentions: NO_PINGS });
      },
    },
    {
      name: 'delete', description: 'Deletes one of your reminders', aliases: ['remove', 'cancel'], options: [{ name: 'id', description: 'Number shown in /remind list', type: 'integer', required: true, min: 1 }],
      execute: (ctx, args) => {
        const id = args.numReq('id');
        if (!deleteReminder(ctx.app, ctx.user.id, id)) throw new UserError(`You have no reminder #${id}.`);
        return ctx.success(`Reminder #${id} is deleted.`, true);
      },
    },
  ],
};

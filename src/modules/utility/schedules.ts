import type { Guild } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatDuration } from '../../core/duration.js';
import { isOutage, UserError } from '../../core/errors.js';
import type { Job } from '../../core/scheduler.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { assertCanPost, cannotPost, HOUR, isPermanent, locate, nextRun, NO_PINGS, POST_CHANNELS, when, withLineBreaks, YEAR } from './shared.js';
import { assertTextAllowed } from './textFilter.js';
import { parseWhen } from './when.js';

const JOB = 'utility.schedule';
export const MAX_SCHEDULES = 25;
const MAX_FAILURES = 5;
const LAST_ATTEMPT = 4;
export interface Schedule { id: number; guild_id: string; channel_id: string; content: string; next_run: number; every_ms: number | null; failures: number; created_by: string; created_at: number; paused: number }

const plan = (app: App, id: number, guildId: string, runAt: number, at = runAt) => app.scheduler.schedule(JOB, at, { id, runAt }, { guildId, key: `${JOB}:${id}` });

export function createSchedule(app: App, input: { guildId: string; channelId: string; content: string; runAt: number; everyMs?: number | undefined; userId: string }): number {
  if (input.everyMs !== undefined && (input.everyMs < HOUR || input.everyMs > YEAR)) throw new UserError('`every` must be between 1 hour and 365 days.');
  return app.db.transaction(() => {
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_schedules WHERE guild_id = ?').get(input.guildId) as { n: number };
    if (n >= MAX_SCHEDULES) throw new UserError(`This server already has ${MAX_SCHEDULES} scheduled messages.`);
    const id = Number(app.db.prepare('INSERT INTO utility_schedules (guild_id, channel_id, content, next_run, every_ms, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.guildId, input.channelId, input.content, input.runAt, input.everyMs ?? null, input.userId, Date.now()).lastInsertRowid);
    plan(app, id, input.guildId, input.runAt);
    return id;
  })();
}
export function deleteSchedule(app: App, guildId: string, id: number): boolean {
  const gone = app.db.prepare('DELETE FROM utility_schedules WHERE id = ? AND guild_id = ?').run(id, guildId).changes > 0;
  if (gone) app.scheduler.cancel(`${JOB}:${id}`);
  return gone;
}

/** A series ends with the rights of the person behind it, until another manager takes it over. */
async function pauseWithoutManager(app: App, row: Schedule, guild: Guild): Promise<boolean> {
  const member = await guild.members.fetch(row.created_by).catch((err: unknown) => { if (isPermanent(err)) return null; throw err; });
  if (member?.permissions.has('ManageGuild')) return false;
  if (!app.db.prepare('UPDATE utility_schedules SET paused = 1 WHERE id = ? AND paused = 0').run(row.id).changes) return true;
  const why = member ? 'no longer has Manage Server' : 'is no longer in this server';
  await app.services.tryGet('logs')?.send(guild.id, 'server', embed('Scheduled message paused', `Message #${row.id} for <#${row.channel_id}> is paused, because <@${row.created_by}> ${why}. A manager can continue it with \`/schedule resume\`.`));
  return true;
}
/** Takes over a paused series, so it now depends on the rights of `userId`. */
export function resumeSchedule(app: App, guildId: string, id: number, userId: string, now = Date.now()): Schedule | undefined {
  return app.db.transaction(() => {
    const row = app.db.prepare('SELECT * FROM utility_schedules WHERE id = ? AND guild_id = ? AND paused = 1').get(id, guildId) as Schedule | undefined;
    if (!row) return undefined;
    const next = row.every_ms === null ? Math.max(row.next_run, now) : nextRun(row.next_run, row.every_ms, now);
    app.db.prepare('UPDATE utility_schedules SET paused = 0, failures = 0, created_by = ?, next_run = ? WHERE id = ?').run(userId, next, id);
    plan(app, id, guildId, next);
    return { ...row, next_run: next };
  })();
}

/** Sends once, then plans the next one. A missing channel, or five failures in a row, ends the series. */
export async function runSchedule(app: App, job: Pick<Job, 'payload' | 'attempts'>, now = Date.now()): Promise<void> {
  const { id, runAt } = job.payload as { id: number; runAt: number };
  const row = app.db.prepare('SELECT * FROM utility_schedules WHERE id = ?').get(id) as Schedule | undefined;
  if (!row || row.paused || row.next_run !== runAt) return;
  const place = locate(app, row.guild_id, row.channel_id);
  if (place.state === 'later') { plan(app, id, row.guild_id, runAt, now + 300_000); return; }
  if (place.state === 'gone') { app.db.prepare('DELETE FROM utility_schedules WHERE id = ?').run(id); return; }
  if (await pauseWithoutManager(app, row, place.guild)) return;
  let sent = false;
  if (!cannotPost(place.channel)) {
    try { await place.channel.send({ content: row.content, allowedMentions: NO_PINGS }); sent = true; } catch (err) {
      if (isOutage(err) || (!isPermanent(err) && job.attempts < LAST_ATTEMPT)) throw err;
      app.log.warn({ err, schedule: id }, 'scheduled message failed');
    }
  }
  const failures = sent ? 0 : row.failures + 1;
  app.db.transaction(() => {
    if (row.every_ms === null || failures >= MAX_FAILURES) { app.db.prepare('DELETE FROM utility_schedules WHERE id = ?').run(id); return; }
    const next = nextRun(row.next_run, row.every_ms, now);
    // Zero changes: deleted while it was being sent.
    if (app.db.prepare('UPDATE utility_schedules SET next_run = ?, failures = ? WHERE id = ?').run(next, failures, id).changes) plan(app, id, row.guild_id, next);
  })();
}

export function restoreSchedules(app: App): void {
  const rows = app.db.prepare(`SELECT * FROM utility_schedules s WHERE paused = 0 AND NOT EXISTS (SELECT 1 FROM jobs WHERE unique_key = '${JOB}:' || s.id)`).all() as Schedule[];
  for (const row of rows) plan(app, row.id, row.guild_id, row.next_run);
}

export const scheduleCommand: CommandDef = {
  name: 'schedule', description: 'Posts a message later, once or repeatedly', category: 'utility', userPermissions: ['ManageGuild'], defaultSubcommand: 'list',
  subcommands: [
    {
      name: 'create', description: 'Schedules a message', aliases: ['add'], cooldown: 5,
      options: [
        { name: 'channel', description: 'Where to post it', type: 'channel', required: true, channelTypes: POST_CHANNELS },
        { name: 'when', description: 'A delay like 2h, or a UTC date like 2026-05-31 20:00', type: 'string', required: true, maxLength: 40 },
        { name: 'every', description: 'Repeat every, at least 1h', type: 'duration' },
        { name: 'text', description: 'The message. It never pings. Use \\n for a new line', type: 'string', required: true, maxLength: 2000 },
      ],
      execute: (ctx, args) => {
        const channel = assertCanPost(args.channelReq('channel'), ctx.member);
        assertTextAllowed(ctx.app, ctx.member, channel.id, args.strReq('text'));
        const runAt = parseWhen(args.strReq('when'), Date.now(), YEAR);
        const everyMs = args.duration('every');
        const id = createSchedule(ctx.app, { guildId: ctx.guild.id, channelId: channel.id, content: withLineBreaks(args.strReq('text')), runAt, everyMs, userId: ctx.user.id });
        return ctx.success(`Message #${id} will be posted in ${channel} ${when(runAt)}${everyMs ? `, then every ${formatDuration(everyMs)}` : ''}.`);
      },
    },
    {
      name: 'list', description: 'Shows the scheduled messages',
      execute: (ctx) => {
        const rows = ctx.app.db.prepare('SELECT * FROM utility_schedules WHERE guild_id = ? ORDER BY next_run').all(ctx.guild.id) as Schedule[];
        const lines = rows.map((r) => `**#${r.id}** <#${r.channel_id}> ${r.paused ? 'paused' : when(r.next_run)}${r.every_ms ? `, every ${formatDuration(r.every_ms)}` : ''}: ${safeText(r.content.replaceAll('\n', ' '), 60)}${r.failures ? ` (failed ${r.failures}x)` : ''}`);
        return ctx.reply({ embeds: [embed('Scheduled messages', truncate(lines.join('\n') || 'None. Add one with `/schedule create`.', 4096))], ephemeral: true });
      },
    },
    {
      name: 'resume', description: 'Continues a paused message, now under your name', options: [{ name: 'id', description: 'Number shown in the list', type: 'integer', required: true, min: 1 }],
      execute: (ctx, args) => {
        const id = args.numReq('id');
        const paused = ctx.app.db.prepare('SELECT * FROM utility_schedules WHERE id = ? AND guild_id = ? AND paused = 1').get(id, ctx.guild.id) as Schedule | undefined;
        if (!paused) throw new UserError(`There is no paused message #${id}.`);
        const channel = ctx.guild.channels.cache.get(paused.channel_id);
        if (!channel) throw new UserError('Its channel no longer exists. Delete it with `/schedule delete`.');
        assertCanPost(channel, ctx.member);
        assertTextAllowed(ctx.app, ctx.member, channel.id, paused.content);
        const row = resumeSchedule(ctx.app, ctx.guild.id, id, ctx.user.id);
        if (!row) throw new UserError(`There is no paused message #${id}.`);
        return ctx.success(`Message #${id} continues ${when(row.next_run)}.`);
      },
    },
    {
      name: 'delete', description: 'Deletes a scheduled message', aliases: ['remove', 'cancel'], options: [{ name: 'id', description: 'Number shown in the list', type: 'integer', required: true, min: 1 }],
      execute: (ctx, args) => {
        const id = args.numReq('id');
        if (!deleteSchedule(ctx.app, ctx.guild.id, id)) throw new UserError(`There is no scheduled message #${id}.`);
        return ctx.success(`Scheduled message #${id} is deleted.`);
      },
    },
  ],
};

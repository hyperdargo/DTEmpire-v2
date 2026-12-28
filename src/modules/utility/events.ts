import { ActionRowBuilder, ButtonBuilder, ButtonStyle, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, type EmbedBuilder, type Guild } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { OutageError, UserError } from '../../core/errors.js';
import type { Job } from '../../core/scheduler.js';
import { safeText, truncate } from '../../core/text.js';
import type { CommandDef, ComponentDef, OptionDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';
import { assertCanPost, HOUR, isPermanent, locate, NO_PINGS, POST_CHANNELS, when, withLineBreaks, YEAR } from './shared.js';
import { assertTextAllowed } from './textFilter.js';
import { parseWhen } from './when.js';

const JOB = 'utility.event';
const MAX_EVENTS = 25;
const STATUSES = ['going', 'maybe', 'no'] as const;
type Status = (typeof STATUSES)[number];
export interface EventRow { id: number; guild_id: string; channel_id: string; message_id: string | null; title: string; description: string; starts_at: number; host_id: string; discord_event_id: string | null; created_at: number }

export const getEvent = (app: App, guildId: string, id: number): EventRow | undefined => app.db.prepare('SELECT * FROM utility_events WHERE id = ? AND guild_id = ?').get(id, guildId) as EventRow | undefined;

export function createEvent(app: App, row: Pick<EventRow, 'guild_id' | 'channel_id' | 'title' | 'description' | 'starts_at' | 'host_id'>): EventRow {
  return app.db.transaction(() => {
    const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_events WHERE guild_id = ?').get(row.guild_id) as { n: number };
    if (n >= MAX_EVENTS) throw new UserError(`This server already has ${MAX_EVENTS} upcoming events.`);
    const created = app.db.prepare('INSERT INTO utility_events (guild_id, channel_id, title, description, starts_at, host_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
      .get(row.guild_id, row.channel_id, row.title, row.description, row.starts_at, row.host_id, Date.now()) as EventRow;
    plan(app, created);
    return created;
  })();
}
const plan = (app: App, row: EventRow) => app.scheduler.schedule(JOB, row.starts_at, { id: row.id }, { guildId: row.guild_id, key: `${JOB}:${row.id}` });

/** One answer per person; answering again changes it. False when the event is over. */
export function setRsvp(app: App, guildId: string, eventId: number, userId: string, status: Status, now = Date.now()): boolean {
  return app.db.transaction(() => {
    const event = getEvent(app, guildId, eventId);
    if (!event || event.starts_at <= now) return false;
    app.db.prepare('INSERT INTO utility_event_rsvps (event_id, user_id, status) VALUES (?, ?, ?) ON CONFLICT (event_id, user_id) DO UPDATE SET status = excluded.status').run(eventId, userId, status);
    return true;
  })();
}

export function eventEmbed(app: App, row: EventRow, state: 'open' | 'started' | 'cancelled' = 'open'): EmbedBuilder {
  const answers = app.db.prepare('SELECT user_id, status FROM utility_event_rsvps WHERE event_id = ?').all(row.id) as { user_id: string; status: Status }[];
  const people = (status: Status) => {
    const ids = answers.filter((a) => a.status === status).map((a) => a.user_id);
    return { count: ids.length, text: ids.length ? `${ids.slice(0, 20).map((id) => `<@${id}>`).join(' ')}${ids.length > 20 ? ` and ${ids.length - 20} more` : ''}` : 'Nobody yet' };
  };
  const [going, maybe] = [people('going'), people('maybe')];
  const note = { open: `Event #${row.id}`, started: 'This event has started', cancelled: 'This event was cancelled' }[state];
  return embed(row.title, row.description).addFields(
    { name: 'When', value: `${when(row.starts_at, 'F')} (${when(row.starts_at)})` }, { name: 'Host', value: `<@${row.host_id}>` },
    { name: `Going (${going.count})`, value: going.text, inline: true }, { name: `Maybe (${maybe.count})`, value: maybe.text, inline: true },
  ).setFooter({ text: note });
}
function buttons(id: number) {
  const button = (status: Status, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(`utility:rsvp:${id}:${status}`).setLabel(label).setStyle(style);
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(button('going', 'Going', ButtonStyle.Success), button('maybe', 'Maybe', ButtonStyle.Secondary), button('no', 'Can\'t go', ButtonStyle.Secondary))];
}

/** "Title | when | description | #channel", the format the old bot used. */
export function parseEventLine(line: string, now: number): { title: string; startsAt: number; description: string; channelId: string | undefined } {
  const [title, time, description, channel] = line.split('|').map((p) => p.trim());
  if (!title || !time || !description) throw new UserError('Write it like `Movie night | 2026-05-31 20:00 | What we watch`. Dates are UTC.');
  if (title.length > 100) throw new UserError('The title can be at most 100 characters.');
  return { title, startsAt: parseWhen(time, now, YEAR), description: withLineBreaks(description), channelId: /^<#(\d{17,20})>$/.exec(channel ?? '')?.[1] };
}

async function addToDiscord(guild: Guild, row: EventRow): Promise<string> {
  const channel = guild.channels.cache.get(row.channel_id);
  const event = await guild.scheduledEvents.create({
    name: row.title, description: truncate(row.description, 1000), scheduledStartTime: row.starts_at, scheduledEndTime: row.starts_at + HOUR,
    privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly, entityType: GuildScheduledEventEntityType.External, entityMetadata: { location: `#${channel?.name ?? 'server'}`.slice(0, 100) },
  });
  return event.id;
}

const drop = (app: App, row: EventRow): boolean => {
  app.scheduler.cancel(`${JOB}:${row.id}`);
  return app.db.prepare('DELETE FROM utility_events WHERE id = ? AND guild_id = ?').run(row.id, row.guild_id).changes > 0;
};
async function closeMessage(app: App, row: EventRow, state: 'started' | 'cancelled'): Promise<void> {
  const place = locate(app, row.guild_id, row.channel_id);
  if (place.state !== 'ok' || !row.message_id) return;
  try { await place.channel.messages.edit(row.message_id, { embeds: [eventEmbed(app, row, state)], components: [], allowedMentions: NO_PINGS }); } catch (err) { if (!isPermanent(err)) throw err; }
}

/** At start time: close the sign-up and forget the event. */
export async function runEvent(app: App, job: Pick<Job, 'payload'>): Promise<void> {
  const row = app.db.prepare('SELECT * FROM utility_events WHERE id = ?').get((job.payload as { id: number }).id) as EventRow | undefined;
  if (!row) return;
  if (locate(app, row.guild_id, row.channel_id).state === 'later') throw new OutageError('Guild is unavailable');
  await closeMessage(app, row, 'started');
  app.db.prepare('DELETE FROM utility_events WHERE id = ?').run(row.id);
}
export function restoreEvents(app: App): void {
  const rows = app.db.prepare(`SELECT * FROM utility_events e WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE unique_key = '${JOB}:' || e.id)`).all() as EventRow[];
  for (const row of rows) plan(app, row);
}

async function create(ctx: Ctx, args: Args, alsoDiscord: boolean) {
  const line = parseEventLine(args.strReq('details'), Date.now());
  const target = args.channel('channel') ?? (line.channelId ? ctx.guild.channels.cache.get(line.channelId) : ctx.channel);
  if (!target) throw new UserError('That channel does not exist.');
  const channel = assertCanPost(target, ctx.member);
  assertTextAllowed(ctx.app, ctx.member, channel.id, line.title, line.description);
  if (alsoDiscord && !ctx.guild.members.me?.permissions.any(['ManageEvents', 'CreateEvents'])) throw new UserError('I need **Create Events** to add it to the server\'s event list.');
  const row = createEvent(ctx.app, { guild_id: ctx.guild.id, channel_id: channel.id, title: line.title, description: line.description, starts_at: line.startsAt, host_id: ctx.user.id });
  try {
    const message = await channel.send({ embeds: [eventEmbed(ctx.app, row)], components: buttons(row.id), allowedMentions: NO_PINGS });
    ctx.app.db.prepare('UPDATE utility_events SET message_id = ? WHERE id = ?').run(message.id, row.id);
  } catch (err) { drop(ctx.app, row); throw err; }
  let note = '';
  if (alsoDiscord) {
    try { ctx.app.db.prepare('UPDATE utility_events SET discord_event_id = ? WHERE id = ?').run(await addToDiscord(ctx.guild, row), row.id); } catch (err) {
      ctx.app.log.warn({ err, guild: ctx.guild.id }, 'could not create a Discord event');
      note = ' Discord did not accept it for the server\'s event list.';
    }
  }
  return ctx.success(`Event #${row.id} is posted in ${channel} for ${when(row.starts_at, 'F')}.${note}`, true);
}

const createOptions: OptionDef[] = [
  { name: 'channel', description: 'Where to post it (default: here)', type: 'channel', channelTypes: POST_CHANNELS },
  { name: 'details', description: 'Title | 2026-05-31 20:00 | Description (UTC)', type: 'string', required: true, maxLength: 3000 },
];

export const eventCommand: CommandDef = {
  name: 'event', description: 'Plans events that people can sign up for', category: 'utility', aliases: ['events', 'createevent'], defaultSubcommand: 'create',
  subcommands: [
    {
      name: 'create', description: 'Posts an event with sign-up buttons', userPermissions: ['ManageEvents'], cooldown: 10, defer: 'ephemeral',
      options: createOptions, execute: (ctx, args) => create(ctx, args, false),
    },
    {
      name: 'discord', description: 'Same, and adds it to the server\'s own event list', userPermissions: ['ManageEvents'], cooldown: 10, defer: 'ephemeral',
      options: createOptions, execute: (ctx, args) => create(ctx, args, true),
    },
    {
      name: 'list', description: 'Shows the upcoming events',
      execute: (ctx) => {
        const rows = ctx.app.db.prepare('SELECT * FROM utility_events WHERE guild_id = ? ORDER BY starts_at').all(ctx.guild.id) as EventRow[];
        const shown = rows.filter((r) => ctx.guild.channels.cache.get(r.channel_id)?.permissionsFor(ctx.member)?.has('ViewChannel'));
        const lines = shown.map((r) => `**#${r.id}** ${safeText(r.title, 80)} ${when(r.starts_at, 'f')}${r.message_id ? ` [Open](https://discord.com/channels/${r.guild_id}/${r.channel_id}/${r.message_id})` : ''}`);
        return ctx.reply(embed('Upcoming events', truncate(lines.join('\n') || 'None planned.', 4096)));
      },
    },
    {
      name: 'cancel', description: 'Cancels an event', aliases: ['delete', 'remove'], userPermissions: ['ManageEvents'], defer: 'ephemeral', options: [{ name: 'id', description: 'Number of the event', type: 'integer', required: true, min: 1 }],
      execute: async (ctx, args) => {
        const row = getEvent(ctx.app, ctx.guild.id, args.numReq('id'));
        if (!row) throw new UserError('There is no event with that number.');
        await closeMessage(ctx.app, row, 'cancelled');
        if (!drop(ctx.app, row)) throw new UserError('That event is already gone.');
        if (row.discord_event_id) await ctx.guild.scheduledEvents.delete(row.discord_event_id).catch((err: unknown) => ctx.app.log.debug({ err }, 'could not delete the Discord event'));
        return ctx.success(`Event #${row.id} is cancelled.`, true);
      },
    },
  ],
};

export const rsvpComponent: ComponentDef = {
  id: 'utility:rsvp',
  run: async (app, interaction, [id = '', status = '']) => {
    if (!interaction.isButton() || !interaction.inCachedGuild()) return;
    const answer = STATUSES.find((s) => s === status);
    if (!answer || !/^\d{1,12}$/.test(id) || !setRsvp(app, interaction.guildId, Number(id), interaction.user.id, answer)) throw new UserError('This event is over.');
    const row = getEvent(app, interaction.guildId, Number(id));
    if (row) await interaction.update({ embeds: [eventEmbed(app, row)], components: buttons(row.id), allowedMentions: NO_PINGS });
  },
};

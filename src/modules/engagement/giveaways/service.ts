import { MessageFlags, type Guild, type GuildMember, type GuildTextBasedChannel } from 'discord.js';
import type { App } from '../../../core/app.js';
import { OutageError, UserError } from '../../../core/errors.js';
import { sendOrPlain } from '../../../core/posting.js';
import type { Job } from '../../../core/scheduler.js';
import { safeText } from '../../../core/text.js';
import type { ComponentInteraction } from '../../../core/types.js';
import { embed, successEmbed, warningEmbed } from '../../../ui/embeds.js';
import { levelForXp } from '../leveling/maths.js';
import { levelStore } from '../leveling/service.js';
import { giveawaySettings } from '../settings.js';
import { Debouncer, findMember, isPermanent, perApp, textChannel } from '../util.js';
import { drawWinners } from './draw.js';
import { GiveawayStore, type Giveaway, type NewGiveaway } from './store.js';
import { giveawayView, mentionList } from './view.js';

export const giveawayStore = perApp((app) => new GiveawayStore(app.db));
export const giveawayRefresh = perApp((app) => new Debouncer(app, 3_000));
export const END_JOB = 'engagement.giveaway-end';
const jobKey = (id: number) => `engagement.giveaway:${id}`;
const RETRY_MS = 60_000;

const scheduleEnd = (app: App, g: Pick<Giveaway, 'id' | 'guildId'>, at: number) =>
  app.scheduler.schedule(END_JOB, at, { id: g.id }, { guildId: g.guildId, key: jobKey(g.id) });

/** Why a member may not take part, or null when they may. Checked on entry and again when drawing. */
export function ineligibleReason(app: App, member: GuildMember, g: Giveaway): string | null {
  if (member.user.bot) return 'Bots can\'t enter.';
  if (g.requiredRoleId && !member.roles.cache.has(g.requiredRoleId)) return `You need the <@&${g.requiredRoleId}> role to enter.`;
  if (g.minLevel > 1 && levelForXp(levelStore(app).get(g.guildId, member.id).xp) < g.minLevel) return `You need to be level ${g.minLevel} to enter.`;
  return null;
}

export async function createGiveaway(app: App, channel: GuildTextBasedChannel, input: NewGiveaway): Promise<Giveaway> {
  const store = giveawayStore(app);
  const giveaway = app.db.transaction(() => {
    const id = store.create(input);
    scheduleEnd(app, { id, guildId: input.guildId }, input.endsAt);
    return store.get(input.guildId, id)!;
  })();
  const role = channel.guild.roles.cache.get(app.settings.get(input.guildId, giveawaySettings).pingRole);
  try {
    const message = await channel.send({ ...giveawayView(giveaway, 0), ...(role && role.id !== channel.guild.id && { content: `<@&${role.id}>`, allowedMentions: { roles: [role.id] } }) });
    store.setMessage(input.guildId, giveaway.id, message.id);
    return { ...giveaway, messageId: message.id };
  } catch (err) {
    app.scheduler.cancel(jobKey(giveaway.id));
    store.remove(input.guildId, giveaway.id);
    throw err;
  }
}

/** Entry button: enters, or leaves when already entered. */
export async function onEntryClick(app: App, interaction: ComponentInteraction, params: string[]): Promise<void> {
  if (!interaction.isButton() || !interaction.inCachedGuild()) return;
  const id = Number(params[0]);
  const store = giveawayStore(app);
  const giveaway = Number.isSafeInteger(id) ? store.get(interaction.guildId, id) : undefined;
  if (!giveaway || giveaway.messageId !== interaction.message.id) throw new UserError('This giveaway no longer exists.');
  if (!store.hasEntry(id, interaction.user.id)) {
    const reason = ineligibleReason(app, interaction.member, giveaway);
    if (reason) throw new UserError(reason);
  }
  const result = store.toggleEntry(interaction.guildId, id, interaction.user.id, Date.now());
  if (!result) throw new UserError('This giveaway has ended.');
  await interaction.reply({ embeds: [result === 'entered' ? successEmbed('You are in. Press the button again to leave.') : warningEmbed('You left the giveaway.')], flags: MessageFlags.Ephemeral });
  giveawayRefresh(app).run(`giveaway:${id}`, () => refreshMessage(app, giveaway.guildId, id));
}

/** Redraws the giveaway message. A deleted message or channel is fine, the giveaway carries on without it. */
export async function refreshMessage(app: App, guildId: string, id: number): Promise<void> {
  const store = giveawayStore(app);
  const giveaway = store.get(guildId, id);
  const guild = app.client.guilds.cache.get(guildId);
  const channel = giveaway && guild ? textChannel(guild, giveaway.channelId) : undefined;
  if (!giveaway?.messageId || !channel) return;
  await channel.messages.edit(giveaway.messageId, giveawayView(giveaway, store.countEntries(id), store.winners(id)))
    .catch((err: unknown) => app.log.debug({ err, giveaway: id }, 'could not update giveaway message'));
}

async function draw(app: App, guild: Guild, g: Giveaway, pool: readonly string[], count: number): Promise<string[]> {
  return drawWinners(pool, count, async (userId) => {
    const member = await findMember(guild, userId);
    return !!member && ineligibleReason(app, member, g) === null;
  });
}

/**
 * Ends a giveaway. Winners are drawn first and saved together with the status change in one transaction,
 * so of any number of simultaneous calls exactly one takes effect, and a crash before it leaves the giveaway active.
 * Returns the winners, or null when it was not active any more.
 */
export async function endGiveaway(app: App, guild: Guild, id: number): Promise<string[] | null> {
  const store = giveawayStore(app);
  const giveaway = store.get(guild.id, id);
  if (giveaway?.status !== 'active') return null;
  const winners = await draw(app, guild, giveaway, store.entrants(id), giveaway.winners);
  const finished = app.db.transaction(() => {
    if (!store.finish(guild.id, id, winners, Date.now())) return false;
    scheduleEnd(app, giveaway, Date.now() + RETRY_MS); // posts the result if we crash or Discord is down right now
    return true;
  })();
  if (!finished) return null;
  await announceResult(app, guild, id);
  return winners;
}

/** Posts the result once. Throws only when trying again later makes sense. */
async function announceResult(app: App, guild: Guild, id: number): Promise<void> {
  const store = giveawayStore(app);
  await refreshMessage(app, guild.id, id); // before the claim, so a retry after a crash still shows the result
  if (!store.claimAnnouncement(id)) return;
  const giveaway = store.get(guild.id, id)!;
  const winners = store.winners(id);
  const channel = textChannel(guild, giveaway.channelId);
  try {
    if (channel && giveaway.messageId) await postWinners(channel, giveaway, winners);
  } catch (err) {
    if (!isPermanent(err)) { store.releaseAnnouncement(id); throw err; }
    app.log.warn({ err, giveaway: id }, 'could not announce giveaway result');
  }
  app.scheduler.cancel(jobKey(id));
  await app.services.tryGet('logs')?.send(guild.id, 'giveaway', embed('Giveaway ended', `**${safeText(giveaway.prize)}** (#${id})\n${winners.length ? `Winners: ${mentionList(winners)}` : 'No winners'}`));
}

async function postWinners(channel: GuildTextBasedChannel, g: Giveaway, winners: readonly string[], prefix = ''): Promise<void> {
  const prize = safeText(g.prize, 200);
  const payload = {
    content: winners.length ? `${prefix}Congratulations ${mentionList(winners)}, you won **${prize}**!` : `The giveaway for **${prize}** ended without an eligible entry.`,
    allowedMentions: { users: [...winners] },
  };
  const reply = g.messageId ? { reply: { messageReference: g.messageId, failIfNotExists: false } } : {};
  await sendOrPlain(channel, { ...payload, ...reply }, payload);
}

/** Scheduler entry point; safe to run any number of times. */
export async function endJob(app: App, job: Job): Promise<void> {
  const { id } = job.payload as { id: number };
  const store = giveawayStore(app);
  const giveaway = job.guildId ? store.get(job.guildId, id) : undefined;
  if (!giveaway || giveaway.status === 'cancelled') return;
  const guild = app.client.guilds.cache.get(giveaway.guildId);
  if (!guild) { store.cancel(giveaway.guildId, id, Date.now()); return; } // I was removed from the server
  if (!guild.available) throw new OutageError('Guild is unavailable');
  if (giveaway.status === 'active') await endGiveaway(app, guild, id);
  else await announceResult(app, guild, id);
}

export async function cancelGiveaway(app: App, guildId: string, id: number): Promise<boolean> {
  if (!giveawayStore(app).cancel(guildId, id, Date.now())) return false;
  app.scheduler.cancel(jobKey(id));
  await refreshMessage(app, guildId, id);
  return true;
}

export async function rerollGiveaway(app: App, guild: Guild, giveaway: Giveaway, count: number): Promise<string[]> {
  const store = giveawayStore(app);
  const previous = new Set(store.winners(giveaway.id));
  const winners = await draw(app, guild, giveaway, store.entrants(giveaway.id).filter((u) => !previous.has(u)), count);
  if (!winners.length) throw new UserError('Nobody else who entered is still eligible.');
  if (!store.addReroll(giveaway.id, winners, Date.now())) throw new UserError('Someone else just rerolled this giveaway. Check the result first.');
  await refreshMessage(app, guild.id, giveaway.id);
  const channel = textChannel(guild, giveaway.channelId);
  if (channel) await postWinners(channel, giveaway, winners, 'New draw! ').catch((err: unknown) => app.log.warn({ err, giveaway: giveaway.id }, 'could not announce reroll'));
  return winners;
}

/** Re-arms the end of every open giveaway whose job is missing, e.g. after an import or repeated failures. */
export function rearmGiveaways(app: App, now = Date.now()): Giveaway[] {
  const active = giveawayStore(app).allActive();
  const hasJob = app.db.prepare('SELECT 1 FROM jobs WHERE unique_key = ?');
  for (const g of active) if (!hasJob.get(jobKey(g.id))) scheduleEnd(app, g, Math.max(g.endsAt, now));
  return active;
}

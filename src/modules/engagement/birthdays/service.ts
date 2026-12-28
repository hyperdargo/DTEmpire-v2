import type { Guild, GuildMember } from 'discord.js';
import type { App } from '../../../core/app.js';
import { OutageError } from '../../../core/errors.js';
import type { Job } from '../../../core/scheduler.js';
import { fillTemplate, safeText } from '../../../core/text.js';
import { birthdaySettings } from '../settings.js';
import { findMember, isGrantable, isPermanent, moduleOn, perApp, textChannel } from '../util.js';
import { birthdaysCelebratedOn, localDate } from './dates.js';
import { BirthdayStore, type Birthday } from './store.js';

export const birthdayStore = perApp((app) => new BirthdayStore(app.db));
export const ROLE_JOB = 'engagement.birthday-role';
const DAY_MS = 86_400_000;
/** Less than a year, for 29 February and time zone changes, but enough to stop a second party. */
const CELEBRATE_AGAIN_MS = 300 * DAY_MS;
/** Keeps a message under 2000 characters: 30 x "<@20 digits> (turning 100), " plus the template. */
const PER_MESSAGE = 30;

/** Runs every few minutes. The claimed day is stored, so restarts and overlapping runs announce only once. */
export async function birthdayTick(app: App, now = Date.now()): Promise<void> {
  for (const guildId of birthdayStore(app).guilds()) {
    const guild = app.client.guilds.cache.get(guildId);
    if (!guild?.available || !moduleOn(app, guildId)) continue;
    try { await celebrate(app, guild, now); } catch (err) { app.log.warn({ err, guild: guildId }, 'birthday announcement failed, trying again later'); }
  }
}

export async function celebrate(app: App, guild: Guild, now: number): Promise<void> {
  const store = birthdayStore(app);
  const config = app.settings.get(guild.id, birthdaySettings);
  const today = localDate(config.timeZone, now);
  if ((!config.channel && !config.role) || today.hour < config.hour || !store.claimDay(guild.id, today.key)) return;
  try {
    const people = await presentMembers(guild, store.on(guild.id, birthdaysCelebratedOn(today)).filter((b) => now - store.celebratedAt(guild.id, b.userId) >= CELEBRATE_AGAIN_MS));
    await announce(app, guild, people, today.year);
    app.db.transaction(() => { for (const { member } of people) store.markCelebrated(guild.id, member.id, now); })();
    for (const { member } of people) await giveRole(app, member, now);
  } catch (err) {
    // Discord was unreachable before the first message went out: let the next run try this day again.
    store.releaseDay(guild.id, today.key);
    throw err;
  }
}

interface Person { member: GuildMember; birthday: Birthday }
async function presentMembers(guild: Guild, birthdays: readonly Birthday[]): Promise<Person[]> {
  const found: Person[] = [];
  for (const birthday of birthdays) {
    const member = await findMember(guild, birthday.userId);
    if (member) found.push({ member, birthday });
  }
  return found;
}

/** Throws only when nothing was sent yet and a retry could work. */
async function announce(app: App, guild: Guild, people: readonly Person[], year: number): Promise<void> {
  const config = app.settings.get(guild.id, birthdaySettings);
  const channel = textChannel(guild, config.channel);
  if (!channel) return;
  for (let at = 0; at < people.length; at += PER_MESSAGE) {
    const group = people.slice(at, at + PER_MESSAGE);
    const users = group.map(({ birthday: b }) => `<@${b.userId}>${b.showAge && b.year ? ` (turning ${year - b.year})` : ''}`).join(', ');
    const content = fillTemplate(config.message, { users, user: users, server: safeText(guild.name, 100) }).slice(0, 2000);
    try { await channel.send({ content, allowedMentions: { users: group.map((p) => p.member.id) } }); } catch (err) {
      if (at === 0 && !isPermanent(err)) throw err;
      app.log.warn({ err, guild: guild.id }, 'could not post birthday announcement');
      return;
    }
  }
}

async function giveRole(app: App, member: GuildMember, now: number): Promise<void> {
  const role = member.guild.roles.cache.get(app.settings.get(member.guild.id, birthdaySettings).role);
  if (!isGrantable(role) || member.roles.cache.has(role.id)) return;
  // The removal is saved first: if we crash in between, the worst case is removing a role they never got.
  app.scheduler.schedule(ROLE_JOB, now + DAY_MS, { userId: member.id, roleId: role.id }, { guildId: member.guild.id, key: `engagement.birthday-role:${member.guild.id}:${member.id}` });
  await member.roles.add(role, 'Birthday').catch((err: unknown) => app.log.warn({ err, guild: member.guild.id }, 'could not give birthday role'));
}

export async function removeRoleJob(app: App, job: Job): Promise<void> {
  const { userId, roleId } = job.payload as { userId: string; roleId: string };
  const guild = job.guildId ? app.client.guilds.cache.get(job.guildId) : undefined;
  if (!guild) return;
  if (!guild.available) throw new OutageError('Guild is unavailable');
  const member = await findMember(guild, userId);
  if (!member?.roles.cache.has(roleId)) return;
  try { await member.roles.remove(roleId, 'Birthday is over'); } catch (err) {
    if (!isPermanent(err)) throw err;
    app.log.warn({ err, guild: guild.id }, 'could not remove birthday role');
  }
}

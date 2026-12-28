import type { Guild, GuildMember } from 'discord.js';
import type { App } from '../../../core/app.js';
import { formatDuration } from '../../../core/duration.js';
import { COLORS, embed } from '../../../ui/embeds.js';
import { botCan } from '../guards.js';
import { postLog, recordCase } from '../report.js';
import { antiraidSettings, type AntiraidSettings, type RaidAction } from '../settings.js';
import { stateOf } from '../state.js';
import { activeRaid, countRaid, extendRaid, finishRaid, isTooYoung, startRaid } from './logic.js';

export const RAID_END_JOB = 'protection.raid-end';
const jobKey = (guildId: string) => `protection:raid:${guildId}`;
export const ACTION_TEXT: Record<RaidAction, string> = { log: 'only logged', timeout: 'timed out', kick: 'kicked', ban: 'banned' };
const time = (ms: number, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;

export async function onJoin(app: App, member: GuildMember): Promise<void> {
  if (member.user.bot) return;
  const { guild } = member;
  const s = app.settings.get(guild.id, antiraidSettings);
  const now = Date.now();
  const raid = activeRaid(app.db, guild.id, now);
  if (!s.enabled && !raid?.manual) return;
  const { joins, raidHandled } = stateOf(app);
  raidHandled.delete(`${guild.id}:${member.id}`);

  const recent = s.enabled ? joins.add(guild.id, member.id, s.joinSeconds * 1_000, now) : [];
  if (s.enabled && recent.length >= s.joinCount) {
    const reason = `${recent.length} joins within ${s.joinSeconds}s`;
    if (await beginRaid(app, guild, s, { reason, manual: false, minutes: s.raidMinutes })) {
      countRaid(app.db, guild.id, { joins: recent.length });
      const members = recent.map((id) => (id === member.id ? member : guild.members.cache.get(id))).filter((m): m is GuildMember => !!m);
      await Promise.all(members.map((m) => actInRaid(app, m, s)));
      return;
    }
    const endsAt = now + s.raidMinutes * 60_000;
    if (extendRaid(app.db, guild.id, endsAt)) scheduleEnd(app, guild.id, endsAt);
  }
  if (raid ?? activeRaid(app.db, guild.id, now)) {
    countRaid(app.db, guild.id, { joins: 1 });
    await actInRaid(app, member, s);
  } else if (isTooYoung(member.user.createdTimestamp, s.minAccountAgeHours, now)) await actOnYoungAccount(app, member, s);
}

function scheduleEnd(app: App, guildId: string, endsAt: number): void {
  app.scheduler.schedule(RAID_END_JOB, endsAt, {}, { guildId, key: jobKey(guildId) });
}

/** Turns raid mode on and announces it once. False when it was already on. */
export async function beginRaid(app: App, guild: Guild, s: Readonly<AntiraidSettings>, raid: { reason: string; manual: boolean; minutes: number }): Promise<boolean> {
  const now = Date.now();
  const endsAt = now + raid.minutes * 60_000;
  const started = app.db.transaction(() => {
    if (!startRaid(app.db, { guildId: guild.id, reason: raid.reason, manual: raid.manual, now, endsAt })) return false;
    scheduleEnd(app, guild.id, endsAt);
    return true;
  })();
  if (!started) return false;
  await postLog(app, guild.id, embed('Raid mode is on', `${raid.reason}.\nNew members are ${ACTION_TEXT[s.action]} until ${time(endsAt, 't')} (${time(endsAt)}). I will post one summary when it ends.`).setColor(COLORS.error));
  return true;
}

/** Ends raid mode and posts the summary. Safe to call twice. */
export async function endRaid(app: App, guildId: string, force = false): Promise<boolean> {
  const raid = finishRaid(app.db, guildId, Date.now(), force);
  if (!raid) return false;
  app.scheduler.cancel(jobKey(guildId));
  const lines = [`Joins during raid mode: **${raid.joins}**`, `Acted on: **${raid.acted}**`];
  if (raid.failed) lines.push(`Could not act on: **${raid.failed}**. Check my permissions and that my role is high enough.`);
  await postLog(app, guildId, embed('Raid mode is over', `It lasted ${formatDuration(Date.now() - raid.started_at)}.\n${lines.join('\n')}`));
  return true;
}

async function apply(member: GuildMember, s: Readonly<AntiraidSettings>, reason: string): Promise<boolean> {
  try {
    switch (s.action) {
      case 'log': return true;
      case 'timeout': if (!botCan(member, 'moderatable')) return false; await member.timeout(s.timeoutMinutes * 60_000, reason); return true;
      case 'kick': if (!botCan(member, 'kickable')) return false; await member.kick(reason); return true;
      case 'ban': if (!botCan(member, 'bannable')) return false; await member.ban({ reason }); return true;
    }
  } catch { return false; }
}

/** Quiet on purpose: a raid is counted and summed up, never logged per member. */
async function actInRaid(app: App, member: GuildMember, s: Readonly<AntiraidSettings>): Promise<void> {
  const { raidHandled } = stateOf(app);
  const key = `${member.guild.id}:${member.id}`;
  if (raidHandled.has(key) || s.action === 'log') return;
  raidHandled.set(key, true);
  const done = await apply(member, s, 'Anti-raid: joined during a raid');
  countRaid(app.db, member.guild.id, done ? { acted: 1 } : { failed: 1 });
}

async function actOnYoungAccount(app: App, member: GuildMember, s: Readonly<AntiraidSettings>): Promise<void> {
  const state = stateOf(app);
  const { guild } = member;
  state.raidHandled.set(`${guild.id}:${member.id}`, true);
  const reason = `Anti-raid: account is younger than ${s.minAccountAgeHours}h`;
  const done = await apply(member, s, reason);
  const hidden = state.eventLogs.take(`join:${guild.id}`);
  if (hidden === null) return;
  if (done && s.action !== 'log') {
    await recordCase(app, { guildId: guild.id, type: s.action, userId: member.id, moderatorId: guild.client.user.id, reason, ...(s.action === 'timeout' && { durationMs: s.timeoutMinutes * 60_000 }) });
  }
  const outcome = done ? `They were ${ACTION_TEXT[s.action]}.` : `I could not act: check my permissions and role position. They should have been ${ACTION_TEXT[s.action]}.`;
  await postLog(app, guild.id, embed('New account joined', `<@${member.id}> was created ${time(member.user.createdTimestamp)}.\n${outcome}`).setColor(COLORS.warning), hidden);
}

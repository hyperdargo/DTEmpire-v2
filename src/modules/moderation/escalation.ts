import { PermissionFlagsBits, type GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatDuration } from '../../core/duration.js';
import { permissionNames } from '../../core/permissions.js';
import { banUser, kickMember, timeoutMember, type Action, type Outcome } from './actions.js';
import { fetchMember, withTarget } from './members.js';
import { moduleOn, settingsFor, type ModerationSettings } from './settings.js';

export type Escalation = { type: 'ban' } | { type: 'kick' } | { type: 'timeout'; durationMs: number };
type Thresholds = Pick<ModerationSettings, 'warnTimeoutAt' | 'warnTimeoutMinutes' | 'warnKickAt' | 'warnBanAt'>;

/** The strongest punishment whose threshold has been reached; 0 means off. */
export function escalationFor(settings: Thresholds, warnings: number): Escalation | null {
  const reached = (at: number) => at > 0 && warnings >= at;
  if (reached(settings.warnBanAt)) return { type: 'ban' };
  if (reached(settings.warnKickAt)) return { type: 'kick' };
  if (reached(settings.warnTimeoutAt)) return { type: 'timeout', durationMs: settings.warnTimeoutMinutes * 60_000 };
  return null;
}

const NEEDS = { ban: PermissionFlagsBits.BanMembers, kick: PermissionFlagsBits.KickMembers, timeout: PermissionFlagsBits.ModerateMembers } as const;

/** Escalation acts as the bot, so only the bot's own limits apply. Returns why it can't act, or null. */
export function botLimit(target: GuildMember, type: Escalation['type']): string | null {
  const { guild } = target;
  const me = guild.members.me;
  if (!me) return 'I am still starting up';
  if (target.id === guild.ownerId) return 'they own the server';
  if (target.id === me.id) return 'that is me';
  if (!me.permissions.has(NEEDS[type])) return `I need ${permissionNames(NEEDS[type])}`;
  if (target.roles.highest.comparePositionTo(me.roles.highest) >= 0) return 'their top role is not below mine';
  if (type === 'timeout' && target.permissions.has(PermissionFlagsBits.Administrator)) return 'Discord does not allow timeouts for administrators';
  return null;
}

/** Runs after a warning the moderator was allowed to give. Returns a sentence for the reply, or null when nothing was due. */
export async function escalate(warning: Outcome, action: Omit<Action, 'actor' | 'reason'>, target: GuildMember): Promise<string | null> {
  const { app, guild } = action;
  const step = escalationFor(settingsFor(app, guild.id), warning.warnings);
  if (!step) return null;
  const limit = botLimit(target, step.type);
  if (limit) return `They reached ${warning.warnings} active warnings, but I could not ${step.type} them: ${limit}.`;
  const bot = guild.members.me!.user;
  const full: Action = { ...action, actor: { id: bot.id, username: bot.username }, reason: `Automatic: reached ${warning.warnings} active warnings` };
  try {
    if (step.type === 'ban') return `Automatically banned (case #${(await banUser(full, target.user)).record.number}).`;
    if (step.type === 'kick') return `Automatically kicked (case #${(await kickMember(full, target)).record.number}).`;
    if ((target.communicationDisabledUntilTimestamp ?? 0) >= Date.now() + step.durationMs) return 'They are already timed out for longer than the automatic timeout.';
    return `Automatically timed out for ${formatDuration(step.durationMs)} (case #${(await timeoutMember(full, target, step.durationMs)).record.number}).`;
  } catch (err) {
    app.log.warn({ err, guild: guild.id, step: step.type }, 'automatic punishment failed');
    return `They reached ${warning.warnings} active warnings, but Discord refused the automatic ${step.type}.`;
  }
}

/** Warnings the bot gives by itself (automod) lead to the same punishments as those by moderators. Never throws: the warning stands. */
export async function escalateAutomatic(app: App, result: Omit<Outcome, 'notified'>): Promise<void> {
  const { guildId, userId, type, moderatorId } = result.record;
  const guild = app.client.guilds.cache.get(guildId);
  if (type !== 'warn' || !guild || moderatorId !== guild.members.me?.id || !moduleOn(app, guildId)) return;
  if (!escalationFor(settingsFor(app, guildId), result.warnings)) return;
  try {
    // The lock lets one of several warnings that arrive together act; the punishment covers the others.
    const text = await withTarget(guildId, userId, async () => {
      const member = await fetchMember(guild, userId);
      return member && escalate({ ...result, notified: false }, { app, guild }, member);
    });
    if (text) app.log.info({ guild: guildId, user: userId, text }, 'automod warning escalated');
  } catch (err) { app.log.warn({ err, guild: guildId }, 'could not escalate an automod warning'); }
}

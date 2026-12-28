import type { Guild, GuildMember, Message, User } from 'discord.js';
import type { App } from '../../core/app.js';
import type { CaseRecord, CaseType } from '../../core/services.js';
import { truncate } from '../../core/text.js';
import { createCase, getCase, unbanKey, endActive } from './cases.js';
import { CODES, hasCode } from './members.js';
import { notify } from './notice.js';

/** Who acts and why. The caller has already checked permissions and hierarchy. */
export interface Actor { id: string; username: string }
export interface Action { app: App; guild: Guild; actor: Actor; reason: string }
export interface Outcome { record: CaseRecord; warnings: number; notified: boolean }

const DAY_SECONDS = 86_400;

/** Shown in Discord's own audit log, which only sees the bot as the actor. */
export const auditReason = ({ actor, reason }: Pick<Action, 'actor' | 'reason'>): string => truncate(`${actor.username} (${actor.id}): ${reason}`.replace(/\s+/g, ' '), 500);

async function finish(action: Action, type: CaseType, userId: string, notified: boolean, durationMs?: number): Promise<Outcome> {
  const { app, guild, actor, reason } = action;
  const result = await createCase(app, { guildId: guild.id, type, userId, moderatorId: actor.id, reason, ...(durationMs !== undefined && { durationMs }) });
  return { ...result, notified };
}

/** The message must go out while we still share a server, so it is taken back if Discord then refuses the action. */
async function withNotice<T>(action: Action, user: User, type: CaseType, durationMs: number | undefined, work: () => Promise<T>): Promise<boolean> {
  const notice: Message | null = await notify(action.app, action.guild, user, type, action.reason, durationMs);
  try {
    await work();
  } catch (err) {
    await notice?.delete().catch(() => undefined);
    throw err;
  }
  return notice !== null;
}

export async function banUser(action: Action, user: User, options: { deleteDays?: number; durationMs?: number } = {}): Promise<Outcome> {
  const notified = await withNotice(action, user, 'ban', options.durationMs, () =>
    action.guild.members.ban(user.id, { deleteMessageSeconds: (options.deleteDays ?? 0) * DAY_SECONDS, reason: auditReason(action) }));
  return finish(action, 'ban', user.id, notified, options.durationMs);
}

export async function kickMember(action: Action, member: GuildMember): Promise<Outcome> {
  const notified = await withNotice(action, member.user, 'kick', undefined, () => member.kick(auditReason(action)));
  return finish(action, 'kick', member.id, notified);
}

/** Ban then unban, to remove recent messages. If the unban fails the case says "ban", because that is what is in force. */
export async function softbanMember(action: Action, member: GuildMember, deleteDays: number): Promise<Outcome> {
  const notified = await withNotice(action, member.user, 'softban', undefined, () =>
    action.guild.members.ban(member.id, { deleteMessageSeconds: deleteDays * DAY_SECONDS, reason: auditReason(action) }));
  try {
    await action.guild.members.unban(member.id, auditReason(action));
  } catch (err) {
    if (!hasCode(err, CODES.unknownBan)) {
      action.app.log.warn({ err, guild: action.guild.id }, 'softban could not unban');
      return finish(action, 'ban', member.id, notified);
    }
  }
  return finish(action, 'softban', member.id, notified);
}

export async function timeoutMember(action: Action, member: GuildMember, durationMs: number): Promise<Outcome> {
  await member.timeout(durationMs, auditReason(action));
  const notice = await notify(action.app, action.guild, member.user, 'timeout', action.reason, durationMs);
  return finish(action, 'timeout', member.id, notice !== null, durationMs);
}

export async function removeTimeout(action: Action, member: GuildMember): Promise<Outcome> {
  await member.timeout(null, auditReason(action));
  return finish(action, 'untimeout', member.id, false);
}

/** Returns null when the user was not banned; stale records are closed either way. */
export async function unbanUser(action: Action, userId: string): Promise<Outcome | null> {
  try {
    await action.guild.members.unban(userId, auditReason(action));
  } catch (err) {
    if (!hasCode(err, CODES.unknownBan)) throw err;
    closeBan(action.app, action.guild.id, userId);
    return null;
  }
  return finish(action, 'unban', userId, false);
}

export function closeBan(app: App, guildId: string, userId: string): void {
  app.db.transaction(() => {
    endActive(app, guildId, userId, 'ban');
    app.scheduler.cancel(unbanKey(guildId, userId));
  })();
}

export const banStillActive = (app: App, guildId: string, caseNumber: number): boolean => getCase(app, guildId, caseNumber)?.active ?? true;

import type { App } from '../../core/app.js';
import type { Job } from '../../core/scheduler.js';
import { warningEmbed } from '../../ui/embeds.js';
import { banStillActive, unbanUser } from './actions.js';
import { UNBAN_JOB, unbanKey } from './cases.js';
import { CODES, hasCode } from './members.js';

const RETRY_MS = 15 * 60_000;
const GIVE_UP_MS = 7 * 86_400_000;
interface Payload { userId: string; caseNumber: number; due: number }

/** Lifts a temporary ban. Safe to run twice: the second run finds the case ended or the user already unbanned. */
export async function liftTempBan(app: App, job: Job): Promise<void> {
  const { userId, caseNumber, due } = job.payload as Payload;
  const guildId = job.guildId;
  if (!guildId || !banStillActive(app, guildId, caseNumber)) return;
  const guild = app.client.guilds.cache.get(guildId);
  if (!guild) return app.log.info({ guild: guildId }, 'temporary ban skipped, the bot left the server');
  const bot = guild.members.me?.user;
  try {
    if (!guild.available || !bot) throw new Error('Server is not available yet');
    await unbanUser({ app, guild, actor: { id: bot.id, username: bot.username }, reason: `Temporary ban ended (case #${caseNumber})` }, userId);
  } catch (err) {
    const refused = hasCode(err, CODES.missingPermissions, CODES.missingAccess);
    app.log.warn({ err, guild: guildId, case: caseNumber }, 'could not lift a temporary ban');
    if (refused || Date.now() - due > GIVE_UP_MS) {
      await app.services.tryGet('logs')?.send(guildId, 'moderation', warningEmbed(`I could not lift the temporary ban of <@${userId}> (case #${caseNumber})${refused ? ' because I am missing **Ban Members**' : ''}. Unban them by hand.`));
      return;
    }
    app.scheduler.schedule(UNBAN_JOB, Date.now() + RETRY_MS, job.payload, { guildId, key: unbanKey(guildId, userId) });
  }
}

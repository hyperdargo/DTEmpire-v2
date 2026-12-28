import type { EmbedBuilder, Guild, GuildAuditLogsEntry } from 'discord.js';
import type { App } from '../../../core/app.js';
import { safeText } from '../../../core/text.js';
import { COLORS, embed } from '../../../ui/embeds.js';
import { postLog, recordCase } from '../report.js';
import { antinukeSettings, type AntinukeSettings } from '../settings.js';
import { stateOf } from '../state.js';
import { trusted } from '../storage.js';
import { classify, describeCounts, exceeded, type Counts } from './logic.js';
import { quarantine, type QuarantineResult } from './quarantine.js';

/** The bot's own entries are skipped: what members do through it is counted by the `nukeGuard` service. */
export async function onAuditEntry(app: App, entry: GuildAuditLogsEntry, guild: Guild): Promise<void> {
  const s = app.settings.get(guild.id, antinukeSettings);
  const { executorId } = entry;
  if (!s.enabled || !executorId || executorId === guild.ownerId || executorId === guild.client.user.id) return;
  const action = classify(entry, guild);
  if (!action || trusted.has(app.db, guild.id, executorId)) return;
  const { nuke, nukeBusy } = stateOf(app);
  const key = `${guild.id}:${executorId}`;
  const counts = nuke.add(key, action.kind, action.count, s.windowSeconds * 1_000, Date.now());
  if (!exceeded(counts, s) || nukeBusy.has(key)) return;
  await stopAccount(app, guild, executorId, counts, s);
}

/** Quarantines (or only reports) an account that reached a limit, and tells the staff and the owner. */
export async function stopAccount(app: App, guild: Guild, userId: string, counts: Counts, s: Readonly<AntinukeSettings>): Promise<void> {
  const { nuke, nukeBusy } = stateOf(app);
  const key = `${guild.id}:${userId}`;
  nukeBusy.set(key, true);
  const reason = `Anti-nuke: ${describeCounts(counts)} within ${s.windowSeconds}s`;
  const result = s.action === 'quarantine' ? await quarantine(app, guild, userId, reason) : undefined;
  if (result?.status === 'clear') nuke.clear(key);
  if (result?.removed.length) await recordCase(app, { guildId: guild.id, type: 'quarantine', userId, moderatorId: guild.client.user.id, reason });
  await alert(app, guild, buildAlert(guild, userId, counts, s.windowSeconds, result));
}

function outcomeText(result: QuarantineResult | undefined): string {
  if (!result) return 'I did nothing, because anti-nuke is set to only alert. **Check this account now.**';
  const removed = result.removed.length ? `Removed: ${safeText(result.removed.join(', '), 500)}.` : '';
  switch (result.status) {
    case 'gone': return 'They are no longer in the server.';
    case 'clear': return `They have no dangerous permissions left. ${removed}\nThe server owner can undo this with \`/antinuke restore\`.`;
    case 'partial': return `**Only partly stopped. Act now.** ${removed}\n${safeText(result.problem ?? '', 500)}`;
    case 'failed': return `**I could not stop them. Act now.**\n${safeText(result.problem ?? '', 500)}`;
  }
}

function buildAlert(guild: Guild, userId: string, counts: Counts, seconds: number, result: QuarantineResult | undefined): EmbedBuilder {
  return embed('Anti-nuke alert', `<@${userId}> (\`${userId}\`) in **${safeText(guild.name, 100)}**`).setColor(COLORS.error).addFields(
    { name: 'What happened', value: `${describeCounts(counts)} within ${seconds} seconds` },
    { name: 'What I did', value: outcomeText(result) },
  );
}

/** Log channel and the owner's direct messages, because the log channel may be among the deleted ones. */
async function alert(app: App, guild: Guild, message: EmbedBuilder): Promise<void> {
  await postLog(app, guild.id, message);
  if (stateOf(app).ownerDms.take(guild.id)) return;
  try { await (await guild.fetchOwner()).send({ embeds: [message] }); } catch (err) { app.log.info({ err, guild: guild.id }, 'could not DM the owner about an anti-nuke alert'); }
}

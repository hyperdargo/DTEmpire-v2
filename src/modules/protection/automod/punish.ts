import type { GuildMember, Message } from 'discord.js';
import type { App } from '../../../core/app.js';
import { formatDuration } from '../../../core/duration.js';
import { safeText } from '../../../core/text.js';
import { warningEmbed } from '../../../ui/embeds.js';
import { botCan } from '../guards.js';
import { postLog, recordCase } from '../report.js';
import { ruleLabel, type AutomodSettings, type RuleId } from '../settings.js';
import { stateOf } from '../state.js';
import type { Violation } from './detect.js';

const BURST_RULES: ReadonlySet<RuleId> = new Set(['spam', 'duplicates']);
const BURST_QUIET_MS = 60_000, QUIET_MS = 10_000, NOTICE_MS = 8_000;

export const NOTICES: Record<RuleId, string> = {
  words: 'that language isn\'t allowed here.', invites: 'invite links aren\'t allowed here.', links: 'links aren\'t allowed in this channel.', mentions: 'that is too many mentions at once.',
  spam: 'slow down, you are sending messages too fast.', duplicates: 'please don\'t repeat the same message.', caps: 'please write with fewer capital letters.',
};

/** One punishment per burst: while the member is on the quiet list, messages are only removed. */
export async function punish(app: App, message: Message<true>, member: GuildMember | null, violation: Violation, s: Readonly<AutomodSettings>, removed: boolean): Promise<void> {
  const { punished } = stateOf(app);
  const key = `${message.guildId}:${message.author.id}`;
  if (punished.has(key)) return;
  const isBurst = BURST_RULES.has(violation.rule);
  punished.set(key, true, isBurst ? BURST_QUIET_MS : QUIET_MS);
  if (isBurst) await clearBurst(app, message, key, s);
  const result = await applyAction(app, message, member, violation, s);
  if (removed) await notify(app, message, violation.rule);
  await log(app, message, violation, result, removed);
}

async function clearBurst(app: App, message: Message<true>, key: string, s: Readonly<AutomodSettings>): Promise<void> {
  const earlier = stateOf(app).bursts.takeBurst(key, message.id, { windowMs: s.spamSeconds * 1_000, now: Date.now() });
  const channelIds = [...new Set(earlier.map((m) => m.channelId))];
  await Promise.all(channelIds.map(async (channelId) => {
    const channel = message.guild.channels.cache.get(channelId) ?? (channelId === message.channelId ? message.channel : undefined);
    if (!channel?.isTextBased()) return;
    await channel.bulkDelete(earlier.filter((m) => m.channelId === channelId).map((m) => m.id), true).catch((err: unknown) => app.log.debug({ err }, 'could not clear a burst'));
  }));
}

async function applyAction(app: App, message: Message<true>, member: GuildMember | null, { action, rule }: Violation, s: Readonly<AutomodSettings>): Promise<string> {
  const reason = `Automod: ${ruleLabel(rule)}`;
  const base = { guildId: message.guildId, userId: message.author.id, moderatorId: message.client.user.id, reason };
  if (action === 'timeout') {
    const durationMs = s.timeoutMinutes * 60_000;
    const done = !!member && botCan(member, 'moderatable') && await member.timeout(durationMs, reason).then(() => true, () => false);
    if (done) { await recordCase(app, { ...base, type: 'timeout', durationMs }); return `Timed out for ${formatDuration(durationMs)}`; }
    await recordCase(app, { ...base, type: 'warn' });
    return 'Warned. I could not time them out: I need Timeout Members and a role above theirs';
  }
  if (action === 'warn') { await recordCase(app, { ...base, type: 'warn' }); return 'Warned'; }
  // Only logged: a stored case for every removed message would bury the real ones.
  return 'No further action';
}

/** A short public note, because many members block direct messages. */
async function notify(app: App, message: Message<true>, rule: RuleId): Promise<void> {
  const note = await message.channel.send({ content: `<@${message.author.id}>, ${NOTICES[rule]}` }).catch(() => undefined);
  if (note) setTimeout(() => void note.delete().catch((err: unknown) => app.log.debug({ err }, 'could not delete automod note')), NOTICE_MS).unref();
}

async function log(app: App, message: Message<true>, { rule, detail }: Violation, result: string, removed: boolean): Promise<void> {
  const state = stateOf(app);
  if (!removed) {
    const key = `delete:${message.channelId}`;
    if (state.problems.has(key)) return;
    state.problems.set(key, true);
  }
  const hidden = state.eventLogs.take(`automod:${message.guildId}`);
  if (hidden === null) return;
  const embed = warningEmbed(`<@${message.author.id}> in <#${message.channelId}>`).setTitle(`Automod: ${ruleLabel(rule)}`).addFields(
    { name: 'Why', value: `||${safeText(detail, 200)}||` },
    { name: 'Message', value: safeText(message.content, 500) || '(no text)' },
    { name: 'Action', value: removed ? `Message deleted. ${result}.` : `${result}. I could not delete the message: I need Manage Messages in that channel.` },
  );
  await postLog(app, message.guildId, embed, hidden);
}

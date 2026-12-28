import type { EmbedBuilder, User } from 'discord.js';
import { formatDuration } from '../../core/duration.js';
import type { CaseRecord, CaseType } from '../../core/services.js';
import { safeText } from '../../core/text.js';
import { COLORS, embed } from '../../ui/embeds.js';

export const CASE_LABELS: Readonly<Record<CaseType, string>> = {
  ban: 'Ban', unban: 'Unban', kick: 'Kick', softban: 'Softban', timeout: 'Timeout', untimeout: 'Timeout removed', warn: 'Warning', note: 'Note', automod: 'Auto-moderation', quarantine: 'Quarantine',
};
const SEVERE: ReadonlySet<CaseType> = new Set(['ban', 'kick', 'softban', 'quarantine']);
const RELIEF: ReadonlySet<CaseType> = new Set(['unban', 'untimeout']);

const colorOf = (type: CaseType): number => (SEVERE.has(type) ? COLORS.error : RELIEF.has(type) ? COLORS.success : COLORS.warning);
export const nameOf = (user: Pick<User, 'id' | 'username'>): string => `**${safeText(user.username, 40)}** (\`${user.id}\`)`;
export const timestamp = (ms: number, style: 'R' | 'f' = 'R'): string => `<t:${Math.floor(ms / 1000)}:${style}>`;

export function caseEmbed(record: CaseRecord): EmbedBuilder {
  const result = embed(`Case #${record.number}: ${CASE_LABELS[record.type]}`)
    .setColor(colorOf(record.type))
    .setDescription(safeText(record.reason, 1000))
    .addFields({ name: 'Member', value: `<@${record.userId}> (\`${record.userId}\`)`, inline: true }, { name: 'Moderator', value: `<@${record.moderatorId}>`, inline: true })
    .setTimestamp(record.createdAt);
  if (record.durationMs !== undefined) result.addFields({ name: 'Duration', value: formatDuration(record.durationMs), inline: true });
  return result;
}

export function caseLine(record: CaseRecord): string {
  const duration = record.durationMs === undefined ? '' : ` for ${formatDuration(record.durationMs)}`;
  return `**#${record.number}** ${CASE_LABELS[record.type]}${duration}${record.active ? '' : ' (ended)'} · <@${record.userId}> · ${timestamp(record.createdAt)}\n${safeText(record.reason, 120)}`;
}

/** Splits lines into pages. */
export function linePages(title: string, lines: readonly string[], size = 8): EmbedBuilder[] {
  const pages: EmbedBuilder[] = [];
  for (let i = 0; i < lines.length; i += size) pages.push(embed(title, lines.slice(i, i + size).join('\n\n')));
  return pages;
}

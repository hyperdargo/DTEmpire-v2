import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type EmbedBuilder } from 'discord.js';
import { formatNumber, safeText, truncate } from '../../../core/text.js';
import { COLORS, embed } from '../../../ui/embeds.js';
import type { Giveaway } from './store.js';

export const mentionList = (ids: readonly string[]): string => ids.map((id) => `<@${id}>`).join(', ');
const when = (ms: number, style: 'R' | 'f') => `<t:${Math.floor(ms / 1000)}:${style}>`;

function requirements(g: Giveaway): string[] {
  return [
    ...(g.requiredRoleId ? [`Requires <@&${g.requiredRoleId}>`] : []),
    ...(g.minLevel > 1 ? [`Requires level ${g.minLevel}`] : []),
  ];
}

export function giveawayView(g: Giveaway, entries: number, winners: readonly string[] = []): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const body = {
    active: [`Ends ${when(g.endsAt, 'R')} (${when(g.endsAt, 'f')})`, `${g.winners} ${g.winners === 1 ? 'winner' : 'winners'}`, ...requirements(g)],
    ended: [`Ended ${when(g.endedAt ?? g.endsAt, 'R')}`, winners.length ? `Won by ${mentionList(winners)}` : 'Nobody eligible entered.'],
    cancelled: ['This giveaway was cancelled.'],
  }[g.status];
  const card = embed(`Giveaway: ${truncate(safeText(g.prize, 200), 230)}`, truncate([...body, `Hosted by <@${g.hostId}>`].join('\n'), 4000))
    .setFooter({ text: `Giveaway #${g.id}` });
  if (g.status !== 'active') card.setColor(COLORS.neutral);
  const button = new ButtonBuilder().setCustomId(`engagement:giveaway:${g.id}`).setStyle(ButtonStyle.Primary).setLabel(`Enter (${formatNumber(entries)})`).setDisabled(g.status !== 'active');
  return { embeds: [card], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)] };
}

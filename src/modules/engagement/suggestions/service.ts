import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, type EmbedBuilder, type GuildTextBasedChannel } from 'discord.js';
import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import { safeText, truncate } from '../../../core/text.js';
import type { ComponentInteraction } from '../../../core/types.js';
import { COLORS, embed, successEmbed } from '../../../ui/embeds.js';
import { Debouncer, perApp, textChannel } from '../util.js';
import { SuggestionStore, type Suggestion } from './store.js';

export const suggestionStore = perApp((app) => new SuggestionStore(app.db));
const MAX_PENDING = 5;
export const suggestionRefresh = perApp((app) => new Debouncer(app, 3_000));

export function suggestionView(s: Suggestion, votes: { up: number; down: number }): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const color = { pending: COLORS.brand, approved: COLORS.success, denied: COLORS.error }[s.status];
  const card = embed(`Suggestion #${s.number}`, truncate(`${safeText(s.content, 1_000)}\n\nFrom <@${s.authorId}>`, 4_096)).setColor(color);
  if (s.status !== 'pending') {
    card.addFields({ name: s.status === 'approved' ? 'Approved' : 'Denied', value: truncate(`${s.reason ? `${safeText(s.reason, 500)}\n` : ''}By <@${s.reviewerId}>`, 1024) });
  }
  const closed = s.status !== 'pending';
  const button = (dir: 'up' | 'down', label: string) => new ButtonBuilder().setCustomId(`engagement:suggestion:${s.number}:${dir}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(closed);
  return { embeds: [card], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button('up', `For (${votes.up})`), button('down', `Against (${votes.down})`))] };
}

export async function submitSuggestion(app: App, channel: GuildTextBasedChannel, authorId: string, content: string): Promise<Suggestion> {
  const store = suggestionStore(app);
  const guildId = channel.guild.id;
  if (store.countPending(guildId, authorId) >= MAX_PENDING) throw new UserError(`You already have ${MAX_PENDING} suggestions waiting for an answer.`);
  const suggestion = store.create({ guildId, channelId: channel.id, authorId, content, createdAt: Date.now() });
  try {
    const message = await channel.send({ ...suggestionView(suggestion, { up: 0, down: 0 }), allowedMentions: { parse: [] } });
    store.setMessage(guildId, suggestion.number, message.id);
    return { ...suggestion, messageId: message.id };
  } catch (err) {
    store.remove(guildId, suggestion.number);
    throw err;
  }
}

export async function onSuggestionVote(app: App, interaction: ComponentInteraction, params: string[]): Promise<void> {
  if (!interaction.isButton() || !interaction.inCachedGuild()) return;
  const [rawNumber, direction] = params;
  const store = suggestionStore(app);
  const number = Number(rawNumber);
  const suggestion = Number.isSafeInteger(number) ? store.get(interaction.guildId, number) : undefined;
  if (!suggestion || suggestion.messageId !== interaction.message.id || (direction !== 'up' && direction !== 'down')) throw new UserError('This suggestion no longer exists.');
  const result = store.vote(interaction.guildId, number, interaction.user.id, direction === 'up' ? 1 : -1);
  if (!result) throw new UserError('This suggestion was already reviewed.');
  const text = result === 'removed' ? 'Your vote was taken back.' : `You voted ${direction === 'up' ? 'for' : 'against'} it.`;
  await interaction.reply({ embeds: [successEmbed(text)], flags: MessageFlags.Ephemeral });
  suggestionRefresh(app).run(`suggestion:${interaction.guildId}:${number}`, () => refreshSuggestion(app, suggestion.guildId, number));
}

/** False when the message can't be updated, usually because it was deleted. */
export async function refreshSuggestion(app: App, guildId: string, number: number): Promise<boolean> {
  const store = suggestionStore(app);
  const suggestion = store.get(guildId, number);
  const guild = app.client.guilds.cache.get(guildId);
  const channel = suggestion && guild ? textChannel(guild, suggestion.channelId) : undefined;
  if (!suggestion?.messageId || !channel) return false;
  try {
    await channel.messages.edit(suggestion.messageId, suggestionView(suggestion, store.votes(guildId, number)));
    return true;
  } catch (err) {
    app.log.debug({ err, guild: guildId, suggestion: number }, 'could not update suggestion');
    return false;
  }
}

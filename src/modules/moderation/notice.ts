import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Guild, type Message, type User } from 'discord.js';
import type { App } from '../../core/app.js';
import { formatDuration } from '../../core/duration.js';
import type { CaseType } from '../../core/services.js';
import { safeText } from '../../core/text.js';
import { warningEmbed } from '../../ui/embeds.js';
import { settingsFor } from './settings.js';

const VERBS: Partial<Record<CaseType, string>> = { ban: 'banned from', kick: 'kicked from', softban: 'kicked from', timeout: 'timed out in', warn: 'warned in' };

export function appealsOpen(app: App, guildId: string): boolean {
  const settings = settingsFor(app, guildId);
  return settings.appealsEnabled && !!settings.appealsChannelId;
}

function appealRow(guildId: string, type: 'ban' | 'timeout'): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`moderation:appeal:${guildId}:${type}`).setLabel('Appeal').setStyle(ButtonStyle.Secondary));
}

/** Tells the user what happened. Returns null when the setting is off or their messages are closed. */
export async function notify(app: App, guild: Guild, user: User, type: CaseType, reason: string, durationMs?: number): Promise<Message | null> {
  const verb = VERBS[type];
  if (!verb || user.bot || !settingsFor(app, guild.id).dmOnAction) return null;
  const duration = durationMs === undefined ? '' : ` for ${formatDuration(durationMs)}`;
  const text = `You were ${verb} **${safeText(guild.name, 100)}**${duration}.\n**Reason:** ${safeText(reason, 1000)}`;
  const canAppeal = (type === 'ban' || type === 'timeout') && appealsOpen(app, guild.id);
  try {
    return await user.send({ embeds: [warningEmbed(text)], components: canAppeal ? [appealRow(guild.id, type)] : [] });
  } catch (err) {
    app.log.debug({ err, guild: guild.id }, 'could not message a punished user');
    return null;
  }
}

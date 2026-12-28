import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type EmbedBuilder } from 'discord.js';
import { formatNumber, safeText } from '../../core/text.js';
import { COLORS, embed } from '../../ui/embeds.js';
import { LOOP_NAMES } from './rules.js';
import { requesterOf, type MusicPlayer, type Track } from './types.js';

export function clock(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
export const lengthOf = (track: Track): string => (track.info.isStream ? 'live' : clock(track.info.duration));

/** Titles come from strangers' uploads: always escaped, linked only to plain https addresses. */
export function trackLink(track: Track, max = 80, maxUrl = 400): string {
  const title = safeText(track.info.title || 'Unknown title', max);
  const { uri } = track.info;
  return uri && uri.length <= maxUrl && /^https:\/\/[^\s()<>]+$/.test(uri) ? `[${title}](${uri})` : `**${title}**`;
}
const requester = (track: Track, botId: string): string => {
  const id = requesterOf(track);
  return !id || id === botId ? 'DJ mode' : `<@${id}>`;
};

export function progressBar(position: number, duration: number, width = 16): string {
  const at = duration > 0 ? Math.min(width - 1, Math.floor((Math.min(position, duration) / duration) * width)) : 0;
  return `${'▬'.repeat(at)}●${'▬'.repeat(width - 1 - at)}`;
}

export function trackEmbed(player: MusicPlayer, track: Track, botId: string, djMode: boolean): EmbedBuilder {
  const next = player.queue.tracks[0];
  const card = embed(player.paused ? 'Paused' : 'Now playing', trackLink(track, 200)).addFields(
    { name: 'Artist', value: safeText(track.info.author || 'Unknown', 100), inline: true },
    { name: 'Length', value: lengthOf(track), inline: true },
    { name: 'Requested by', value: requester(track, botId), inline: true },
  ).setFooter({ text: [`Volume ${player.volume}%`, `Loop ${LOOP_NAMES[player.repeatMode]}`, `${formatNumber(player.queue.tracks.length)} in queue`, ...(djMode ? ['DJ mode on'] : [])].join(' | ') });
  if (next) card.addFields({ name: 'Up next', value: trackLink(next) });
  if (track.info.artworkUrl && /^https:\/\/\S{1,1000}$/.test(track.info.artworkUrl)) card.setThumbnail(track.info.artworkUrl);
  return card;
}

export function closedEmbed(reason: string): EmbedBuilder { return embed('Music stopped', reason).setColor(COLORS.neutral); }

export function controlRow(paused: boolean): ActionRowBuilder<ButtonBuilder> {
  const button = (id: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`music:${id}`).setLabel(label).setStyle(style);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    button('toggle', paused ? 'Resume' : 'Pause', ButtonStyle.Primary), button('skip', 'Skip'), button('stop', 'Stop', ButtonStyle.Danger), button('loop', 'Loop'), button('shuffle', 'Shuffle'),
  );
}

const PER_PAGE = 10;
export function queuePages(player: MusicPlayer, botId: string): EmbedBuilder[] {
  const { current, tracks } = player.queue;
  const total = [current, ...tracks].reduce((sum, t) => sum + (t && !t.info.isStream ? t.info.duration : 0), 0);
  const head = current ? `**Now:** ${trackLink(current)} (${lengthOf(current)})\n\n` : '';
  const count = Math.max(1, Math.ceil(tracks.length / PER_PAGE));
  return Array.from({ length: count }, (_, page) => {
    const lines = tracks.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((t, i) => `\`${page * PER_PAGE + i + 1}.\` ${trackLink(t, 45, 100)} (${lengthOf(t)}), ${requester(t, botId)}`);
    return embed('Queue', head + (lines.join('\n') || 'Nothing is waiting.'))
      .setFooter({ text: `${formatNumber(tracks.length)} waiting | ${clock(total)} in total | Loop ${LOOP_NAMES[player.repeatMode]}` });
  });
}

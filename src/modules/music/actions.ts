import { randomBytes } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type EmbedBuilder } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Ctx } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { truncate } from '../../core/text.js';
import { TtlMap } from '../../core/ttlMap.js';
import { embed } from '../../ui/embeds.js';
import { paginate } from '../../ui/interactive.js';
import { relatedQueries } from './autoplay.js';
import { lengthOf, progressBar, clock, queuePages, trackEmbed, trackLink } from './format.js';
import { isPlayableUrl, MAX_QUERY, parseQuery } from './query.js';
import { musicOf } from './registry.js';
import type { Added } from './service.js';
import type { Track } from './types.js';

export interface Choice { guildId: string; userId: string; tracks: Track[] }
/** Search results waiting for a click. The token is unguessable and the owner is checked as well. */
const choices = new TtlMap<string, Choice>(5 * 60_000, 2_000);
const suggestions = new TtlMap<string, { name: string; value: string }[]>(5 * 60_000, 2_000);
const typing = new RateLimiter(8, 10_000);

export function addedText(result: Added, tracks: readonly Track[], playlist: string | null): EmbedBuilder {
  const what = playlist && tracks.length > 1 ? `**${result.added}** tracks from the playlist` : trackLink(tracks[0]!, 150);
  const card = embed(result.startedNow ? 'Playing' : 'Added to the queue', `${what}${result.startedNow ? '' : `\nPosition ${result.position}`}`);
  if (result.left) card.addFields({ name: 'Left out', value: `${result.left} did not fit in the queue or your limit.` });
  return card;
}

export async function play(ctx: Ctx, input: string): Promise<void> {
  const { service } = musicOf(ctx.app);
  service.assertOnline();
  const query = parseQuery(input);
  if (!ctx.member.voice.channelId) throw new UserError('Join a voice channel first.');
  const { tracks, playlist } = await service.search(query, ctx.user.id);
  const wanted = playlist ? tracks : tracks.slice(0, 1);
  const result = await service.enqueue(ctx.member, ctx.channel.id, wanted);
  await ctx.reply(addedText(result, wanted, playlist));
}

export async function smartSearch(ctx: Ctx, input: string): Promise<void> {
  const { service } = musicOf(ctx.app);
  service.assertOnline();
  const { tracks: found } = await service.search(parseQuery(input), ctx.user.id);
  const tracks = found.slice(0, 5);
  if (!tracks.length) throw new UserError('I found nothing for that.');
  const token = randomBytes(9).toString('hex');
  choices.set(token, { guildId: ctx.guild.id, userId: ctx.user.id, tracks });
  const buttons = tracks.map((_, i) => new ButtonBuilder().setCustomId(`music:pick:${token}:${i}`).setLabel(String(i + 1)).setStyle(ButtonStyle.Secondary));
  await ctx.reply({
    embeds: [embed('Search results', tracks.map((t, i) => `**${i + 1}.** ${trackLink(t)} (${lengthOf(t)})`).join('\n')).setFooter({ text: 'Pick a track within 5 minutes.' })],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)],
  });
}

/** Hands out each search result once, to the member who searched. */
export function takeChoice(token: string | undefined, index: string | undefined, guildId: string, userId: string): { track: Track; putBack: () => void } {
  const choice = token ? choices.get(token) : undefined;
  if (!token || !choice || choice.guildId !== guildId) throw new UserError('That search has expired. Search again.');
  if (choice.userId !== userId) throw new UserError('Only the person who searched can pick.');
  const track = /^[0-4]$/.test(index ?? '') ? choice.tracks[Number(index)] : undefined;
  if (!track) throw new UserError('That is not one of the results.');
  choices.delete(token);
  return { track, putBack: () => { choices.set(token, choice); } };
}

export async function recommend(ctx: Ctx, mood: string | undefined): Promise<void> {
  const { service } = musicOf(ctx.app);
  service.assertOnline();
  if (!ctx.member.voice.channelId) throw new UserError('Join a voice channel first.');
  const queries = moodQueries(mood) ?? relatedQueries(currentOrFail(ctx));
  const tracks = await service.fresh(ctx.guild.id, queries, ctx.user.id);
  if (!tracks.length) throw new UserError('I found nothing new to recommend. Try another mood.');
  const { added, left } = await service.enqueue(ctx.member, ctx.channel.id, tracks);
  const card = embed('Recommendations queued', tracks.slice(0, added).map((t, i) => `**${i + 1}.** ${trackLink(t)}`).join('\n'));
  if (left) card.addFields({ name: 'Left out', value: `${left} did not fit in the queue or your limit.` });
  await ctx.reply(card);
}
function moodQueries(mood: string | undefined) {
  if (!mood) return undefined;
  const query = parseQuery(mood);
  if (query.kind === 'url') throw new UserError('Describe a mood or genre, for example `rainy evening jazz`.');
  return [{ kind: 'text' as const, text: `${query.text} music` }, { kind: 'text' as const, text: `best ${query.text} songs` }];
}
function currentOrFail(ctx: Ctx): Track {
  try { return musicOf(ctx.app).service.active(ctx.guild.id).current; } catch { throw new UserError('Play something first, or give me a mood.'); }
}

export async function showQueue(ctx: Ctx): Promise<void> {
  const { player } = musicOf(ctx.app).service.active(ctx.guild.id);
  await paginate(ctx, queuePages(player, ctx.app.env.CLIENT_ID));
}
export async function nowPlaying(ctx: Ctx): Promise<void> {
  const { service } = musicOf(ctx.app);
  const { player, current } = service.active(ctx.guild.id);
  const card = trackEmbed(player, current, ctx.app.env.CLIENT_ID, service.settings(ctx.guild.id).djMode);
  if (!current.info.isStream) {
    const at = Math.min(player.position, current.info.duration);
    card.addFields({ name: 'Progress', value: `${progressBar(at, current.info.duration)}\n${clock(at)} / ${clock(current.info.duration)}` });
  }
  await ctx.reply(card);
}
export async function volume(ctx: Ctx, level: number | undefined): Promise<void> {
  const { service, controls } = musicOf(ctx.app);
  if (level === undefined) await ctx.reply(embed('Volume', `${service.active(ctx.guild.id).player.volume}%`));
  else await ctx.success(await controls.volume(ctx.member, level));
}

/** Search-as-you-type for /play. Quiet about every problem: an empty list is a fine answer. */
export async function suggest(app: App, typed: string, userId: string): Promise<{ name: string; value: string }[]> {
  const { service } = musicOf(app);
  const key = typed.trim().toLowerCase().slice(0, MAX_QUERY);
  if (key.length < 3 || !service.backend.available) return [];
  const known = suggestions.get(key);
  if (known) return known;
  if (typing.take(userId)) return [];
  try {
    const query = parseQuery(typed);
    if (query.kind === 'url') return [];
    // Discord drops the answer after 3 seconds.
    const found = await Promise.race([service.backend.search(query, userId), new Promise<null>((resolve) => { setTimeout(resolve, 2_500, null).unref(); })]);
    if (!found) return [];
    const list = found.tracks.slice(0, 10).map((t) => suggestion(t));
    suggestions.set(key, list);
    return list;
  } catch { return []; }
}
function suggestion(track: Track): { name: string; value: string } {
  const { title, author, uri } = track.info;
  const plain = `${title} ${author}`.replaceAll(':', ' ');
  return { name: truncate(`${title} - ${author} (${lengthOf(track)})`, 100), value: uri && uri.length <= 100 && isPlayableUrl(uri) ? uri : truncate(plain, 100) };
}

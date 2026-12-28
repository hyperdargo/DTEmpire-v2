export const DEFAULT_EMOJI = '⭐';

const plain = (text: string) => text.replaceAll('\ufe0f', '');

/** Comparison key: the id of a custom emoji, or the unicode emoji without variation selectors. Null when it is not one emoji. */
export function parseStarEmoji(text: string): string | null {
  const custom = /^<a?:\w{2,32}:(\d{17,20})>$/.exec(text.trim());
  if (custom) return custom[1]!;
  const value = plain(text.trim());
  if (!value || value.length > 32 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value)) return null;
  const graphemes = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)];
  return graphemes.length === 1 ? value : null;
}

export function matchesEmoji(configured: string, emoji: { id: string | null; name: string | null }): boolean {
  return parseStarEmoji(configured) === (emoji.id ?? plain(emoji.name ?? ''));
}

export interface Reactor { id: string; bot: boolean }
/** `total` is Discord's count and `sample` the users we fetched (at most 100): self-stars and bots in the sample do not count. */
export function countStars(total: number, sample: readonly Reactor[], authorId: string): number {
  const valid = sample.filter((u) => !u.bot && u.id !== authorId).length;
  return total > sample.length && sample.length >= 100 ? total - (sample.length - valid) : valid;
}

export interface SourceFacts { channelId: string; parentId: string | null; nsfw: boolean; everyoneCanView: boolean; authorIsBot: boolean; system: boolean }
export interface BoardFacts { channelId: string; nsfw: boolean; ignoredChannels: readonly string[] }

/** Whether a message may be reposted at all, whatever its star count. */
export function mayRepost(source: SourceFacts, board: BoardFacts): boolean {
  if (source.authorIsBot || source.system || !source.everyoneCanView) return false;
  if (source.nsfw && !board.nsfw) return false;
  const places = [source.channelId, source.parentId];
  return !places.includes(board.channelId) && !places.some((id) => id !== null && board.ignoredChannels.includes(id));
}

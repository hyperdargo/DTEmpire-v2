import { randomInt } from 'node:crypto';
import type { Query } from './query.js';
import type { ProfileId } from './settings.js';
import type { Track } from './types.js';

/** Searches behind each DJ mode profile. `default` follows the last track instead. */
export const PROFILE_SEEDS: Readonly<Record<Exclude<ProfileId, 'default'>, readonly string[]>> = {
  gaming: ['gaming music electronic', 'drum and bass gaming', 'synthwave gaming', 'dubstep gaming', 'epic gaming soundtrack'],
  chill: ['chill electronic', 'ambient pop chill', 'chillhop', 'soft indie chill', 'downtempo'],
  party: ['party hits', 'dance pop hits', 'feel good party anthems', 'club hits', 'throwback party songs'],
  focus: ['instrumental focus music', 'ambient electronic focus', 'soft piano focus', 'deep focus instrumental', 'minimal ambient study'],
  edm: ['edm hits', 'progressive house', 'big room house', 'melodic dubstep', 'festival edm'],
  lofi: ['lofi hip hop', 'lofi study beats', 'cozy lofi', 'jazzy lofi', 'lofi chill beats'],
};
export const BATCH = 5;
const MIN_MS = 30_000, MAX_MS = 15 * 60_000;

/** Tracks like this one: YouTube's own mix when possible, otherwise more from the artist. */
export function relatedQueries(track: Track): Query[] {
  const { identifier, sourceName, author, title } = track.info;
  const mix: Query[] = sourceName.startsWith('youtube') && /^[\w-]{11}$/.test(identifier)
    ? [{ kind: 'url', url: `https://www.youtube.com/watch?v=${identifier}&list=RD${identifier}` }] : [];
  return [...mix, text(author && author !== 'Unknown artist' ? `${author} songs` : title)];
}

export function autoplayQueries(profile: ProfileId, last: Track | null, random: (max: number) => number = randomInt): Query[] {
  if (profile === 'default') return last ? relatedQueries(last) : [];
  const seeds = PROFILE_SEEDS[profile];
  const first = random(seeds.length);
  return [text(seeds[first]!), text(seeds[(first + 1) % seeds.length]!)];
}
/** Colons would be read as a Lavalink source prefix. */
const text = (value: string): Query => ({ kind: 'text', text: value.replaceAll(':', ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'popular music' });

/** Same song from another upload still counts as a repeat. */
export function songKey(track: Track): string {
  const title = track.info.title.toLowerCase().replace(/[([{].*?[)\]}]/g, '').replace(/\b(official|video|audio|lyrics?|remaster(ed)?|hd|hq|4k|music)\b/g, '');
  return title.replace(/[^\p{L}\p{N}]+/gu, '') || track.info.identifier;
}

export function pickFresh(candidates: readonly Track[], heard: Iterable<string>, count = BATCH): Track[] {
  const seen = new Set(heard);
  const picked: Track[] = [];
  for (const track of candidates) {
    if (picked.length >= count) break;
    const { isStream, duration } = track.info;
    const key = songKey(track);
    if (isStream || duration < MIN_MS || duration > MAX_MS || seen.has(key)) continue;
    seen.add(key);
    picked.push(track);
  }
  return picked;
}

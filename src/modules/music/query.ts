import { UserError } from '../../core/errors.js';

export type Query = { kind: 'url'; url: string } | { kind: 'text'; text: string };

export const MAX_QUERY = 500;

/**
 * Lavalink fetches unknown URLs itself, from inside the host's network. Only these hosts may ever reach it.
 * `*.bandcamp.com` is the single wildcard, because every artist has a subdomain there.
 */
const HOSTS: ReadonlySet<string> = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com',
  'open.spotify.com', 'spotify.link',
  'music.apple.com',
  'deezer.com', 'www.deezer.com', 'link.deezer.com',
  'tidal.com', 'www.tidal.com', 'listen.tidal.com',
  'bandcamp.com',
]);
const BANDCAMP_ARTIST = /^[a-z0-9][a-z0-9-]*\.bandcamp\.com$/;
const YOUTUBE_PATH = /^\/(?:watch|playlist|(?:shorts|live|embed|v)\/[\w-]+)\/?$/;
/** Everything else is dropped, so a provider's own redirect links cannot carry a target. */
const KEPT_PARAMS = ['v', 'list', 'i', 'secret_token'] as const;

/** Second line of defence inside lavalink-client: the same hosts as anchored patterns. */
export const LINK_WHITELIST: RegExp[] = [
  ...[...HOSTS].map((host) => new RegExp(`^https://${host.replaceAll('.', '\\.')}/`)),
  /^https:\/\/[a-z0-9][a-z0-9-]*\.bandcamp\.com\//,
];

const NOT_ALLOWED = 'I can only play links from YouTube, SoundCloud, Spotify, Apple Music, Deezer, Tidal and Bandcamp.';

export function parseQuery(input: string): Query {
  let text = input.replace(/\p{Cf}/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  text = /^<([^<>\s]+)>$/.exec(text)?.[1] ?? text;
  if (!text) throw new UserError('Give me a song name or a link.');
  if (text.length > MAX_QUERY) throw new UserError(`Keep it under ${MAX_QUERY} characters.`);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return { kind: 'url', url: checkUrl(text) };
  // "local:/etc/passwd", "http:10.0.0.1" and "ytsearch:x" select a Lavalink source, so nothing prefix-like gets through.
  if (/^[^\s:]+:\S/.test(text)) throw new UserError('Type plain words to search, or paste a full link.');
  // lavalink-client also knows names with spaces ("youtube music:https://..."), so no colon survives at all.
  text = text.replaceAll(':', ' ').replace(/\s+/g, ' ').trim();
  if (!text) throw new UserError('Give me a song name or a link.');
  return { kind: 'text', text };
}

/** Returns a rebuilt https URL on an allowed host, or throws. */
function checkUrl(raw: string): string {
  const url = URL.parse(raw);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new UserError(NOT_ALLOWED);
  if (url.username || url.password || url.port) throw new UserError(NOT_ALLOWED);
  const host = url.hostname;
  if (!HOSTS.has(host) && !BANDCAMP_ARTIST.test(host)) throw new UserError(NOT_ALLOWED);
  if (/(^|\.)youtube\.com$/.test(host) && !YOUTUBE_PATH.test(url.pathname)) throw new UserError('That YouTube link is not a video or playlist.');
  const params = new URLSearchParams();
  for (const name of KEPT_PARAMS) {
    const value = url.searchParams.get(name);
    if (value && /^[\w-]{1,100}$/.test(value)) params.set(name, value);
  }
  const query = params.toString();
  return `https://${host}${url.pathname}${query ? `?${query}` : ''}`;
}

export function isPlayableUrl(value: string): boolean {
  try { return parseQuery(value).kind === 'url'; } catch { return false; }
}

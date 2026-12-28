import { z } from 'zod';
import type { Env } from '../../../core/env.js';
import { UserError } from '../../../core/errors.js';
import { safeFetch, type SafeFetchOptions, type SafeResponse } from '../../../core/safeFetch.js';

export type Fetcher = (url: string, options?: SafeFetchOptions) => Promise<SafeResponse>;
export interface MediaItem { id: string; title: string; url: string; image?: string; kind: 'video' | 'live'; publishedAt: number }
export interface Account { accountId: string; name: string }
export interface Platform {
  id: 'youtube' | 'twitch';
  label: string;
  /** Normal time between checks of one account. */
  pollMs: number;
  /** Accounts handled per run, at least and at most. */
  batch: number;
  maxBatch?: number;
  unavailable(env: Env): string | null;
  resolve(env: Env, input: string): Promise<Account>;
  /** Current items per account. An account that failed holds an Error. */
  latest(env: Env, accountIds: readonly string[]): Promise<Map<string, MediaItem[] | Error>>;
}

export const TIKTOK_NOTE = 'TikTok has no official feed that bots may read, so TikTok notifications are not available.';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
export function decodeXml(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()]!;
    const code = dec ? Number(dec) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
const tag = (xml: string, name: string): string | undefined => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

export function parseYouTubeFeed(xml: string): { name: string; items: MediaItem[] } {
  const items = xml.split('<entry>').slice(1, 31).flatMap((entry): MediaItem[] => {
    const id = tag(entry, 'yt:videoId');
    const publishedAt = Date.parse(tag(entry, 'published') ?? '');
    if (!id || !/^[\w-]{11}$/.test(id) || Number.isNaN(publishedAt)) return [];
    return [{ id, title: decodeXml(tag(entry, 'title') ?? 'New video'), url: `https://www.youtube.com/watch?v=${id}`, image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, kind: 'video', publishedAt }];
  });
  return { name: decodeXml(tag(xml.split('<entry>')[0]!, 'name') ?? 'YouTube channel'), items };
}

/** What someone typed for a YouTube channel: an id, a link or an @handle. */
export function readYouTubeInput(input: string): { id: string } | { handle: string } | null {
  const text = input.trim();
  const id = /^(?:https?:\/\/(?:www\.|m\.)?youtube\.com\/channel\/)?(UC[\w-]{22})(?:[/?].*)?$/.exec(text)?.[1];
  if (id) return { id };
  const handle = /^(?:https?:\/\/(?:www\.|m\.)?youtube\.com\/)?@?([\p{L}\p{N}_.-]{3,30})(?:[/?].*)?$/u.exec(text)?.[1];
  return handle ? { handle } : null;
}

const json = (response: SafeResponse): unknown => JSON.parse(response.body.toString('utf8'));
function expectOk(response: SafeResponse, what: string): SafeResponse {
  if (response.status !== 200) throw new Error(`${what} answered ${response.status}`);
  return response;
}

export function youtube(fetcher: Fetcher = safeFetch): Platform {
  const feed = async (id: string) => parseYouTubeFeed(expectOk(await fetcher(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(id)}`), 'YouTube feed').body.toString('utf8'));
  const found = z.object({ items: z.array(z.object({ id: z.string().regex(/^UC[\w-]{22}$/), snippet: z.object({ title: z.string() }) })).default([]) });
  return {
    id: 'youtube', label: 'YouTube', pollMs: 10 * 60_000, batch: 40, maxBatch: 500,
    unavailable: () => null,
    async resolve(env, input) {
      const query = readYouTubeInput(input);
      if (!query) throw new UserError('Give a YouTube channel link, an @handle or a channel ID.');
      if ('id' in query) {
        const response = await fetcher(`https://www.youtube.com/feeds/videos.xml?channel_id=${query.id}`);
        if (response.status === 404) throw new UserError('I could not find that YouTube channel.');
        return { accountId: query.id, name: parseYouTubeFeed(expectOk(response, 'YouTube feed').body.toString('utf8')).name };
      }
      if (!env.YOUTUBE_API_KEY) throw new UserError('Handles can\'t be looked up on this bot. Use the channel ID instead, it starts with `UC` (on YouTube: About, Share channel, Copy channel ID).');
      const url = `https://www.googleapis.com/youtube/v3/channels?part=snippet&forHandle=${encodeURIComponent(`@${query.handle}`)}`;
      const [channel] = found.parse(json(expectOk(await fetcher(url, { headers: { 'x-goog-api-key': env.YOUTUBE_API_KEY } }), 'YouTube API'))).items;
      if (!channel) throw new UserError('I could not find that YouTube channel.');
      return { accountId: channel.id, name: channel.snippet.title };
    },
    async latest(_env, ids) {
      const out = new Map<string, MediaItem[] | Error>();
      for (let i = 0; i < ids.length; i += 5) {
        await Promise.all(ids.slice(i, i + 5).map(async (id) => {
          try { out.set(id, (await feed(id)).items); } catch (err) { out.set(id, err instanceof Error ? err : new Error('Feed failed')); }
        }));
      }
      return out;
    },
  };
}

/** Most accounts Twitch accepts in one request. */
const TWITCH_IDS = 100;

export function twitch(fetcher: Fetcher = safeFetch, now: () => number = Date.now): Platform {
  let token: { value: string; expires: number } | undefined;
  const authorize = async (env: Env): Promise<string> => {
    if (token && token.expires > now()) return token.value;
    const body = new URLSearchParams({ client_id: env.TWITCH_CLIENT_ID!, client_secret: env.TWITCH_CLIENT_SECRET!, grant_type: 'client_credentials' }).toString();
    const response = await fetcher('https://id.twitch.tv/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    const data = z.object({ access_token: z.string(), expires_in: z.number() }).parse(json(expectOk(response, 'Twitch login')));
    token = { value: data.access_token, expires: now() + Math.max(60, data.expires_in - 300) * 1000 };
    return token.value;
  };
  const get = async (env: Env, path: string): Promise<unknown> => {
    const call = async () => fetcher(`https://api.twitch.tv/helix/${path}`, { headers: { 'client-id': env.TWITCH_CLIENT_ID!, authorization: `Bearer ${await authorize(env)}` } });
    let response = await call();
    if (response.status === 401) { token = undefined; response = await call(); }
    return json(expectOk(response, 'Twitch API'));
  };
  const users = z.object({ data: z.array(z.object({ id: z.string().regex(/^\d+$/), display_name: z.string() })) });
  const streams = z.object({ data: z.array(z.object({ id: z.string(), user_id: z.string(), user_login: z.string().regex(/^\w+$/), title: z.string(), started_at: z.string(), type: z.string() })) });
  const live = async (env: Env, ids: readonly string[]): Promise<Map<string, MediaItem[]>> => {
    const { data } = streams.parse(await get(env, `streams?first=${TWITCH_IDS}&${ids.map((id) => `user_id=${encodeURIComponent(id)}`).join('&')}`));
    return new Map(ids.map((id) => [id, data.filter((s) => s.user_id === id && s.type === 'live').map((s): MediaItem => ({
      id: s.id, title: s.title || 'Live now', url: `https://www.twitch.tv/${s.user_login}`, kind: 'live', publishedAt: Date.parse(s.started_at),
    }))]));
  };
  return {
    id: 'twitch', label: 'Twitch', pollMs: 2 * 60_000, batch: 100, maxBatch: 10_000,
    unavailable: (env) => (env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET ? null : 'Twitch notifications are not set up on this bot.'),
    async resolve(env, input) {
      const login = /^(?:https?:\/\/(?:www\.|m\.)?twitch\.tv\/)?@?(\w{3,25})(?:[/?].*)?$/.exec(input.trim())?.[1];
      if (!login) throw new UserError('Give a Twitch name or channel link.');
      const [user] = users.parse(await get(env, `users?login=${login.toLowerCase()}`)).data;
      if (!user) throw new UserError('I could not find that Twitch channel.');
      return { accountId: user.id, name: user.display_name };
    },
    async latest(env, ids) {
      const out = new Map<string, MediaItem[] | Error>();
      for (let i = 0; i < ids.length; i += TWITCH_IDS) {
        const part = ids.slice(i, i + TWITCH_IDS);
        try { for (const [id, items] of await live(env, part)) out.set(id, items); } catch (err) {
          for (const id of part) out.set(id, err instanceof Error ? err : new Error('Twitch failed'));
        }
      }
      return out;
    },
  };
}

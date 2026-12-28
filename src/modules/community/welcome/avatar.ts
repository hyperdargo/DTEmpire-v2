import type { App } from '../../../core/app.js';
import { safeFetch } from '../../../core/safeFetch.js';

export function isDiscordCdn(input: string): boolean {
  try { const url = new URL(input); return url.protocol === 'https:' && url.hostname === 'cdn.discordapp.com' && !url.port; } catch { return false; }
}

/** The avatar image, or null when it can't be loaded; the card then shows an initial. */
export async function fetchAvatar(app: App, url: string, fetcher: typeof safeFetch = safeFetch): Promise<Buffer | null> {
  if (!isDiscordCdn(url)) return null;
  try {
    const response = await fetcher(url, { maxBytes: 2_000_000, timeoutMs: 4_000, maxRedirects: 0 });
    return response.status === 200 && String(response.headers['content-type']).startsWith('image/') ? response.body : null;
  } catch (err) { app.log.debug({ err }, 'avatar could not be loaded'); return null; }
}

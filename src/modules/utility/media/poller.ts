import type { App } from '../../../core/app.js';
import { safeText, truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import { mediaSettings } from '../settings.js';
import { cannotPost, DAY, HOUR, locate, NO_PINGS } from '../shared.js';
import type { MediaItem, Platform } from './platforms.js';

const MAX_BACKOFF = 6 * HOUR;
const MAX_AGE = 2 * DAY;
const MAX_PER_CHECK = 3;
export interface Feed { id: number; guild_id: string; platform: Platform['id']; account_id: string; name: string; channel_id: string | null; created_by: string; created_at: number }

export const backoff = (pollMs: number, failures: number): number => Math.min(MAX_BACKOFF, pollMs * 2 ** Math.min(failures, 12));

/** Marks everything as seen and returns what deserves a post, oldest first. The first look only marks. */
export function takeNew(app: App, platform: Platform['id'], accountId: string, items: readonly MediaItem[], primed: boolean, now: number): MediaItem[] {
  const insert = app.db.prepare('INSERT OR IGNORE INTO utility_feed_seen (platform, account_id, item_id, seen_at) VALUES (?, ?, ?, ?)');
  const fresh = app.db.transaction(() => items.filter((item) => insert.run(platform, accountId, item.id, now).changes > 0))();
  if (!primed) return [];
  // An old video can slide back into a feed when a newer one is deleted. That is not news.
  return fresh.filter((i) => now - i.publishedAt < MAX_AGE).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, MAX_PER_CHECK).reverse();
}

export function saveState(app: App, platform: Platform, accountId: string, ok: boolean, failures: number, now: number): void {
  app.db.prepare('INSERT INTO utility_feed_state (platform, account_id, primed, failures, next_check) VALUES (?, ?, ?, ?, ?) ON CONFLICT (platform, account_id) DO UPDATE SET primed = max(primed, excluded.primed), failures = excluded.failures, next_check = excluded.next_check')
    .run(platform.id, accountId, Number(ok), ok ? 0 : failures + 1, now + (ok ? platform.pollMs : backoff(platform.pollMs, failures + 1)));
}

function card(platform: Platform, feed: Feed, item: MediaItem) {
  const result = embed(truncate(item.title, 256), `${safeText(feed.name, 100)} ${item.kind === 'live' ? 'is live on' : 'posted a new video on'} ${platform.label}.`).setURL(item.url);
  if (!Number.isNaN(item.publishedAt)) result.setTimestamp(item.publishedAt);
  return item.image ? result.setImage(item.image) : result;
}

async function deliver(app: App, platform: Platform, accountId: string, items: readonly MediaItem[]): Promise<void> {
  const feeds = app.db.prepare('SELECT * FROM utility_feeds WHERE platform = ? AND account_id = ?').all(platform.id, accountId) as Feed[];
  for (const feed of feeds) {
    const channelId = feed.channel_id ?? app.settings.get(feed.guild_id, mediaSettings).channel;
    const place = channelId ? locate(app, feed.guild_id, channelId) : undefined;
    if (place?.state !== 'ok' || cannotPost(place.channel)) continue;
    for (const item of items) {
      try { await place.channel.send({ content: item.url, embeds: [card(platform, feed, item)], allowedMentions: NO_PINGS }); } catch (err) { app.log.warn({ err, feed: feed.id }, 'media notification failed'); }
    }
  }
}

export const POLL_EVERY_MS = 2 * 60_000;
const TARGET_MS = 10 * 60_000;
/** Enough per run to see every account about every ten minutes, within what the platform allows. */
export const batchSize = (platform: Pick<Platform, 'batch' | 'maxBatch'>, accounts: number): number =>
  Math.min(platform.maxBatch ?? platform.batch, Math.max(platform.batch, Math.ceil(accounts * POLL_EVERY_MS / TARGET_MS)));

interface Due { account_id: string; primed: number; failures: number }
export async function pollPlatform(app: App, platform: Platform, now = Date.now()): Promise<void> {
  if (platform.unavailable(app.env)) return;
  const { n } = app.db.prepare('SELECT COUNT(DISTINCT account_id) AS n FROM utility_feeds WHERE platform = ?').get(platform.id) as { n: number };
  const due = app.db.prepare(`SELECT f.account_id, coalesce(s.primed, 0) AS primed, coalesce(s.failures, 0) AS failures
    FROM (SELECT DISTINCT platform, account_id FROM utility_feeds WHERE platform = ?) f LEFT JOIN utility_feed_state s ON s.platform = f.platform AND s.account_id = f.account_id
    WHERE coalesce(s.next_check, 0) <= ? ORDER BY coalesce(s.next_check, 0) LIMIT ?`).all(platform.id, now, batchSize(platform, n)) as Due[];
  if (!due.length) return;
  let results: Map<string, MediaItem[] | Error>;
  try { results = await platform.latest(app.env, due.map((d) => d.account_id)); } catch (err) {
    app.log.warn({ err, platform: platform.id }, 'media check failed');
    results = new Map();
  }
  for (const { account_id, primed, failures } of due) {
    const items = results.get(account_id);
    const ok = Array.isArray(items);
    const fresh = ok ? takeNew(app, platform.id, account_id, items, !!primed, now) : [];
    saveState(app, platform, account_id, ok, failures, now);
    if (fresh.length) await deliver(app, platform, account_id, fresh);
  }
}

export async function pollAll(app: App, platforms: readonly Platform[], now = Date.now()): Promise<void> {
  for (const platform of platforms) await pollPlatform(app, platform, now);
  app.db.prepare('DELETE FROM utility_feed_state WHERE NOT EXISTS (SELECT 1 FROM utility_feeds f WHERE f.platform = utility_feed_state.platform AND f.account_id = utility_feed_state.account_id)').run();
  app.db.prepare('DELETE FROM utility_feed_seen WHERE seen_at < ? OR NOT EXISTS (SELECT 1 FROM utility_feeds f WHERE f.platform = utility_feed_seen.platform AND f.account_id = utility_feed_seen.account_id)').run(now - 90 * DAY);
}

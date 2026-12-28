import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import { safeText, truncate } from '../../../core/text.js';
import type { CommandDef, IntervalDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { mediaSettings } from '../settings.js';
import { assertCanPost, POST_CHANNELS } from '../shared.js';
import { TIKTOK_NOTE, twitch, youtube, type Account, type Platform } from './platforms.js';
import { POLL_EVERY_MS, pollAll, saveState, takeNew, type Feed } from './poller.js';

export const MAX_FEEDS = 25;
export const MAX_FEEDS_PER_USER = 25;
const PLATFORMS: readonly Platform[] = [youtube(), twitch()];

export function pickPlatform(app: App, id: string, platforms = PLATFORMS): Platform {
  if (id === 'tiktok') throw new UserError(TIKTOK_NOTE);
  const platform = platforms.find((p) => p.id === id);
  if (!platform) throw new UserError('Pick YouTube or Twitch.');
  const reason = platform.unavailable(app.env);
  if (reason) throw new UserError(reason);
  return platform;
}

function assertRoom(app: App, guildId: string): void {
  const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM utility_feeds WHERE guild_id = ?').get(guildId) as { n: number };
  if (n >= MAX_FEEDS) throw new UserError(`This server already follows ${MAX_FEEDS} creators.`);
}

/** Every different account costs requests, whichever server it is for. */
function assertUserRoom(app: App, userId: string, platform: Platform['id'], accountId: string): void {
  const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM (SELECT DISTINCT platform, account_id FROM utility_feeds WHERE created_by = ? AND NOT (platform = ? AND account_id = ?))').get(userId, platform, accountId) as { n: number };
  if (n >= MAX_FEEDS_PER_USER) throw new UserError(`You already follow ${MAX_FEEDS_PER_USER} different creators across servers. Remove one first.`);
}

/** Looks at the creator once before saving, so nothing that already exists is ever announced. */
export async function addFeed(app: App, platform: Platform, input: { guildId: string; creator: string; channelId: string | null; userId: string }, now = Date.now()): Promise<Account> {
  assertRoom(app, input.guildId);
  let account: Account;
  try {
    account = await platform.resolve(app.env, input.creator);
    assertUserRoom(app, input.userId, platform.id, account.accountId);
    const primed = app.db.prepare('SELECT 1 FROM utility_feed_state WHERE platform = ? AND account_id = ? AND primed = 1').get(platform.id, account.accountId);
    if (!primed) {
      const items = (await platform.latest(app.env, [account.accountId])).get(account.accountId);
      if (!Array.isArray(items)) throw items ?? new Error('No answer');
      takeNew(app, platform.id, account.accountId, items, false, now);
      saveState(app, platform, account.accountId, true, 0, now);
    }
  } catch (err) {
    if (err instanceof UserError) throw err;
    app.log.warn({ err, platform: platform.id }, 'could not look up a creator');
    throw new UserError(`${platform.label} did not answer. Try again in a few minutes.`);
  }
  app.db.transaction(() => {
    assertRoom(app, input.guildId);
    assertUserRoom(app, input.userId, platform.id, account.accountId);
    const added = app.db.prepare('INSERT OR IGNORE INTO utility_feeds (guild_id, platform, account_id, name, channel_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.guildId, platform.id, account.accountId, account.name, input.channelId, input.userId, now).changes;
    if (!added) throw new UserError(`${safeText(account.name, 100)} is already followed here.`);
  })();
  return account;
}

const feedsOf = (app: App, guildId: string): Feed[] => app.db.prepare('SELECT * FROM utility_feeds WHERE guild_id = ? ORDER BY platform, name').all(guildId) as Feed[];
const channelOption = (required: boolean): OptionDef => ({ name: 'channel', description: required ? 'Where to post' : 'Only for this creator (default: the notification channel)', type: 'channel', required, channelTypes: POST_CHANNELS });

/** By number, by name, or as in v2 by platform and name: `remove youtube MrBeast`. */
export function matchFeeds<T extends Pick<Feed, 'id' | 'name' | 'platform'>>(feeds: readonly T[], input: string): T[] {
  const text = input.replace(/^#/, '').trim().toLowerCase();
  const exact = feeds.filter((f) => String(f.id) === text || f.name.toLowerCase() === text);
  return exact.length ? exact : feeds.filter((f) => `${f.platform} ${f.name}`.toLowerCase() === text.replace(/\s+/, ' '));
}

export const mediaCommand: CommandDef = {
  name: 'medianotifi', description: 'Posts when a creator uploads a video or goes live', category: 'utility', aliases: ['medianotif', 'medianoti', 'mn'], userPermissions: ['ManageGuild'], defaultSubcommand: 'list',
  subcommands: [
    {
      name: 'setchannel', description: 'Sets where notifications are posted', aliases: ['channel'], options: [channelOption(true)],
      execute: (ctx, args) => {
        const channel = assertCanPost(args.channelReq('channel'), ctx.member);
        ctx.app.settings.update(ctx.guild.id, mediaSettings, { channel: channel.id }, ctx.user.id);
        return ctx.success(`Media notifications go to ${channel}.`);
      },
    },
    {
      name: 'add', description: 'Follows a creator', cooldown: 10, defer: true,
      options: [
        { name: 'platform', description: 'Where they post', type: 'string', required: true, choices: [{ name: 'YouTube', value: 'youtube' }, { name: 'Twitch', value: 'twitch' }, { name: 'TikTok', value: 'tiktok' }] },
        channelOption(false),
        { name: 'creator', description: 'Link, @handle, name or channel ID', type: 'string', required: true, maxLength: 200 },
      ],
      execute: async (ctx, args) => {
        const platform = pickPlatform(ctx.app, args.strReq('platform'));
        const target = args.channel('channel');
        const own = target ? assertCanPost(target, ctx.member).id : null;
        const channelId = own ?? ctx.app.settings.get(ctx.guild.id, mediaSettings).channel;
        if (!channelId) throw new UserError('Set a channel first with `/medianotifi setchannel`.');
        const { name } = await addFeed(ctx.app, platform, { guildId: ctx.guild.id, creator: args.strReq('creator'), channelId: own, userId: ctx.user.id });
        return ctx.success(`Following **${safeText(name, 100)}** on ${platform.label}. New posts go to <#${channelId}>.`);
      },
    },
    {
      name: 'remove', description: 'Stops following a creator', aliases: ['delete'],
      options: [{
        name: 'id', description: 'Number or name shown in the list', type: 'string', required: true, maxLength: 100,
        autocomplete: (app, guildId, typed) => feedsOf(app, guildId).filter((f) => f.name.toLowerCase().includes(typed.toLowerCase())).map((f) => ({ name: `${f.name} (${f.platform})`, value: String(f.id) })),
      }],
      execute: (ctx, args) => {
        const matches = matchFeeds(feedsOf(ctx.app, ctx.guild.id), args.strReq('id'));
        if (matches.length !== 1) throw new UserError(matches.length ? 'Two creators have that name. Use the number from `/medianotifi list`.' : 'I don\'t follow that creator here. See `/medianotifi list`.');
        ctx.app.db.prepare('DELETE FROM utility_feeds WHERE id = ? AND guild_id = ?').run(matches[0]!.id, ctx.guild.id);
        return ctx.success(`Stopped following **${safeText(matches[0]!.name, 100)}**.`);
      },
    },
    {
      name: 'list', description: 'Shows the creators this server follows',
      execute: (ctx) => {
        const { channel } = ctx.app.settings.get(ctx.guild.id, mediaSettings);
        const failing = ctx.app.db.prepare('SELECT 1 FROM utility_feed_state WHERE platform = ? AND account_id = ? AND failures >= 3');
        const lines = feedsOf(ctx.app, ctx.guild.id).map((f) => {
          const platform = PLATFORMS.find((p) => p.id === f.platform);
          const problem = platform?.unavailable(ctx.app.env) ? ' (platform not set up)' : failing.get(f.platform, f.account_id) ? ' (not answering, still trying)' : '';
          return `**#${f.id}** ${platform?.label ?? f.platform}: ${safeText(f.name, 60)}${f.channel_id ? ` in <#${f.channel_id}>` : ''}${problem}`;
        });
        return ctx.reply(embed('Media notifications', truncate(`Channel: ${channel ? `<#${channel}>` : 'not set'}\n\n${lines.join('\n') || 'No creators yet. Add one with `/medianotifi add`.'}`, 4096)));
      },
    },
  ],
};

export const mediaInterval: IntervalDef = { name: 'media', everyMs: POLL_EVERY_MS, run: (app) => pollAll(app, PLATFORMS) };

import { DiscordAPIError, PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';
import type { App } from '../core/app.js';
import { RateLimiter } from '../core/rateLimiter.js';
import { TtlMap } from '../core/ttlMap.js';
import { botOffline, discordUnavailable, guildNotFound, HttpError } from './errors.js';

const UNKNOWN_MEMBER = 10007, UNKNOWN_USER = 10013;
const CACHE_MS = 30_000;

export interface Granted { guild: Guild; member: GuildMember; isOwner: boolean }

/** Decides from the bot's own view of the server; the OAuth guild list is never proof of access. */
export class GuildAccess {
  private readonly members: TtlMap<string, { member: GuildMember | null }>;
  /** Each lookup costs one Discord request, so one user cannot spend the bot's allowance. */
  private readonly lookups: RateLimiter;
  constructor(private readonly app: App, now: () => number) {
    this.members = new TtlMap(CACHE_MS, 10_000, now);
    this.lookups = new RateLimiter(30, 60_000, now);
  }

  /**
   * Throws the same 404 for unknown and forbidden servers. `fresh` (used for writes) asks Discord
   * again instead of accepting an answer that is up to 30 s old; a cached "no" is still honoured
   * so that denied requests cannot be used to flood Discord.
   */
  async require(userId: string, guildId: string, fresh = false): Promise<Granted> {
    // While disconnected, the cached servers and roles may be missing or out of date.
    if (!this.app.client.isReady()) throw botOffline();
    const guild = /^\d{17,20}$/.test(guildId) ? this.app.client.guilds.cache.get(guildId) : undefined;
    if (!guild) throw guildNotFound();
    if (!guild.available) throw discordUnavailable();
    const member = await this.member(guild, userId, fresh);
    if (!member || !canManage(guild, member)) throw guildNotFound();
    return { guild, member, isOwner: guild.ownerId === userId };
  }

  private async member(guild: Guild, userId: string, fresh: boolean): Promise<GuildMember | null> {
    const key = `${guild.id}:${userId}`;
    const hit = this.members.get(key);
    if (hit && (!fresh || !hit.member)) return hit.member;
    const wait = this.lookups.take(userId);
    if (wait) throw new HttpError(429, 'Too many requests. Slow down.', Math.ceil(wait / 1000));
    const member = await this.fetch(guild, userId);
    this.members.set(key, { member });
    return member;
  }

  private async fetch(guild: Guild, userId: string): Promise<GuildMember | null> {
    try {
      return await guild.members.fetch({ user: userId, force: true });
    } catch (err) {
      if (err instanceof DiscordAPIError && (err.code === UNKNOWN_MEMBER || err.code === UNKNOWN_USER)) return null;
      this.app.log.warn({ err, guild: guild.id }, 'could not verify dashboard member');
      throw discordUnavailable();
    }
  }
}

/** Permissions are computed from the live role cache, so a role edit counts immediately. */
function canManage(guild: Guild, member: GuildMember): boolean {
  if (guild.ownerId === member.id || member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  // Discord suspends Manage Server while a member is timed out.
  return member.permissions.has(PermissionFlagsBits.ManageGuild) && !member.isCommunicationDisabled();
}

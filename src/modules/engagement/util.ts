import { DiscordAPIError, type Guild, type GuildBasedChannel, type GuildMember, type GuildTextBasedChannel, type PermissionResolvable, type Role } from 'discord.js';
import type { App } from '../../core/app.js';
import type { Ctx } from '../../core/context.js';
import { coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import { assertCanPost } from '../../core/posting.js';
import { isPrivilegedRole, permissionNames } from '../../core/permissions.js';
import { TtlMap } from '../../core/ttlMap.js';

export const MODULE_ID = 'engagement';

/** Intervals and jobs run for every guild, so they check the module switch themselves. */
export function moduleOn(app: App, guildId: string): boolean {
  return !app.settings.get(guildId, coreSettings).disabledModules.includes(MODULE_ID);
}

/** One state object per App, so that two Apps (tests) never share timers or locks. */
export function perApp<T extends object>(make: (app: App) => T): (app: App) => T {
  const items = new WeakMap<App, T>();
  return (app) => {
    const existing = items.get(app);
    if (existing) return existing;
    const created = make(app);
    items.set(app, created);
    return created;
  };
}

/** A 4xx from Discord (deleted channel, missing permission, unknown member) will fail again; anything else may be an outage. */
export function isPermanent(err: unknown): boolean {
  return err instanceof DiscordAPIError && err.status >= 400 && err.status < 500 && err.status !== 429;
}

/** The member, or undefined when they are not in the server. Throws on an outage, so nobody is treated as gone by mistake. */
export async function findMember(guild: Guild, userId: string): Promise<GuildMember | undefined> {
  try { return await guild.members.fetch(userId); } catch (err) {
    if (isPermanent(err)) return undefined;
    throw err;
  }
}

export function textChannel(guild: Guild, channelId: string | null): GuildTextBasedChannel | undefined {
  const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
  return channel?.isTextBased() ? channel : undefined;
}

/** Throws a UserError naming what I am missing in the channel. */
export function assertBotCan(channel: GuildBasedChannel, permissions: readonly PermissionResolvable[]): void {
  const me = channel.guild.members.me;
  if (!me) throw new UserError('I am still starting up. Try again in a moment.');
  const missing = channel.permissionsFor(me)?.missing([...permissions]) ?? [...permissions];
  if (missing.length) throw new UserError(`I need ${permissionNames(missing as PermissionResolvable)} in <#${channel.id}>.`);
}

export const POST_PERMISSIONS = ['ViewChannel', 'SendMessages', 'EmbedLinks'] as const;

/** A text channel both the bot and the person asking may post in. */
export function postableChannel(ctx: Ctx, channel: GuildBasedChannel): GuildTextBasedChannel {
  return assertCanPost(channel, ctx.member);
}

/** Whether a stored role may still be handed out automatically. */
export function isGrantable(role: Role | undefined): role is Role {
  return !!role && role.editable && !role.managed && role.id !== role.guild.id && !isPrivilegedRole(role);
}

/** Delays work by key and merges repeats, e.g. "refresh this message" after a burst of clicks. */
export class Debouncer {
  private readonly timers = new TtlMap<string, NodeJS.Timeout>(60_000, 10_000);
  private readonly live = new Set<NodeJS.Timeout>();
  constructor(private readonly app: App, private readonly delayMs: number) {}

  run(key: string, work: () => Promise<unknown>): void {
    if (this.timers.has(key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.live.delete(timer);
      this.app.safely(`engagement:${key}`, work);
    }, this.delayMs);
    timer.unref();
    this.live.add(timer);
    this.timers.set(key, timer);
  }
  clear(): void {
    this.live.forEach((timer) => clearTimeout(timer));
    this.live.clear();
    this.timers.clear();
  }
}

/**
 * Runs work for one key at a time. Calls that arrive while it runs are merged into a single re-run,
 * so a burst of reactions costs two passes and can never create two posts.
 * The map only holds keys whose work is running, so it cannot grow without bound.
 */
export class SerialRunner {
  private readonly running = new Map<string, { again: boolean; done: Promise<void> }>();

  run(key: string, work: () => Promise<void>): Promise<void> {
    const current = this.running.get(key);
    if (current) { current.again = true; return current.done; }
    const state = { again: false, done: Promise.resolve() };
    this.running.set(key, state);
    state.done = (async () => {
      try {
        do { state.again = false; await work(); } while (state.again);
      } finally { this.running.delete(key); }
    })();
    return state.done;
  }
  /** Resolves once nothing is running for the key. */
  async idle(key: string): Promise<void> { await this.running.get(key)?.done.catch(() => undefined); }
  get size(): number { return this.running.size; }
}

/** Finds the numeric id in "12", "#12", a message link or a bare message id. */
export function parseReference(text: string): { id: number } | { messageId: string } | null {
  const last = text.trim().split('/').pop() ?? '';
  if (/^\d{17,20}$/.test(last)) return { messageId: last };
  const short = /^#?(\d{1,10})$/.exec(text.trim());
  return short ? { id: Number(short[1]) } : null;
}

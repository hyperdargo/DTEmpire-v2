import type { EmbedBuilder } from 'discord.js';
import type { App } from '../../core/app.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import type { NewCase } from '../../core/services.js';
import { TtlMap } from '../../core/ttlMap.js';

/** Lets a limited number of log posts through and counts the rest. */
export class LogThrottle {
  private readonly limiter: RateLimiter;
  private readonly hidden = new TtlMap<string, number>(3_600_000, 10_000);
  constructor(limit: number, windowMs: number, now: () => number = Date.now) { this.limiter = new RateLimiter(limit, windowMs, now); }

  /** Null when this event must stay quiet, otherwise how many were hidden since the last post. */
  take(key: string): number | null {
    const hidden = this.hidden.get(key) ?? 0;
    if (this.limiter.take(key)) { this.hidden.set(key, hidden + 1); return null; }
    this.hidden.delete(key);
    return hidden;
  }
}

export async function postLog(app: App, guildId: string, embed: EmbedBuilder, hidden = 0): Promise<void> {
  if (hidden > 0) embed.setFooter({ text: `${hidden} similar events were not posted` });
  try { await app.services.tryGet('logs')?.send(guildId, 'protection', embed.setTimestamp()); } catch (err) { app.log.warn({ err, guild: guildId }, 'protection log failed'); }
}

/** A failure to record must not stop the protection itself. */
export async function recordCase(app: App, input: NewCase): Promise<void> {
  try { await app.services.tryGet('cases')?.create(input); } catch (err) { app.log.warn({ err, guild: input.guildId }, 'could not record case'); }
}

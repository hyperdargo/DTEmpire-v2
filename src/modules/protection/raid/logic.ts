import type { Db } from '../../../core/db.js';
import { TtlMap } from '../../../core/ttlMap.js';

const HOUR = 3_600_000;
const KEEP = 200;

/** Recent joins per server. */
export class JoinTracker {
  private readonly recent = new TtlMap<string, { userId: string; at: number }[]>(300_000, 10_000);
  /** Records the join and returns everyone who joined inside the window. */
  add(guildId: string, userId: string, windowMs: number, now: number): string[] {
    const list = [...(this.recent.get(guildId) ?? []).filter((j) => now - j.at < windowMs && j.userId !== userId), { userId, at: now }].slice(-KEEP);
    this.recent.set(guildId, list);
    return list.map((j) => j.userId);
  }
}

export function isTooYoung(createdAt: number, minHours: number, now: number): boolean {
  return minHours > 0 && now - createdAt < minHours * HOUR;
}

export interface Raid { guild_id: string; reason: string; manual: number; started_at: number; ends_at: number; joins: number; acted: number; failed: number }

export function activeRaid(db: Db, guildId: string, now: number): Raid | undefined {
  return db.prepare('SELECT * FROM protection_raids WHERE guild_id = ? AND ends_at > ?').get(guildId, now) as Raid | undefined;
}

/** True only for the caller that switched raid mode on. */
export function startRaid(db: Db, raid: { guildId: string; reason: string; manual: boolean; now: number; endsAt: number }): boolean {
  return db.prepare(`INSERT INTO protection_raids (guild_id, reason, manual, started_at, ends_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (guild_id) DO UPDATE SET reason = excluded.reason, manual = excluded.manual, started_at = excluded.started_at, ends_at = excluded.ends_at, joins = 0, acted = 0, failed = 0
    WHERE protection_raids.ends_at <= excluded.started_at`).run(raid.guildId, raid.reason, raid.manual ? 1 : 0, raid.now, raid.endsAt).changes > 0;
}

export function extendRaid(db: Db, guildId: string, endsAt: number): boolean {
  return db.prepare('UPDATE protection_raids SET ends_at = ? WHERE guild_id = ? AND ends_at < ?').run(endsAt, guildId, endsAt - 30_000).changes > 0;
}

export function countRaid(db: Db, guildId: string, add: { joins?: number; acted?: number; failed?: number }): void {
  db.prepare('UPDATE protection_raids SET joins = joins + ?, acted = acted + ?, failed = failed + ? WHERE guild_id = ?').run(add.joins ?? 0, add.acted ?? 0, add.failed ?? 0, guildId);
}

/** Removes and returns the raid, once. Without `force` only when its time is up. */
export function finishRaid(db: Db, guildId: string, now: number, force = false): Raid | undefined {
  return db.prepare('DELETE FROM protection_raids WHERE guild_id = ? AND (ends_at <= ? OR ?) RETURNING *').get(guildId, now, force ? 1 : 0) as Raid | undefined;
}

import type { Db } from '../../../core/db.js';
import { levelForXp, MAX_XP } from './maths.js';

export interface LevelChange { before: number; after: number; xp: number }
export interface LevelRow { userId: string; xp: number; messages: number; voiceMinutes: number }
export interface Reward { level: number; roleId: string }
export interface Multiplier { targetId: string; kind: 'role' | 'channel'; multiplier: number }

interface Gain { amount: number; messages?: number; voiceMinutes?: number; messageAt?: number }

const COLUMNS = 'user_id AS userId, xp, messages, voice_minutes AS voiceMinutes';

export class LevelStore {
  constructor(private readonly db: Db) {}

  get(guildId: string, userId: string): LevelRow {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM engagement_levels WHERE guild_id = ? AND user_id = ?`).get(guildId, userId) as LevelRow | undefined;
    return row ?? { userId, xp: 0, messages: 0, voiceMinutes: 0 };
  }

  /** 1 is the top; null for members without XP. */
  rank(guildId: string, userId: string): number | null {
    const { xp } = this.get(guildId, userId);
    if (xp <= 0) return null;
    return (this.db.prepare('SELECT COUNT(*) AS n FROM engagement_levels WHERE guild_id = ? AND xp > ?').get(guildId, xp) as { n: number }).n + 1;
  }

  top(guildId: string, limit: number): LevelRow[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM engagement_levels WHERE guild_id = ? AND xp > 0 ORDER BY xp DESC, user_id LIMIT ?`).all(guildId, limit) as LevelRow[];
  }

  add(guildId: string, userId: string, gain: Gain): LevelChange {
    if (!Number.isSafeInteger(gain.amount) || gain.amount < 0) throw new RangeError('XP must be a whole number of at least 0');
    return this.db.transaction(() => {
      const { xp: old } = this.get(guildId, userId);
      const xp = Math.max(old, Math.min(MAX_XP, old + gain.amount));
      this.db.prepare(`INSERT INTO engagement_levels (guild_id, user_id, xp, messages, voice_minutes, last_message_at) VALUES (@guildId, @userId, @xp, @messages, @voice, @at)
        ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = @xp, messages = messages + @messages, voice_minutes = voice_minutes + @voice, last_message_at = MAX(last_message_at, @at)`)
        .run({ guildId, userId, xp, messages: gain.messages ?? 0, voice: gain.voiceMinutes ?? 0, at: gain.messageAt ?? 0 });
      return { before: levelForXp(old), after: levelForXp(xp), xp };
    })();
  }

  /** Adds message XP unless the member's last counted message is too recent. The cooldown survives restarts. */
  addMessage(guildId: string, userId: string, amount: number, cooldownMs: number, now: number): LevelChange | null {
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT last_message_at AS at FROM engagement_levels WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as { at: number } | undefined;
      if (row && now - row.at < cooldownMs) return null;
      return this.add(guildId, userId, { amount, messages: 1, messageAt: now });
    })();
  }

  set(guildId: string, userId: string, xp: number): void {
    this.db.prepare('INSERT INTO engagement_levels (guild_id, user_id, xp) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp').run(guildId, userId, xp);
  }
  reset(guildId: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM engagement_levels WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0;
  }
  resetAll(guildId: string): number { return this.db.prepare('DELETE FROM engagement_levels WHERE guild_id = ?').run(guildId).changes; }

  rewards(guildId: string): Reward[] {
    return this.db.prepare('SELECT level, role_id AS roleId FROM engagement_level_rewards WHERE guild_id = ? ORDER BY level, role_id').all(guildId) as Reward[];
  }
  setReward(guildId: string, level: number, roleId: string): void {
    this.db.prepare('INSERT INTO engagement_level_rewards (guild_id, level, role_id) VALUES (?, ?, ?) ON CONFLICT (guild_id, role_id) DO UPDATE SET level = excluded.level').run(guildId, level, roleId);
  }
  removeReward(guildId: string, roleId: string): boolean {
    return this.db.prepare('DELETE FROM engagement_level_rewards WHERE guild_id = ? AND role_id = ?').run(guildId, roleId).changes > 0;
  }

  multipliers(guildId: string): Multiplier[] {
    return this.db.prepare('SELECT target_id AS targetId, kind, multiplier FROM engagement_multipliers WHERE guild_id = ? ORDER BY multiplier DESC, target_id').all(guildId) as Multiplier[];
  }
  setMultiplier(guildId: string, targetId: string, kind: Multiplier['kind'], multiplier: number): void {
    this.db.prepare('INSERT INTO engagement_multipliers (guild_id, target_id, kind, multiplier) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, target_id) DO UPDATE SET multiplier = excluded.multiplier').run(guildId, targetId, kind, multiplier);
  }
  removeMultiplier(guildId: string, targetId: string): boolean {
    return this.db.prepare('DELETE FROM engagement_multipliers WHERE guild_id = ? AND target_id = ?').run(guildId, targetId).changes > 0;
  }
}

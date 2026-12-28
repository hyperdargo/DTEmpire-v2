import { randomInt } from 'node:crypto';
import type { Db } from '../../../core/db.js';

/** No 0/O, 1/I/L: they look alike in the image. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
export const LOCK_MS = 10 * 60_000;

export const newCode = (): string => Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

interface Row { code: string; attempts: number; started_at: number; expires_at: number; locked_until: number }
interface Who { guildId: string; userId: string }

const read = (db: Db, { guildId, userId }: Who) => db.prepare('SELECT * FROM protection_challenges WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as Row | undefined;

/** Creates or replaces the code. Wrong answers carry over, so asking for a new image does not reset them. */
export function issueChallenge(db: Db, who: Who, expiryMs: number, now: number): { code: string } | { lockedUntil: number } {
  return db.transaction(() => {
    const old = read(db, who);
    if (old && old.locked_until > now) return { lockedUntil: old.locked_until };
    const carry = old && !old.locked_until && now - old.started_at < LOCK_MS;
    const code = newCode();
    db.prepare(`INSERT INTO protection_challenges (guild_id, user_id, code, attempts, started_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (guild_id, user_id) DO UPDATE SET code = excluded.code, attempts = excluded.attempts, started_at = excluded.started_at, expires_at = excluded.expires_at, locked_until = 0`)
      .run(who.guildId, who.userId, code, carry ? old.attempts : 0, carry ? old.started_at : now, now + expiryMs);
    return { code };
  })();
}

export type AnswerResult = { result: 'correct' | 'missing' | 'expired' } | { result: 'locked'; until: number } | { result: 'wrong'; left: number };

/** Checks one answer. A code works once; too many wrong answers lock the member out for a while. */
export function answerChallenge(db: Db, who: Who, answer: string, maxAttempts: number, now: number): AnswerResult {
  return db.transaction((): AnswerResult => {
    const row = read(db, who);
    if (!row) return { result: 'missing' };
    if (row.locked_until > now) return { result: 'locked', until: row.locked_until };
    if (row.locked_until || row.expires_at <= now) return { result: 'expired' };
    if (answer.replace(/\s+/g, '').toUpperCase() === row.code) {
      db.prepare('DELETE FROM protection_challenges WHERE guild_id = ? AND user_id = ?').run(who.guildId, who.userId);
      return { result: 'correct' };
    }
    const attempts = row.attempts + 1;
    const locked = attempts >= maxAttempts;
    db.prepare('UPDATE protection_challenges SET attempts = ?, locked_until = ? WHERE guild_id = ? AND user_id = ?').run(attempts, locked ? now + LOCK_MS : 0, who.guildId, who.userId);
    return locked ? { result: 'locked', until: now + LOCK_MS } : { result: 'wrong', left: maxAttempts - attempts };
  })();
}

export function cleanChallenges(db: Db, now: number): number {
  return db.prepare('DELETE FROM protection_challenges WHERE expires_at <= ? AND locked_until <= ? AND started_at <= ?').run(now, now, now - LOCK_MS).changes;
}

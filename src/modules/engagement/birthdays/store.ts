import type { Db } from '../../../core/db.js';
import type { DayMonth } from './dates.js';

export interface Birthday extends DayMonth { userId: string; year: number | null; showAge: boolean }
type Row = Omit<Birthday, 'showAge'> & { showAge: number };
const COLUMNS = 'user_id AS userId, day, month, year, show_age AS showAge';
const toBirthday = (row: Row): Birthday => ({ ...row, showAge: !!row.showAge });

export class BirthdayStore {
  constructor(private readonly db: Db) {}

  set(guildId: string, b: Birthday, now: number): void {
    this.db.prepare(`INSERT INTO engagement_birthdays (guild_id, user_id, day, month, year, show_age, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (guild_id, user_id) DO UPDATE SET day = excluded.day, month = excluded.month, year = excluded.year, show_age = excluded.show_age, updated_at = excluded.updated_at`)
      .run(guildId, b.userId, b.day, b.month, b.year, Number(b.showAge), now);
  }
  get(guildId: string, userId: string): Birthday | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM engagement_birthdays WHERE guild_id = ? AND user_id = ?`).get(guildId, userId) as Row | undefined;
    return row && toBirthday(row);
  }
  remove(guildId: string, userId: string): boolean { return this.db.prepare('DELETE FROM engagement_birthdays WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0; }
  all(guildId: string): Birthday[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM engagement_birthdays WHERE guild_id = ? ORDER BY month, day, user_id`).all(guildId) as Row[]).map(toBirthday);
  }
  on(guildId: string, days: readonly DayMonth[]): Birthday[] {
    const find = this.db.prepare(`SELECT ${COLUMNS} FROM engagement_birthdays WHERE guild_id = ? AND month = ? AND day = ? ORDER BY user_id`);
    return days.flatMap((d) => (find.all(guildId, d.month, d.day) as Row[]).map(toBirthday));
  }
  guilds(): string[] { return (this.db.prepare('SELECT DISTINCT guild_id FROM engagement_birthdays').all() as { guild_id: string }[]).map((r) => r.guild_id); }

  /** When this person last changed their date. Kept after a removal, or removing would be a way around the limit. */
  changedAt(guildId: string, userId: string): number {
    return (this.db.prepare('SELECT changed_at AS at FROM engagement_birthday_limits WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as { at: number } | undefined)?.at ?? 0;
  }
  markChanged(guildId: string, userId: string, now: number): void {
    this.db.prepare('INSERT INTO engagement_birthday_limits (guild_id, user_id, changed_at) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET changed_at = excluded.changed_at').run(guildId, userId, now);
  }
  celebratedAt(guildId: string, userId: string): number {
    return (this.db.prepare('SELECT celebrated_at AS at FROM engagement_birthday_limits WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as { at: number } | undefined)?.at ?? 0;
  }
  markCelebrated(guildId: string, userId: string, now: number): void {
    this.db.prepare('INSERT INTO engagement_birthday_limits (guild_id, user_id, celebrated_at) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET celebrated_at = excluded.celebrated_at').run(guildId, userId, now);
  }
  /** Lets someone change their date again. The yearly celebration limit stays. */
  resetChanges(guildId: string, userId: string): boolean {
    return this.db.prepare('UPDATE engagement_birthday_limits SET changed_at = 0 WHERE guild_id = ? AND user_id = ? AND changed_at > 0').run(guildId, userId).changes > 0;
  }
  pruneLimits(before: number): void { this.db.prepare('DELETE FROM engagement_birthday_limits WHERE changed_at < ? AND celebrated_at < ?').run(before, before); }

  /** True for exactly one caller per guild and day. A day never repeats, even if the time zone setting moves backwards. */
  claimDay(guildId: string, day: string): boolean {
    return this.db.prepare('INSERT INTO engagement_birthday_days (guild_id, day) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET day = excluded.day WHERE excluded.day > day').run(guildId, day).changes === 1;
  }
  releaseDay(guildId: string, day: string): void { this.db.prepare('DELETE FROM engagement_birthday_days WHERE guild_id = ? AND day = ?').run(guildId, day); }
}

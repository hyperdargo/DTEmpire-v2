import type { Db, Migration } from '../../core/db.js';
import { UserError } from '../../core/errors.js';
import type { Services } from '../../core/services.js';
import { normalizeText } from './automod/normalize.js';
import { isUsableWord, WordMatcher } from './automod/wordMatcher.js';

export const migrations: Migration[] = [{
  id: 'protection-001',
  sql: `
    CREATE TABLE protection_global_words (word TEXT PRIMARY KEY, created_at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE protection_raids (guild_id TEXT PRIMARY KEY, reason TEXT NOT NULL, manual INTEGER NOT NULL, started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
      joins INTEGER NOT NULL DEFAULT 0, acted INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
    CREATE TABLE protection_trusted (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, added_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id)) WITHOUT ROWID;
    CREATE TABLE protection_quarantine (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, roles TEXT NOT NULL, bot_roles TEXT NOT NULL,
      reason TEXT NOT NULL, created_at INTEGER NOT NULL, restored_at INTEGER, restored_by TEXT);
    CREATE UNIQUE INDEX protection_quarantine_active ON protection_quarantine (guild_id, user_id) WHERE restored_at IS NULL;
    CREATE TABLE protection_challenges (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, code TEXT NOT NULL, attempts INTEGER NOT NULL, started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (guild_id, user_id)) WITHOUT ROWID;
  `,
}];

const MAX_GLOBAL_WORDS = 2_000;
export const tidyWord = (word: string): string => normalizeText(word).trim().replace(/\s+/g, ' ');

/** The bot owner's list, used by every server that has the bad word rule on. */
export class GlobalWords {
  private cached: WordMatcher | undefined;
  constructor(private readonly db: Db) {}

  readonly service: Services['globalWords'] = {
    list: () => (this.db.prepare('SELECT word FROM protection_global_words ORDER BY word').all() as { word: string }[]).map((r) => r.word),
    add: (input) => {
      const word = tidyWord(input);
      if (word.length > 60 || !isUsableWord(word)) throw new UserError('That needs at least 2 letters and at most 60 characters. `*` is only allowed at the start or end.');
      const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM protection_global_words').get() as { n: number };
      if (n >= MAX_GLOBAL_WORDS) throw new UserError(`The global list is full (${MAX_GLOBAL_WORDS} words).`);
      this.cached = undefined;
      return this.db.prepare('INSERT OR IGNORE INTO protection_global_words (word, created_at) VALUES (?, ?)').run(word, Date.now()).changes > 0;
    },
    remove: (input) => {
      this.cached = undefined;
      return this.db.prepare('DELETE FROM protection_global_words WHERE word = ?').run(tidyWord(input)).changes > 0;
    },
  };

  matcher(): WordMatcher { return (this.cached ??= new WordMatcher(this.service.list())); }
}

export const trusted = {
  has: (db: Db, guildId: string, userId: string): boolean => db.prepare('SELECT 1 FROM protection_trusted WHERE guild_id = ? AND user_id = ?').get(guildId, userId) !== undefined,
  list: (db: Db, guildId: string): string[] => (db.prepare('SELECT user_id FROM protection_trusted WHERE guild_id = ? ORDER BY created_at').all(guildId) as { user_id: string }[]).map((r) => r.user_id),
  add: (db: Db, guildId: string, userId: string, addedBy: string): boolean => db.prepare('INSERT OR IGNORE INTO protection_trusted (guild_id, user_id, added_by, created_at) VALUES (?, ?, ?, ?)').run(guildId, userId, addedBy, Date.now()).changes > 0,
  remove: (db: Db, guildId: string, userId: string): boolean => db.prepare('DELETE FROM protection_trusted WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0,
};

/** Same audit table the settings store writes to, for changes that live outside settings. */
export function audit(db: Db, guildId: string, userId: string, action: string, detail: string): void {
  db.prepare('INSERT INTO audit (guild_id, user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(guildId, userId, `protection.${action}`, detail, Date.now());
}

import { z } from 'zod';
import type { Db, Migration } from '../core/db.js';
import { open, randomToken, seal, sha256 } from './crypto.js';
import type { DiscordUser, TokenSet } from './discordApi.js';

export const SESSION_MS = 7 * 86_400_000;
const MAX_PER_USER = 10;

export const webMigrations: readonly Migration[] = [{
  id: 'web-001',
  sql: `
    CREATE TABLE web_sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, avatar TEXT, tokens TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX web_sessions_user ON web_sessions (user_id, created_at);
    CREATE INDEX web_sessions_expiry ON web_sessions (expires_at);
  `,
}];

const tokensSchema = z.object({ access: z.string(), refresh: z.string(), expiresAt: z.number() });
export type StoredTokens = z.infer<typeof tokensSchema>;
export interface Session { id: string; hash: string; userId: string; userName: string; avatar: string | null }
interface Row { id_hash: string; user_id: string; user_name: string; avatar: string | null }

/**
 * Server-side sessions. The database holds only a hash of the 256-bit id and encrypted Discord
 * tokens, so a stolen copy of the file lets nobody sign in or call Discord.
 */
export class SessionStore {
  constructor(private readonly db: Db, private readonly key: Buffer, private readonly now: () => number) {}

  /** Always a new id: one planted in the browser before login is never adopted. */
  create(user: DiscordUser, tokens: TokenSet): string {
    const id = randomToken();
    const hash = sha256(id);
    const now = this.now();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO web_sessions (id_hash, user_id, user_name, avatar, tokens, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(hash, user.id, user.global_name || user.username, user.avatar ?? null, this.sealTokens(hash, tokens), now, now + SESSION_MS);
      this.db.prepare('DELETE FROM web_sessions WHERE user_id = ? AND id_hash NOT IN (SELECT id_hash FROM web_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)')
        .run(user.id, user.id, MAX_PER_USER);
    })();
    return id;
  }

  find(id: string | undefined): Session | undefined {
    if (!id || !/^[\w-]{43}$/.test(id)) return undefined;
    const row = this.db.prepare('SELECT id_hash, user_id, user_name, avatar FROM web_sessions WHERE id_hash = ? AND expires_at > ?').get(sha256(id), this.now()) as Row | undefined;
    return row && { id, hash: row.id_hash, userId: row.user_id, userName: row.user_name, avatar: row.avatar };
  }

  tokens(hash: string): StoredTokens | undefined {
    const row = this.db.prepare('SELECT tokens FROM web_sessions WHERE id_hash = ? AND expires_at > ?').get(hash, this.now()) as { tokens: string } | undefined;
    return row && tokensSchema.safeParse(open(this.key, row.tokens, hash)).data;
  }

  /** False when the session ended meanwhile, e.g. a logout during a token refresh. */
  saveTokens(hash: string, tokens: TokenSet): boolean {
    return this.db.prepare('UPDATE web_sessions SET tokens = ? WHERE id_hash = ?').run(this.sealTokens(hash, tokens), hash).changes > 0;
  }

  delete(hash: string): void { this.db.prepare('DELETE FROM web_sessions WHERE id_hash = ?').run(hash); }
  hasAny(userId: string): boolean { return !!this.db.prepare('SELECT 1 FROM web_sessions WHERE user_id = ? AND expires_at > ?').get(userId, this.now()); }

  private sealTokens(hash: string, tokens: TokenSet): string {
    const value: StoredTokens = { access: tokens.accessToken, refresh: tokens.refreshToken, expiresAt: this.now() + tokens.expiresInSec * 1000 };
    return seal(this.key, value, hash);
  }
}

export function deleteExpiredSessions(db: Db, now = Date.now()): number {
  return db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?').run(now).changes;
}

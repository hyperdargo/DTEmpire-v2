import type { Migration } from '../../core/db.js';

export const migrations: Migration[] = [{
  id: 'moderation-001',
  sql: `
    CREATE TABLE moderation_counters (guild_id TEXT PRIMARY KEY, last_number INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE moderation_cases (
      guild_id TEXT NOT NULL, number INTEGER NOT NULL, type TEXT NOT NULL, user_id TEXT NOT NULL, moderator_id TEXT NOT NULL,
      reason TEXT NOT NULL, duration_ms INTEGER, expires_at INTEGER, active INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, number)
    ) WITHOUT ROWID;
    CREATE INDEX moderation_cases_user ON moderation_cases (guild_id, user_id, type, active);
    CREATE INDEX moderation_cases_expiry ON moderation_cases (expires_at) WHERE active = 1 AND type = 'timeout';
    CREATE TABLE moderation_locks (
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, existed INTEGER NOT NULL, allow_bits TEXT NOT NULL, deny_bits TEXT NOT NULL,
      locked_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (guild_id, channel_id)
    ) WITHOUT ROWID;
    CREATE TABLE moderation_appeals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, case_number INTEGER NOT NULL, user_id TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', channel_id TEXT, message_id TEXT, reviewer_id TEXT, created_at INTEGER NOT NULL, decided_at INTEGER
    );
    CREATE UNIQUE INDEX moderation_appeals_one_open ON moderation_appeals (guild_id, case_number) WHERE status IN ('open', 'processing');
    CREATE INDEX moderation_appeals_user ON moderation_appeals (guild_id, user_id, created_at);
  `,
}];

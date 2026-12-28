import type { Migration } from '../../core/db.js';

export const engagementMigrations: readonly Migration[] = [{
  id: 'engagement-001',
  sql: `
    CREATE TABLE engagement_levels (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
      messages INTEGER NOT NULL DEFAULT 0,
      voice_minutes INTEGER NOT NULL DEFAULT 0,
      last_message_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE INDEX engagement_levels_rank ON engagement_levels (guild_id, xp DESC);
    CREATE TABLE engagement_level_rewards (
      guild_id TEXT NOT NULL, level INTEGER NOT NULL CHECK (level >= 1), role_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, role_id)
    ) WITHOUT ROWID;
    CREATE TABLE engagement_multipliers (
      guild_id TEXT NOT NULL, target_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('role', 'channel')), multiplier REAL NOT NULL CHECK (multiplier > 0),
      PRIMARY KEY (guild_id, target_id)
    ) WITHOUT ROWID;

    CREATE TABLE engagement_giveaways (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT,
      host_id TEXT NOT NULL, prize TEXT NOT NULL,
      winners INTEGER NOT NULL CHECK (winners BETWEEN 1 AND 50),
      required_role_id TEXT, min_level INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'cancelled')),
      announced INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, ended_at INTEGER
    );
    CREATE INDEX engagement_giveaways_guild ON engagement_giveaways (guild_id, status, ends_at);
    CREATE TABLE engagement_giveaway_entries (
      giveaway_id INTEGER NOT NULL REFERENCES engagement_giveaways (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, entered_at INTEGER NOT NULL,
      PRIMARY KEY (giveaway_id, user_id)
    ) WITHOUT ROWID;
    CREATE TABLE engagement_giveaway_winners (
      giveaway_id INTEGER NOT NULL REFERENCES engagement_giveaways (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, drawn_at INTEGER NOT NULL,
      PRIMARY KEY (giveaway_id, user_id)
    ) WITHOUT ROWID;

    CREATE TABLE engagement_polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT, author_id TEXT NOT NULL,
      question TEXT NOT NULL, options TEXT NOT NULL,
      multiple INTEGER NOT NULL DEFAULT 0, anonymous INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
      created_at INTEGER NOT NULL, ends_at INTEGER, closed_at INTEGER
    );
    CREATE INDEX engagement_polls_guild ON engagement_polls (guild_id, status);
    CREATE TABLE engagement_poll_votes (
      poll_id INTEGER NOT NULL REFERENCES engagement_polls (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, option_index INTEGER NOT NULL, voted_at INTEGER NOT NULL,
      PRIMARY KEY (poll_id, user_id, option_index)
    ) WITHOUT ROWID;

    CREATE TABLE engagement_suggestions (
      guild_id TEXT NOT NULL, number INTEGER NOT NULL,
      channel_id TEXT NOT NULL, message_id TEXT, author_id TEXT NOT NULL, content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
      reviewer_id TEXT, reason TEXT, created_at INTEGER NOT NULL, reviewed_at INTEGER,
      PRIMARY KEY (guild_id, number)
    ) WITHOUT ROWID;
    CREATE TABLE engagement_suggestion_votes (
      guild_id TEXT NOT NULL, number INTEGER NOT NULL, user_id TEXT NOT NULL, vote INTEGER NOT NULL CHECK (vote IN (1, -1)),
      PRIMARY KEY (guild_id, number, user_id),
      FOREIGN KEY (guild_id, number) REFERENCES engagement_suggestions (guild_id, number) ON DELETE CASCADE
    ) WITHOUT ROWID;

    CREATE TABLE engagement_birthdays (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31), month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12), year INTEGER,
      show_age INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE INDEX engagement_birthdays_date ON engagement_birthdays (guild_id, month, day);
    CREATE TABLE engagement_birthday_days (guild_id TEXT PRIMARY KEY, day TEXT NOT NULL) WITHOUT ROWID;

    CREATE TABLE engagement_starboard (
      guild_id TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, author_id TEXT NOT NULL,
      post_channel_id TEXT NOT NULL, post_id TEXT NOT NULL, stars INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, message_id)
    ) WITHOUT ROWID;
  `,
}, {
  id: 'engagement-002',
  sql: `
    CREATE TABLE engagement_birthday_limits (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      changed_at INTEGER NOT NULL DEFAULT 0, celebrated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE INDEX engagement_suggestions_author ON engagement_suggestions (guild_id, author_id, status);
  `,
}];

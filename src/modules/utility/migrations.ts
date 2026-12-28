import type { Migration } from '../../core/db.js';

export const migrations: Migration[] = [{
  id: 'utility-001',
  sql: `
    CREATE TABLE utility_reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, text TEXT NOT NULL, run_at INTEGER NOT NULL, repeat_ms INTEGER, deliver TEXT NOT NULL DEFAULT 'dm' CHECK (deliver IN ('dm', 'here')), created_at INTEGER NOT NULL);
    CREATE INDEX utility_reminders_user ON utility_reminders (user_id, run_at);
    CREATE TABLE utility_afk (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, reason TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id)) WITHOUT ROWID;
    CREATE TABLE utility_optouts (user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('snipe', 'dm')), guild_id TEXT NOT NULL DEFAULT '*', PRIMARY KEY (user_id, kind, guild_id)) WITHOUT ROWID;
    CREATE TABLE utility_stickies (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, title TEXT, content TEXT NOT NULL, last_message_id TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX utility_stickies_guild ON utility_stickies (guild_id);
    CREATE TABLE utility_events (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, starts_at INTEGER NOT NULL, host_id TEXT NOT NULL, discord_event_id TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX utility_events_guild ON utility_events (guild_id, starts_at);
    CREATE TABLE utility_event_rsvps (event_id INTEGER NOT NULL REFERENCES utility_events (id) ON DELETE CASCADE, user_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('going', 'maybe', 'no')), PRIMARY KEY (event_id, user_id)) WITHOUT ROWID;
    CREATE TABLE utility_custom_commands (guild_id TEXT NOT NULL, name TEXT NOT NULL, response TEXT NOT NULL, embed INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (guild_id, name)) WITHOUT ROWID;
    CREATE TABLE utility_schedules (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, content TEXT NOT NULL, next_run INTEGER NOT NULL, every_ms INTEGER, failures INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX utility_schedules_guild ON utility_schedules (guild_id, next_run);
    CREATE TABLE utility_backups (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX utility_backups_guild ON utility_backups (guild_id, id);
    CREATE TABLE utility_feeds (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, platform TEXT NOT NULL CHECK (platform IN ('youtube', 'twitch')), account_id TEXT NOT NULL, name TEXT NOT NULL, channel_id TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (guild_id, platform, account_id));
    CREATE INDEX utility_feeds_account ON utility_feeds (platform, account_id);
    CREATE TABLE utility_feed_state (platform TEXT NOT NULL, account_id TEXT NOT NULL, primed INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, next_check INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, account_id)) WITHOUT ROWID;
    CREATE TABLE utility_feed_seen (platform TEXT NOT NULL, account_id TEXT NOT NULL, item_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (platform, account_id, item_id)) WITHOUT ROWID;
    CREATE TABLE utility_errors (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL);
  `,
}, {
  id: 'utility-002',
  sql: `
    ALTER TABLE utility_schedules ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX utility_feeds_creator ON utility_feeds (created_by, platform, account_id);
    CREATE INDEX utility_reminders_channel ON utility_reminders (guild_id) WHERE deliver = 'here';
  `,
}];

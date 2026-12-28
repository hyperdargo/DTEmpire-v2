import type { Migration } from '../../core/db.js';

export const communityMigrations: Migration[] = [{
  id: 'community-001',
  sql: `
    CREATE TABLE community_pending_roles (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id)) WITHOUT ROWID;
    CREATE TABLE community_invite_joins (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, inviter_id TEXT, code TEXT, kind TEXT NOT NULL CHECK (kind IN ('invite', 'vanity', 'unknown')),
      fake INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL, left_at INTEGER, PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE INDEX community_invite_joins_inviter ON community_invite_joins (guild_id, inviter_id);
    CREATE TABLE community_rr_panels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE,
      style TEXT NOT NULL CHECK (style IN ('buttons', 'menu', 'emoji')), mode TEXT NOT NULL CHECK (mode IN ('toggle', 'unique')),
      title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX community_rr_panels_guild ON community_rr_panels (guild_id);
    CREATE TABLE community_rr_roles (
      panel_id INTEGER NOT NULL REFERENCES community_rr_panels (id) ON DELETE CASCADE, role_id TEXT NOT NULL, emoji TEXT, label TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL,
      PRIMARY KEY (panel_id, role_id)
    ) WITHOUT ROWID;
    CREATE TABLE community_autorooms (
      channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, owner_id TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX community_autorooms_owner ON community_autorooms (guild_id, owner_id);
  `,
}];

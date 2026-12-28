import type { Migration } from '../../core/db.js';

const money = (name: string, fallback = 0) => `${name} INTEGER NOT NULL DEFAULT ${fallback} CHECK (${name} >= 0 AND typeof(${name}) = 'integer')`;

/** Times are Unix milliseconds; 0 means "never". */
export const economyMigrations: readonly Migration[] = [{
  id: 'economy-001',
  sql: `
    CREATE TABLE economy_accounts (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      ${money('wallet')}, ${money('bank')},
      interest_base INTEGER NOT NULL DEFAULT 0, interest_at INTEGER NOT NULL,
      job TEXT, job_experience INTEGER NOT NULL DEFAULT 0, last_work INTEGER NOT NULL DEFAULT 0,
      daily_streak INTEGER NOT NULL DEFAULT 0, last_daily INTEGER NOT NULL DEFAULT 0,
      last_rent INTEGER NOT NULL DEFAULT 0, last_steal INTEGER NOT NULL DEFAULT 0,
      reputation INTEGER NOT NULL DEFAULT 0, experience INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE TABLE economy_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, type TEXT NOT NULL,
      wallet_delta INTEGER NOT NULL, bank_delta INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
    );
    CREATE INDEX economy_ledger_user ON economy_ledger (guild_id, user_id, id);
    CREATE TABLE economy_properties (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      type TEXT NOT NULL, property_id TEXT NOT NULL, ${money('value')}, purchased_at INTEGER NOT NULL
    );
    CREATE INDEX economy_properties_user ON economy_properties (guild_id, user_id, type);
    CREATE TABLE economy_deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      ${money('amount')}, days INTEGER NOT NULL, created_at INTEGER NOT NULL, unlocks_at INTEGER NOT NULL
    );
    CREATE INDEX economy_deposits_user ON economy_deposits (guild_id, user_id);
    CREATE TABLE economy_loans (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, ${money('principal')}, ${money('repaid')}, taken_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    ) WITHOUT ROWID;
    CREATE TABLE economy_tax_pools (
      guild_id TEXT PRIMARY KEY, ${money('amount')}, ${money('pending')}, ${money('threshold', 500_000)}, ${money('total_collected')}
    ) WITHOUT ROWID;
    CREATE TABLE economy_tax_draws (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT,
      ${money('prize')}, ends_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'rolled', 'cancelled')), winner_id TEXT
    );
    CREATE UNIQUE INDEX economy_tax_draws_open ON economy_tax_draws (guild_id) WHERE status = 'open';
    CREATE TABLE economy_tax_entries (
      draw_id INTEGER NOT NULL REFERENCES economy_tax_draws (id) ON DELETE CASCADE, user_id TEXT NOT NULL, PRIMARY KEY (draw_id, user_id)
    ) WITHOUT ROWID;
    CREATE TABLE economy_lottery (
      guild_id TEXT PRIMARY KEY, round INTEGER NOT NULL DEFAULT 1, ${money('carry')}, rollovers INTEGER NOT NULL DEFAULT 0, draw_at INTEGER,
      last_number INTEGER, last_pot INTEGER, last_winner_id TEXT, last_drawn_at INTEGER
    ) WITHOUT ROWID;
    CREATE TABLE economy_lottery_tickets (
      guild_id TEXT NOT NULL, number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 100), user_id TEXT NOT NULL,
      ${money('price')}, bought_at INTEGER NOT NULL, PRIMARY KEY (guild_id, number)
    ) WITHOUT ROWID;
    CREATE TABLE economy_auto_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 100), created_at INTEGER NOT NULL, UNIQUE (guild_id, user_id, number)
    );
  `,
}];

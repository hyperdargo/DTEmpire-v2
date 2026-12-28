import type { App } from '../../core/app.js';

const KEEP = 200;
/** Rows looked at in one run, so a large imported ledger is worked off in steps. */
const ROWS_PER_RUN = 20_000;

/** The newest ledger row already looked at. After a restart it starts again, which only costs reads. */
const seen = new WeakMap<App, number>();

/**
 * Keeps the newest rows of everyone who had movements since the last run.
 * The oldest kept row becomes the sum of all rows it replaces, so the ledger still adds up to the balance.
 */
export function pruneLedger(app: App): void {
  const { db } = app;
  const active = db.prepare(`
    SELECT guild_id AS guildId, user_id AS userId, MAX(id) AS last FROM (SELECT id, guild_id, user_id FROM economy_ledger WHERE id > ? ORDER BY id LIMIT ?)
    GROUP BY guild_id, user_id`).all(seen.get(app) ?? 0, ROWS_PER_RUN) as { guildId: string; userId: string; last: number }[];
  if (!active.length) return;
  const cut = db.prepare('SELECT id FROM economy_ledger WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?');
  const total = db.prepare('SELECT SUM(wallet_delta) AS wallet, SUM(bank_delta) AS bank FROM economy_ledger WHERE guild_id = ? AND user_id = ? AND id <= ?');
  const merge = db.prepare("UPDATE economy_ledger SET type = 'earlier', wallet_delta = ?, bank_delta = ?, detail = '{}' WHERE id = ?");
  const drop = db.prepare('DELETE FROM economy_ledger WHERE guild_id = ? AND user_id = ? AND id < ?');
  db.transaction(() => {
    for (const { guildId, userId } of active) {
      const oldest = cut.get(guildId, userId, KEEP - 1) as { id: number } | undefined;
      if (!oldest) continue;
      const sum = total.get(guildId, userId, oldest.id) as { wallet: number; bank: number };
      if (drop.run(guildId, userId, oldest.id).changes) merge.run(sum.wallet, sum.bank, oldest.id);
    }
  })();
  seen.set(app, Math.max(...active.map((a) => a.last)));
}

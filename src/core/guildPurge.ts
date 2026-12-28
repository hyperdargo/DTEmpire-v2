import type { App } from './app.js';
import type { Db } from './db.js';

const KEEP_MS = 30 * 86_400_000;
const JOB = 'core.purge-guild';
const keyOf = (guildId: string) => `${JOB}:${guildId}`;

/** Deletes every row that belongs to a server, in any table with a guild_id column. Child tables cascade. */
export function purgeGuild(db: Db, guildId: string): number {
  const tables = db.prepare("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'guild_id'").pluck().all() as string[];
  return db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    return tables.reduce((n, table) => n + db.prepare(`DELETE FROM "${table}" WHERE guild_id = ?`).run(guildId).changes, 0);
  })();
}

/** A server's data goes 30 days after the bot is removed, unless the bot is added back first. */
export function registerGuildPurge(app: App): void {
  app.scheduler.register(JOB, ({ payload }) => {
    const { id } = payload as { id: string };
    if (app.client.guilds.cache.has(id)) return;
    app.log.info({ guild: id, rows: purgeGuild(app.db, id) }, 'removed data of a server the bot left');
  });
  app.client.on('guildDelete', (guild) => app.safely('schedule purge', () => app.scheduler.schedule(JOB, Date.now() + KEEP_MS, { id: guild.id }, { key: keyOf(guild.id) })));
  app.client.on('guildCreate', (guild) => app.safely('cancel purge', () => app.scheduler.cancel(keyOf(guild.id))));
}

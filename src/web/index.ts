import type { FastifyInstance } from 'fastify';
import type { App } from '../core/app.js';
import type { BotModule } from '../core/types.js';
import { buildServer } from './server.js';
import { deleteExpiredSessions, webMigrations } from './sessions.js';

export { buildServer, type WebDeps } from './server.js';

const servers = new WeakMap<App, FastifyInstance>();

export const webModule: BotModule = {
  id: 'web',
  name: 'Website',
  description: 'Website, dashboard and public API.',
  migrations: webMigrations,
  intervals: [{ name: 'session-cleanup', everyMs: 3_600_000, run: (app) => deleteExpiredSessions(app.db) }],
  ready: async (app) => {
    if (!app.env.WEB_ENABLED || servers.has(app)) return;
    deleteExpiredSessions(app.db);
    const server = await buildServer(app);
    await server.listen({ host: app.env.WEB_HOST, port: app.env.WEB_PORT });
    servers.set(app, server);
    app.log.info({ port: app.env.WEB_PORT, url: app.env.PUBLIC_URL }, 'website is running');
  },
  shutdown: async (app) => {
    const server = servers.get(app);
    servers.delete(app);
    await server?.close();
  },
};

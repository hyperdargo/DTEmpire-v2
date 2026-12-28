import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { App } from '../core/app.js';
import { buildCommandExport } from '../tools/commandExport.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

export function publicRoutes(server: FastifyInstance, app: App): void {
  const commands = buildCommandExport(app.registry.modules, app.env.BOT_PREFIX);

  server.get('/api/status', async (_request, reply) => {
    void reply.header('cache-control', 'public, max-age=10');
    const { client } = app;
    const online = client.isReady();
    return { online, pingMs: online && client.ws.ping >= 0 ? Math.round(client.ws.ping) : null, uptimeSec: Math.floor((Date.now() - app.startedAt) / 1000), guilds: client.guilds.cache.size, version };
  });

  server.get('/api/commands', async (_request, reply) => {
    void reply.header('cache-control', 'public, max-age=300');
    return commands;
  });
}

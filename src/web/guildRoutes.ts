import { PermissionFlagsBits } from 'discord.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Granted } from './access.js';
import { requireSession, type WebContext } from './context.js';
import { csrfTokenFor } from './crypto.js';
import { botOffline, HttpError } from './errors.js';
import { writeLimit } from './guard.js';
import { guildView } from './guildView.js';
import { setModuleEnabled, updateSettings } from './guildWrites.js';
import { listAudit, listCases } from './history.js';
import { inviteUrlFor } from './invite.js';
import type { Session } from './sessions.js';

const CDN = 'https://cdn.discordapp.com';
const toggleSchema = z.strictObject({ enabled: z.boolean() });
type GuildParams = { Params: { id: string } };
type PageRequest = GuildParams & { Querystring: { before?: unknown } };

function pageBefore(request: FastifyRequest<PageRequest>): number | undefined {
  const { before } = request.query;
  if (before === undefined) return undefined;
  if (typeof before === 'string' && /^\d{1,15}$/.test(before)) return Number(before);
  throw new HttpError(400, 'That page does not exist.');
}

function avatarUrl({ userId, avatar }: Session): string {
  return avatar && /^\w+$/.test(avatar) ? `${CDN}/avatars/${userId}/${avatar}.png?size=128` : `${CDN}/embed/avatars/${(BigInt(userId) >> 22n) % 6n}.png`;
}
const iconUrl = (id: string, icon: string | null | undefined) => (icon && /^\w+$/.test(icon) ? `${CDN}/icons/${id}/${icon}.png?size=128` : null);

export function guildRoutes(server: FastifyInstance, ctx: WebContext): void {
  const { app } = ctx;
  const inviteUrl = inviteUrlFor(app.env.CLIENT_ID);
  /** Every guild route goes through here, on every request. */
  const authorise = (request: FastifyRequest<GuildParams>, fresh = false): Promise<Granted> =>
    ctx.access.require(requireSession(ctx, request).userId, request.params.id, fresh);

  server.get('/api/me', async (request) => {
    const session = requireSession(ctx, request);
    return { user: { id: session.userId, name: session.userName, avatarUrl: avatarUrl(session) }, csrfToken: csrfTokenFor(ctx.keys.csrf, session.id) };
  });

  server.get('/api/guilds', async (request) => {
    const session = requireSession(ctx, request);
    // Without the bot's own list, every server would wrongly look as if the bot was not in it.
    if (!app.client.isReady()) throw botOffline();
    const guilds = await ctx.userGuilds.manageable(session);
    return { guilds: guilds.map((g) => ({ id: g.id, name: g.name, iconUrl: iconUrl(g.id, g.icon), installed: app.client.guilds.cache.has(g.id) })), inviteUrl };
  });

  server.get<GuildParams>('/api/guilds/:id', async (request) => guildView(app, await authorise(request)));

  server.patch<{ Params: { id: string; settingsId: string } }>('/api/guilds/:id/settings/:settingsId', { config: writeLimit }, async (request) => {
    const granted = await authorise(request, true);
    return { values: updateSettings(app, granted, request.params.settingsId, request.body) };
  });

  server.put<{ Params: { id: string; moduleId: string } }>('/api/guilds/:id/modules/:moduleId', { config: writeLimit }, async (request) => {
    const granted = await authorise(request, true);
    const body = toggleSchema.safeParse(request.body);
    if (!body.success) throw new HttpError(400, 'Send { "enabled": true } or { "enabled": false }.');
    return { enabled: setModuleEnabled(app, granted, request.params.moduleId, body.data.enabled) };
  });

  server.get<PageRequest>('/api/guilds/:id/cases', async (request) => {
    const { guild, member, isOwner } = await authorise(request);
    if (!isOwner && !member.permissions.has(PermissionFlagsBits.ModerateMembers)) throw new HttpError(403, 'You need Moderate Members to see cases.');
    return listCases(app, guild, pageBefore(request));
  });

  server.get<PageRequest>('/api/guilds/:id/audit', async (request) => listAudit(app, (await authorise(request)).guild, pageBefore(request)));
}

import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { App } from '../core/app.js';
import { GuildAccess } from './access.js';
import { cookieName, type WebContext } from './context.js';
import { deriveKeys } from './crypto.js';
import { createDiscordApi, type DiscordApi } from './discordApi.js';
import { errorHandler, HttpError } from './errors.js';
import { guardWrites } from './guard.js';
import { guildRoutes } from './guildRoutes.js';
import { authRoutes } from './oauth.js';
import { publicRoutes } from './publicRoutes.js';
import { SessionStore } from './sessions.js';
import { siteRoutes } from './site.js';
import { UserGuilds } from './userGuilds.js';

export interface WebDeps {
  discord?: DiscordApi;
  /** Folder with the built site. Without it only the API is served. */
  siteRoot?: string;
  now?: () => number;
}

const SITE_ROOT = fileURLToPath(new URL('../../web/dist', import.meta.url));

/**
 * TRUST_PROXY=true believes X-Forwarded-For only while the sender is on a private or loopback
 * address, reading it from the right, so a visitor cannot invent an address to dodge rate limits.
 * It is safe when (1) the bot's port is not reachable from the internet, only through the proxy,
 * and (2) the proxy runs on this machine or private network (nginx, Caddy, cloudflared) and
 * appends or overwrites X-Forwarded-For. With Cloudflare in front of nginx, nginx must restore
 * the visitor's address (real_ip), or visitors behind one Cloudflare address share a limit.
 */
const PRIVATE_PROXIES = ['loopback', 'linklocal', 'uniquelocal'];

function createContext(app: App, deps: WebDeps): WebContext {
  const { SESSION_SECRET: secret, DISCORD_CLIENT_SECRET: clientSecret, CLIENT_ID, PUBLIC_URL } = app.env;
  if (!secret || !clientSecret) throw new Error('SESSION_SECRET and DISCORD_CLIENT_SECRET are required for the website');
  const { origin, protocol } = new URL(PUBLIC_URL);
  const secure = protocol === 'https:';
  const now = deps.now ?? Date.now;
  const keys = deriveKeys(secret);
  const discord = deps.discord ?? createDiscordApi(CLIENT_ID, clientSecret);
  const sessions = new SessionStore(app.db, keys.tokens, now);
  return {
    app, discord, keys, sessions, origin, secure, now, sessionCookie: cookieName(secure, 'dte_session'),
    access: new GuildAccess(app, now), userGuilds: new UserGuilds(app, discord, sessions, now),
  };
}

/** Security headers for every response. HTML pages replace the CSP with their own (see site.ts). */
async function securityHeaders(server: FastifyInstance, secure: boolean): Promise<void> {
  await server.register(helmet, {
    contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], styleSrc: ["'unsafe-inline'"], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"] } },
    strictTransportSecurity: secure ? { maxAge: 31_536_000, includeSubDomains: false } : false,
    xFrameOptions: { action: 'deny' },
    // Not no-referrer: browsers would then send "Origin: null" on our own writes.
    referrerPolicy: { policy: 'same-origin' },
  });
  server.addHook('onRequest', async (request, reply) => {
    void reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()');
    if (/^\/(?:api|auth)(?:\/|$)/.test(request.url)) void reply.header('cache-control', 'no-store');
  });
}

/** JSON only. `__proto__` and `constructor.prototype` keys are refused, and an empty body is allowed. */
function jsonOnly(server: FastifyInstance): void {
  const parse = server.getDefaultJsonParser('error', 'error');
  server.removeAllContentTypeParsers();
  server.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (!body) return done(null, undefined);
    return parse(request, body as string, done);
  });
}

export async function buildServer(app: App, deps: WebDeps = {}): Promise<FastifyInstance> {
  const ctx = createContext(app, deps);
  const server = Fastify({
    // Fastify's own logger is off: request lines would contain OAuth codes.
    logger: false, bodyLimit: 64 * 1024, trustProxy: app.env.TRUST_PROXY ? PRIVATE_PROXIES : false, forceCloseConnections: true,
    requestTimeout: 30_000,
    frameworkErrors: (_error, _request, reply) => { void (reply as FastifyReply).code(400).send({ error: 'That request is not valid.' }); },
  });
  server.setErrorHandler(errorHandler(app));
  jsonOnly(server);
  await securityHeaders(server, ctx.secure);
  await server.register(cookie);
  await server.register(rateLimit, { max: 300, timeWindow: 60_000, errorResponseBuilder: () => new HttpError(429, 'Too many requests. Slow down.') });
  guardWrites(server, ctx);
  publicRoutes(server, app);
  authRoutes(server, ctx);
  guildRoutes(server, ctx);
  await siteRoutes(server, deps.siteRoot ?? SITE_ROOT, ctx.secure);
  return server;
}

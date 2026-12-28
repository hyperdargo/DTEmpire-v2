import type { FastifyRequest } from 'fastify';
import type { App } from '../core/app.js';
import type { GuildAccess } from './access.js';
import type { WebKeys } from './crypto.js';
import type { DiscordApi } from './discordApi.js';
import { signedOut } from './errors.js';
import type { Session, SessionStore } from './sessions.js';
import type { UserGuilds } from './userGuilds.js';

export interface WebContext {
  readonly app: App;
  readonly discord: DiscordApi;
  readonly keys: WebKeys;
  readonly sessions: SessionStore;
  readonly access: GuildAccess;
  readonly userGuilds: UserGuilds;
  /** Origin of PUBLIC_URL. Built from config only; the Host header is never trusted. */
  readonly origin: string;
  readonly secure: boolean;
  readonly sessionCookie: string;
  readonly now: () => number;
}

export function requireSession(ctx: WebContext, request: FastifyRequest): Session {
  const session = ctx.sessions.find(request.cookies[ctx.sessionCookie]);
  if (!session) throw signedOut();
  return session;
}

/** `__Host-` makes browsers refuse the cookie unless it is Secure, Path=/ and set by this exact host. */
export const cookieName = (secure: boolean, name: string): string => (secure ? `__Host-${name}` : name);
export const cookieOptions = (ctx: Pick<WebContext, 'secure'>, maxAgeSec: number) =>
  ({ path: '/', httpOnly: true, secure: ctx.secure, sameSite: 'lax', maxAge: maxAgeSec }) as const;

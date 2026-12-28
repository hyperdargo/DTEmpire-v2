import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TtlMap } from '../core/ttlMap.js';
import { cookieName, cookieOptions, requireSession, type WebContext } from './context.js';
import { open, randomToken, safeEqual, seal, sha256 } from './crypto.js';
import { DiscordApiError } from './discordApi.js';
import { authLimit, writeLimit } from './guard.js';
import { SESSION_MS } from './sessions.js';

const SCOPES = ['identify', 'guilds'] as const;
const STATE_MS = 10 * 60_000;
const DEFAULT_NEXT = '/dashboard';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const pendingSchema = z.object({ state: z.string(), verifier: z.string(), next: z.string(), expiresAt: z.number() });
const callbackSchema = z.object({ code: z.string().min(1).max(512), state: z.string().min(1).max(128), iss: z.literal('https://discord.com').optional() });

const isLocalPath = (path: string) => path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') && !CONTROL.test(path);

/**
 * Same-site paths only. Checked again after URL parsing, because the browser resolves dot
 * segments itself: "/.//evil.com" would otherwise become "//evil.com".
 */
export function safeNext(input: unknown, origin: string): string {
  if (typeof input !== 'string' || input.length > 512 || !isLocalPath(input)) return DEFAULT_NEXT;
  const url = URL.parse(input, origin);
  if (!url || url.origin !== origin) return DEFAULT_NEXT;
  const path = `${url.pathname}${url.search}${url.hash}`;
  return isLocalPath(path) && !path.startsWith('/auth/') ? path : DEFAULT_NEXT;
}

/** A person lands here, not a script, so browsers get a small page with a way forward. */
function failure(request: FastifyRequest, reply: FastifyReply, status: number, message: string): FastifyReply {
  void reply.code(status);
  if (!request.headers.accept?.includes('text/html')) return reply.send({ error: message });
  return reply.type('text/html; charset=utf-8').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in failed</title></head><body><h1>Sign-in failed</h1><p>${message}</p><p><a href="/auth/login">Try again</a> or <a href="/">go to the home page</a>.</p></body></html>`);
}

export function authRoutes(server: FastifyInstance, ctx: WebContext): void {
  const stateCookie = cookieName(ctx.secure, 'dte_oauth');
  const redirectUri = `${ctx.origin}/auth/callback`;
  const used = new TtlMap<string, true>(STATE_MS, 50_000, ctx.now);

  server.get<{ Querystring: { next?: unknown } }>('/auth/login', { config: authLimit }, async (request, reply) => {
    const pending = { state: randomToken(), verifier: randomToken(), next: safeNext(request.query.next, ctx.origin), expiresAt: ctx.now() + STATE_MS };
    void reply.setCookie(stateCookie, seal(ctx.keys.state, pending, 'oauth'), cookieOptions(ctx, STATE_MS / 1000));
    const query = new URLSearchParams({
      response_type: 'code', client_id: ctx.app.env.CLIENT_ID, scope: SCOPES.join(' '), redirect_uri: redirectUri, prompt: 'none',
      state: pending.state, code_challenge: sha256(pending.verifier, 'base64url'), code_challenge_method: 'S256',
    });
    return reply.redirect(`https://discord.com/oauth2/authorize?${query}`);
  });

  /** The state must match the cookie of the same browser and is accepted once, even if the cookie is replayed. */
  function takePending(request: FastifyRequest, state: string): z.infer<typeof pendingSchema> | undefined {
    const { data } = pendingSchema.safeParse(open(ctx.keys.state, request.cookies[stateCookie] ?? '', 'oauth'));
    if (!data || data.expiresAt <= ctx.now() || !safeEqual(data.state, state) || used.has(data.state)) return undefined;
    used.set(data.state, true);
    return data;
  }

  server.get('/auth/callback', { config: authLimit }, async (request, reply) => {
    void reply.clearCookie(stateCookie, cookieOptions(ctx, 0));
    const query = callbackSchema.safeParse(request.query);
    if (!query.success) return failure(request, reply, 400, 'Discord did not confirm the sign-in.');
    const pending = takePending(request, query.data.state);
    if (!pending) return failure(request, reply, 400, 'This sign-in link expired or was already used.');
    try {
      const tokens = await ctx.discord.exchangeCode(query.data.code, redirectUri, pending.verifier);
      if (!SCOPES.every((scope) => tokens.scopes.includes(scope))) return failure(request, reply, 400, 'Discord did not grant the access we need.');
      const user = await ctx.discord.user(tokens.accessToken);
      const previous = ctx.sessions.find(request.cookies[ctx.sessionCookie]);
      if (previous) ctx.sessions.delete(previous.hash);
      void reply.setCookie(ctx.sessionCookie, ctx.sessions.create(user, tokens), cookieOptions(ctx, SESSION_MS / 1000));
      return reply.redirect(pending.next);
    } catch (err) {
      ctx.app.log.warn({ err }, 'Discord sign-in failed');
      const refused = err instanceof DiscordApiError && err.status < 500 && err.status !== 429;
      return refused ? failure(request, reply, 400, 'Discord refused the sign-in.') : failure(request, reply, 503, 'Discord is not answering right now.');
    }
  });

  server.post('/auth/logout', { config: writeLimit }, async (request, reply) => {
    const session = requireSession(ctx, request);
    const tokens = ctx.sessions.tokens(session.hash);
    ctx.sessions.delete(session.hash);
    ctx.userGuilds.forget(session);
    // Discord revokes every token of the user at once, so wait until their last session ends.
    if (tokens && !ctx.sessions.hasAny(session.userId)) ctx.app.safely('web:revoke', () => ctx.discord.revoke(tokens.refresh));
    void reply.clearCookie(ctx.sessionCookie, cookieOptions(ctx, 0));
    return { ok: true };
  });
}

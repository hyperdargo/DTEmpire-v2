import type { FastifyInstance } from 'fastify';
import { RateLimiter } from '../core/rateLimiter.js';
import { requireSession, type WebContext } from './context.js';
import { csrfTokenFor, safeEqual } from './crypto.js';
import { HttpError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD']);
const forbidden = () => new HttpError(403, 'That request could not be verified. Reload the page and try again.');

/**
 * Guards every method except GET and HEAD, on every route, before the body is read, so a new write
 * route cannot be added without protection. Needs all of: a matching Origin, a session, and the
 * session's CSRF token in a custom header (which other sites cannot send, as there is no CORS).
 * Runs in preParsing because the per-IP limiter runs in onRequest and must come first.
 */
export function guardWrites(server: FastifyInstance, ctx: WebContext): void {
  const perSession = new RateLimiter(30, 60_000, ctx.now);
  server.addHook('preParsing', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.headers.origin !== ctx.origin) throw forbidden();
    const session = requireSession(ctx, request);
    const sent = request.headers['x-csrf-token'];
    if (typeof sent !== 'string' || !safeEqual(sent, csrfTokenFor(ctx.keys.csrf, session.id))) throw forbidden();
    const wait = perSession.take(session.hash);
    if (wait) throw new HttpError(429, 'Too many changes. Slow down.', Math.ceil(wait / 1000));
  });
}

/** Per-IP limits on top of the general one. Routes that share a group share its counter. */
export const authLimit = { rateLimit: { max: 20, timeWindow: 60_000, groupId: 'auth' } };
export const writeLimit = { rateLimit: { max: 60, timeWindow: 60_000, groupId: 'write' } };

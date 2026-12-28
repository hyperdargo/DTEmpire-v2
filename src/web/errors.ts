import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import type { App } from '../core/app.js';
import { UserError } from '../core/errors.js';

/** An expected failure. `message` is a plain sentence that is safe to show. */
export class HttpError extends Error {
  override name = 'HttpError';
  constructor(readonly statusCode: number, message: string, readonly retryAfterSec?: number) { super(message); }
}

export const signedOut = () => new HttpError(401, 'Sign in first.');
/** The same answer for "does not exist" and "not yours", so ids cannot be probed. */
export const guildNotFound = () => new HttpError(404, 'Server not found, or you can\'t manage it.');
export const discordUnavailable = () => new HttpError(503, 'Discord is not answering. Try again in a moment.');
export const botOffline = () => new HttpError(503, 'The bot is offline right now. Try again in a moment.');

const FRAMEWORK_MESSAGES: Readonly<Record<number, string>> = {
  400: 'That request is not valid.',
  404: 'Not found.',
  413: 'That request is too large.',
  415: 'Send JSON.',
  429: 'Too many requests. Slow down.',
};

/** Only HttpError and UserError texts reach the browser; everything else is replaced and logged. */
export function errorHandler(app: App) {
  return (error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply): FastifyReply => {
    if (error instanceof HttpError) {
      if (error.retryAfterSec) void reply.header('retry-after', error.retryAfterSec);
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (error instanceof UserError) return reply.code(400).send({ error: error.message });
    const status = 'statusCode' in error ? error.statusCode ?? 500 : 500;
    if (status >= 400 && status < 500) return reply.code(status).send({ error: FRAMEWORK_MESSAGES[status] ?? FRAMEWORK_MESSAGES[400]! });
    // The route pattern, never the URL: the OAuth callback URL carries a one-time code.
    app.log.error({ err: error, method: request.method, route: request.routeOptions.url }, 'web request failed');
    return reply.code(500).send({ error: 'Something went wrong on our side.' });
  };
}

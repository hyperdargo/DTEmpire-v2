import { DiscordAPIError, HTTPError } from 'discord.js';

/** An expected problem whose message is safe and useful to show the user. */
export class UserError extends Error {
  override name = 'UserError';
}

/** Throw from a job when Discord or a server is only temporarily unreachable: the job is kept and retried. */
export class OutageError extends Error {
  override name = 'OutageError';
}

const NETWORK = /^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR)/;
/** True when trying again later can succeed: server errors, network failures and timeouts. */
export function isOutage(err: unknown): boolean {
  if (err instanceof OutageError) return true;
  if (err instanceof DiscordAPIError || err instanceof HTTPError) return err.status >= 500 || err.status === 429;
  if (!(err instanceof Error)) return false;
  const { code, cause } = err as Error & { code?: unknown };
  return err.name === 'AbortError' || err.name === 'TimeoutError' || (typeof code === 'string' && NETWORK.test(code)) || (cause !== undefined && cause !== err && isOutage(cause));
}

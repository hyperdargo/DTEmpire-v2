import { pino, type Logger } from 'pino';
import type { Env } from './env.js';

export type { Logger };

const SECRET_KEYS = ['BOT_TOKEN', 'DISCORD_CLIENT_SECRET', 'SESSION_SECRET', 'LAVALINK_PASSWORD', 'AI_API_KEY', 'YOUTUBE_API_KEY', 'TWITCH_CLIENT_SECRET'] as const;

/** Replaces any configured secret that ends up in a log line, wherever it appears. */
export function createScrubber(env: Env): (line: string) => string {
  const secrets = SECRET_KEYS.map((k) => env[k]).filter((v): v is string => !!v && v.length >= 6);
  return (line) => secrets.reduce((out, secret) => out.replaceAll(secret, '[redacted]'), line)
    .replace(/\/(interactions|webhooks)\/(\d+)\/[\w.-]+/g, '/$1/$2/[redacted]');
}

export function createLogger(env: Env): Logger {
  const scrub = createScrubber(env);
  return pino({
    level: env.LOG_LEVEL,
    redact: { paths: ['token', '*.token', 'password', '*.password', 'authorization', '*.authorization', 'headers.cookie', 'req.headers.cookie', 'requestBody', '*.requestBody'], censor: '[redacted]' },
    base: undefined,
    hooks: { streamWrite: scrub },
  });
}

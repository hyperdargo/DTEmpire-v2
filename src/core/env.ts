import { z } from 'zod';

const bool = z.enum(['true', 'false', '']).default('').transform((v) => v === 'true');
const optional = z.string().trim().default('').transform((v) => v || undefined);
const optionalUrl = optional.refine((v) => !v || /^https?:\/\//.test(v), 'must be an http(s) URL');
const snowflake = /^\d{17,20}$/;

export const envSchema = z
  .object({
    BOT_TOKEN: z.string().trim().min(1, 'is required'),
    CLIENT_ID: z.string().trim().regex(snowflake, 'must be a Discord ID'),
    OWNER_IDS: z.string().default('').transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
      .refine((ids) => ids.every((id) => snowflake.test(id)), 'must be comma-separated Discord IDs'),
    BOT_PREFIX: z.string().trim().min(1).max(5).default('^'),
    DATA_DIR: z.string().trim().min(1).default('./data'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
    DEV_GUILD_ID: optional,
    SUPPORT_SERVER_URL: optionalUrl,
    WEB_ENABLED: bool,
    WEB_HOST: z.string().default('0.0.0.0'),
    WEB_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    PUBLIC_URL: z.url().default('http://localhost:3000').transform((v) => v.replace(/\/+$/, '')),
    TRUST_PROXY: bool,
    DISCORD_CLIENT_SECRET: optional,
    SESSION_SECRET: optional,
    LAVALINK_HOST: optional,
    LAVALINK_PORT: z.coerce.number().int().min(1).max(65535).default(2333),
    LAVALINK_PASSWORD: optional,
    LAVALINK_SECURE: bool,
    AI_API_URL: optionalUrl,
    AI_API_KEY: optional,
    AI_MODEL: optional,
    AI_TTS_MODEL: optional,
    TTS_API_URL: optionalUrl,
    YOUTUBE_API_KEY: optional,
    TWITCH_CLIENT_ID: optional,
    TWITCH_CLIENT_SECRET: optional,
  })
  .superRefine((env, ctx) => {
    if (!env.WEB_ENABLED) return;
    if (!env.DISCORD_CLIENT_SECRET) ctx.addIssue({ code: 'custom', path: ['DISCORD_CLIENT_SECRET'], message: 'is required when WEB_ENABLED=true' });
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) ctx.addIssue({ code: 'custom', path: ['SESSION_SECRET'], message: 'needs 32+ characters when WEB_ENABLED=true' });
  });

export type Env = z.infer<typeof envSchema>;

/** Reports variable names and problems only, never values. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid configuration, check your .env file:\n${lines.join('\n')}`);
}

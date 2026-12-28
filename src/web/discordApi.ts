import { z } from 'zod';

const API = 'https://discord.com/api/v10';
const snowflake = z.string().regex(/^\d{17,20}$/);

const tokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().positive(), scope: z.string() });
const userSchema = z.object({ id: snowflake, username: z.string(), global_name: z.string().nullish(), avatar: z.string().nullish() });
const guildsSchema = z.array(z.object({ id: snowflake, name: z.string(), icon: z.string().nullish(), owner: z.boolean().default(false), permissions: z.string().regex(/^\d+$/) }));

export interface TokenSet { accessToken: string; refreshToken: string; expiresInSec: number; scopes: string[] }
export type DiscordUser = z.infer<typeof userSchema>;
export type DiscordGuild = z.infer<typeof guildsSchema>[number];

/** Carries the status only. Response bodies can echo credentials, so they are never kept. */
export class DiscordApiError extends Error {
  override name = 'DiscordApiError';
  constructor(readonly status: number) { super(`Discord answered ${status}`); }
}

/** Everything the web server asks Discord on a visitor's behalf; tests pass a fake. */
export interface DiscordApi {
  exchangeCode(code: string, redirectUri: string, verifier: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  revoke(refreshToken: string): Promise<void>;
  user(accessToken: string): Promise<DiscordUser>;
  guilds(accessToken: string): Promise<DiscordGuild[]>;
}

export function createDiscordApi(clientId: string, clientSecret: string): DiscordApi {
  const send = async (path: string, init: RequestInit): Promise<unknown> => {
    const response = await fetch(`${API}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) });
    if (!response.ok) { await response.body?.cancel(); throw new DiscordApiError(response.status); }
    return response.json();
  };
  const form = (path: string, fields: Record<string, string>) =>
    send(path, { method: 'POST', body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }) });
  const get = (path: string, token: string) => send(path, { headers: { authorization: `Bearer ${token}` } });
  const tokens = (raw: unknown): TokenSet => {
    const parsed = tokenSchema.safeParse(raw);
    if (!parsed.success) throw new Error('Unexpected token response from Discord');
    const { data } = parsed;
    return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresInSec: data.expires_in, scopes: data.scope.split(' ') };
  };
  return {
    exchangeCode: async (code, redirectUri, verifier) => tokens(await form('/oauth2/token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier })),
    refresh: async (refreshToken) => tokens(await form('/oauth2/token', { grant_type: 'refresh_token', refresh_token: refreshToken })),
    revoke: async (refreshToken) => { await form('/oauth2/token/revoke', { token: refreshToken, token_type_hint: 'refresh_token' }); },
    user: async (token) => userSchema.parse(await get('/users/@me', token)),
    guilds: async (token) => guildsSchema.parse(await get('/users/@me/guilds?limit=200', token)),
  };
}

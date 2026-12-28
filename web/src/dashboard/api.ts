import type { AuditPage, CasePage, Guild, GuildList, Me, Values } from './types.ts';

const TIMEOUT_MS = 20_000;

/** `status` is 0 when no usable answer arrived. `message` is always safe to show as text. */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const hasKeys = (value: unknown, keys: readonly string[]): boolean => typeof value === 'object' && value !== null && keys.every((key) => key in value);
const wait = (response: Response): string => { const seconds = Number(response.headers.get('retry-after')); return seconds > 0 ? ` Try again in ${seconds} seconds.` : ''; };

async function call<T>(path: string, keys: readonly string[], init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ApiError(0, 'The server did not answer. Check your connection and try again.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const text = hasKeys(body, ['error']) ? String((body as { error: unknown }).error) : 'The server could not handle that request.';
    throw new ApiError(response.status, text + (response.status === 429 ? wait(response) : ''));
  }
  if (!hasKeys(body, keys)) throw new ApiError(0, 'The server sent an answer this page does not understand. Reload and try again.');
  return body as T;
}

const write = <T>(method: string, path: string, keys: readonly string[], csrf: string, body?: unknown): Promise<T> =>
  call<T>(path, keys, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, ...(body !== undefined && { body: JSON.stringify(body) }) });
const pageQuery = (before?: number): string => (before === undefined ? '' : `?before=${before}`);
const guildPath = (id: string): string => `/api/guilds/${encodeURIComponent(id)}`;

export const api = {
  me: () => call<Me>('/api/me', ['user', 'csrfToken']),
  guilds: () => call<GuildList>('/api/guilds', ['guilds', 'inviteUrl']),
  guild: (id: string) => call<Guild>(guildPath(id), ['modules', 'channels', 'roles']),
  cases: (id: string, before?: number) => call<CasePage>(`${guildPath(id)}/cases${pageQuery(before)}`, ['cases', 'nextBefore']),
  audit: (id: string, before?: number) => call<AuditPage>(`${guildPath(id)}/audit${pageQuery(before)}`, ['entries', 'nextBefore']),
  save: (id: string, settingsId: string, values: Values, csrf: string) => write<{ values: Values }>('PATCH', `${guildPath(id)}/settings/${encodeURIComponent(settingsId)}`, ['values'], csrf, values),
  toggle: (id: string, moduleId: string, enabled: boolean, csrf: string) => write<{ enabled: boolean }>('PUT', `${guildPath(id)}/modules/${encodeURIComponent(moduleId)}`, ['enabled'], csrf, { enabled }),
  logout: (csrf: string) => write<{ ok: boolean }>('POST', '/auth/logout', ['ok'], csrf),
};

export const asApiError = (error: unknown): ApiError => (error instanceof ApiError ? error : new ApiError(0, 'Something went wrong on this page. Reload and try again.'));
export const loginUrl = (): string => `/auth/login?next=${encodeURIComponent(location.pathname + location.search)}`;
/** Only Discord may be opened from a URL the server supplies. */
export function inviteUrlFor(url: string, guildId: string, fallback: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'discord.com') return fallback;
    parsed.searchParams.set('guild_id', guildId);
    parsed.searchParams.set('disable_guild_select', 'true');
    return parsed.href;
  } catch { return fallback; }
}

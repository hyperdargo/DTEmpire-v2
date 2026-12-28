import { PermissionFlagsBits } from 'discord.js';
import type { App } from '../core/app.js';
import { TtlMap } from '../core/ttlMap.js';
import { DiscordApiError, type DiscordApi, type DiscordGuild } from './discordApi.js';
import { discordUnavailable, HttpError, signedOut } from './errors.js';
import type { Session, SessionStore } from './sessions.js';

const MANAGE = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.Administrator;
const isAuthFailure = (err: unknown) => err instanceof DiscordApiError && (err.status === 400 || err.status === 401);

/** The visitor's own server list, read with their token. Used for the picker only, never to authorise. */
export class UserGuilds {
  private readonly cache: TtlMap<string, DiscordGuild[]>;
  private readonly refreshing = new Map<string, Promise<string>>();
  constructor(private readonly app: App, private readonly discord: DiscordApi, private readonly sessions: SessionStore, private readonly now: () => number) {
    this.cache = new TtlMap(30_000, 1_000, now);
  }

  async manageable(session: Session): Promise<DiscordGuild[]> {
    const hit = this.cache.get(session.hash);
    if (hit) return hit;
    const all = await this.call(session, (token) => this.discord.guilds(token));
    const mine = all.filter((g) => g.owner || (BigInt(g.permissions) & MANAGE) !== 0n);
    this.cache.set(session.hash, mine);
    return mine;
  }

  forget(session: Session): void { this.cache.delete(session.hash); }

  /** One retry with a refreshed token; if Discord still refuses, the session is over. */
  private async call<T>(session: Session, run: (token: string) => Promise<T>): Promise<T> {
    try {
      const token = await this.accessToken(session);
      try { return await run(token); } catch (err) {
        if (!isAuthFailure(err)) throw err;
        return await run(await this.refresh(session));
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (isAuthFailure(err)) { this.sessions.delete(session.hash); throw signedOut(); }
      this.app.log.warn({ err }, 'Discord user request failed');
      throw discordUnavailable();
    }
  }

  private async accessToken(session: Session): Promise<string> {
    const tokens = this.sessions.tokens(session.hash);
    // Unreadable tokens mean SESSION_SECRET changed; signing in again fixes it.
    if (!tokens) { this.sessions.delete(session.hash); throw signedOut(); }
    return tokens.expiresAt - 60_000 > this.now() ? tokens.access : this.refresh(session);
  }

  /** Refresh tokens are single use, so parallel requests share one refresh. */
  private refresh(session: Session): Promise<string> {
    const running = this.refreshing.get(session.hash);
    if (running) return running;
    const work = this.doRefresh(session).finally(() => this.refreshing.delete(session.hash));
    this.refreshing.set(session.hash, work);
    return work;
  }

  private async doRefresh(session: Session): Promise<string> {
    const tokens = this.sessions.tokens(session.hash);
    if (!tokens) throw signedOut();
    const next = await this.discord.refresh(tokens.refresh);
    if (!this.sessions.saveTokens(session.hash, next)) {
      this.app.safely('web:revoke', () => this.discord.revoke(next.refreshToken));
      throw signedOut();
    }
    return next.accessToken;
  }
}

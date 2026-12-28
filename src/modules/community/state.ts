import type { App } from '../../core/app.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { InviteTracker } from './invites/tracker.js';
import { KeyedLock } from './keyedLock.js';
import { LogService } from './logs/service.js';

export interface CommunityState {
  logs: LogService;
  invites: InviteTracker;
  locks: KeyedLock;
  /** Greetings per server: a raid must not turn into a message flood. */
  greetings: RateLimiter;
  roomCreation: RateLimiter;
  roomNotices: RateLimiter;
  /** Discord allows two renames per channel per ten minutes and would otherwise stall the request. */
  roomRenames: RateLimiter;
}

const states = new WeakMap<App, CommunityState>();

export function stateOf(app: App): CommunityState {
  const existing = states.get(app);
  if (existing) return existing;
  const created: CommunityState = {
    logs: new LogService(app),
    invites: new InviteTracker(app),
    locks: new KeyedLock(),
    greetings: new RateLimiter(8, 10_000),
    roomCreation: new RateLimiter(3, 600_000),
    roomNotices: new RateLimiter(1, 60_000),
    roomRenames: new RateLimiter(2, 600_000),
  };
  states.set(app, created);
  return created;
}

/** Needed where core cannot tell the guild from the event's arguments (guildUpdate, audit entries). */
export function communityEnabled(app: App, guildId: string): boolean {
  const module = app.registry.modules.find((m) => m.id === 'community');
  return !!module && app.dispatcher.moduleEnabled(guildId, module);
}

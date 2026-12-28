import type { App } from '../../core/app.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { TtlMap } from '../../core/ttlMap.js';
import { BurstTracker } from './automod/bursts.js';
import { NukeTracker } from './nuke/logic.js';
import { JoinTracker } from './raid/logic.js';
import { LogThrottle } from './report.js';
import { GlobalWords } from './storage.js';

/** In-memory state, one per App. Everything in it is bounded and may be lost on restart. */
export class ProtectionState {
  readonly bursts = new BurstTracker();
  /** guild:user -> already punished for the current burst. */
  readonly punished = new TtlMap<string, true>(60_000, 20_000);
  readonly eventLogs = new LogThrottle(20, 60_000);
  readonly problems = new TtlMap<string, true>(600_000, 5_000);
  readonly inviteFetches = new TtlMap<string, true>(300_000, 5_000);
  readonly joins = new JoinTracker();
  readonly raidHandled = new TtlMap<string, true>(600_000, 20_000);
  readonly nuke = new NukeTracker();
  readonly nukeBusy = new TtlMap<string, true>(15_000, 5_000);
  readonly ownerDms = new RateLimiter(5, 600_000);
  readonly newCodes = new RateLimiter(5, 600_000);
  readonly globalWords: GlobalWords;
  constructor(app: App) { this.globalWords = new GlobalWords(app.db); }
}

/** For services other modules call: core only checks the switch for events, commands and messages. */
export function protectionOn(app: App, guildId: string): boolean {
  const module = app.registry.modules.find((m) => m.id === 'protection');
  return !!module && app.dispatcher.moduleEnabled(guildId, module);
}

const states = new WeakMap<App, ProtectionState>();
export function stateOf(app: App): ProtectionState {
  const known = states.get(app);
  if (known) return known;
  const fresh = new ProtectionState(app);
  states.set(app, fresh);
  return fresh;
}

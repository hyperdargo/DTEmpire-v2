import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import type { Services } from '../../../core/services.js';
import { antinukeSettings } from '../settings.js';
import { protectionOn, stateOf } from '../state.js';
import { trusted } from '../storage.js';
import { stopAccount } from './handler.js';
import { exceeded, type NukeKind } from './logic.js';

type Kind = Parameters<Services['nukeGuard']['count']>[1];
const KINDS: Record<Kind, NukeKind> = { ban: 'bans', kick: 'kicks', role: 'roleChanges', channel: 'channelDeletes' };

/** The audit log blames the bot for what members do through it, so commands report here first. Both share one set of counters. */
export function nukeGuard(app: App): Services['nukeGuard'] {
  return {
    count: async (actor, kind, amount = 1) => {
      const { guild } = actor;
      const s = app.settings.get(guild.id, antinukeSettings);
      if (!s.enabled || amount <= 0 || !protectionOn(app, guild.id)) return;
      if (actor.id === guild.ownerId || actor.id === guild.client.user.id || trusted.has(app.db, guild.id, actor.id)) return;
      const { nuke, nukeBusy } = stateOf(app);
      const key = `${guild.id}:${actor.id}`;
      const counts = nuke.add(key, KINDS[kind], amount, s.windowSeconds * 1_000, Date.now());
      const handled = nukeBusy.has(key);
      if (!handled && !exceeded(counts, s)) return;
      if (!handled) await stopAccount(app, guild, actor.id, counts, s);
      throw new UserError('Anti-nuke stopped this: you did too many of these actions in a short time. The server owner was told.');
    },
  };
}

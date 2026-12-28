import type { App } from '../../../core/app.js';
import type { Services } from '../../../core/services.js';
import { automodSettings } from '../settings.js';
import { protectionOn } from '../state.js';
import { detect } from './detect.js';
import { chainOf, foreignCodes, isExemptIn, refreshInvites, wordsFor } from './handler.js';
import { NOTICES } from './punish.js';

/** Automod for text the bot will publish in a member's name. Spam rules need real messages, so they are left out. */
export function textFilter(app: App): Services['textFilter'] {
  return {
    check: (member, channelId, text) => {
      const { guild } = member;
      if (!protectionOn(app, guild.id)) return null;
      const s = app.settings.get(guild.id, automodSettings);
      const channel = guild.channels.cache.get(channelId);
      const channelIds = channel ? chainOf(channel) : [channelId];
      if (isExemptIn(member, channel ? member.permissionsIn(channel) : member.permissions, channelIds, s)) return null;
      const foreignInvites = s.invitesEnabled ? foreignCodes(guild, text) : [];
      // This answer can't wait for Discord. A fresh list lets the next try with one of this server's own invites pass.
      if (foreignInvites.length) app.safely('protection:invites', () => refreshInvites(app, guild));
      const violation = detect({ text, channelIds, foreignInvites, burst: undefined }, s, wordsFor(app, s));
      if (!violation) return null;
      const notice = NOTICES[violation.rule];
      return notice[0]!.toUpperCase() + notice.slice(1);
    },
  };
}

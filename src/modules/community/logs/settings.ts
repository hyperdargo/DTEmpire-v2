import { ChannelType, type GuildMember, type GuildTextBasedChannel } from 'discord.js';
import { z } from 'zod';
import type { LogCategory } from '../../../core/services.js';
import { defineSettings } from '../../../core/settings.js';
import { assertHas } from '../save.js';
import { idList, optionalId } from '../settingTypes.js';

export const LOG_CATEGORIES = {
  moderation: 'Moderation', message: 'Messages', member: 'Members', role: 'Roles', channel: 'Channels', voice: 'Voice', invite: 'Invites',
  ticket: 'Tickets', giveaway: 'Giveaways', economy: 'Economy', leveling: 'Leveling', server: 'Server changes', protection: 'Protection',
} as const satisfies Record<LogCategory, string>;
export const CATEGORY_IDS = Object.keys(LOG_CATEGORIES) as LogCategory[];

const channelShape = Object.fromEntries(CATEGORY_IDS.map((id) => [id, optionalId])) as Record<LogCategory, typeof optionalId>;

/** Message logs copy what people deleted, so choosing them takes the rights to see such things anyway. */
export function assertMayLogMessages(member: GuildMember, includesPrivate: boolean): void {
  if (includesPrivate) assertHas(member, 'Administrator', 'log messages from private channels');
  else assertHas(member, ['ViewAuditLog', 'ManageMessages'], 'change message logs');
}

export const logSettings = defineSettings({
  id: 'community.logs',
  title: 'Logs',
  description: 'Which channel receives each kind of log. Use channels that only staff can see.',
  schema: z.object({ ...channelShape, ignoredChannels: idList(50), includePrivateChannels: z.boolean().default(false) }),
  fields: [
    ...CATEGORY_IDS.map((id) => ({ key: id, label: `${LOG_CATEGORIES[id]} log channel`, type: 'channel' as const })),
    { key: 'ignoredChannels', label: 'Channels left out of message and voice logs', type: 'channels', help: 'Log channels are always left out.' },
    { key: 'includePrivateChannels', label: 'Also log messages from channels that @everyone can\'t see', type: 'toggle', help: 'Off: private channels are left out of message logs. On: anyone who can read the log channel can read what was deleted there. Only an administrator can turn this on.' },
  ],
  authorize: (actor, next, previous, changed) => {
    const widened = changed.includes('includePrivateChannels') && next.includePrivateChannels;
    const redirected = changed.includes('message') && next.message !== null;
    if (widened || redirected || changed.includes('ignoredChannels')) assertMayLogMessages(actor, next.includePrivateChannels);
  },
});
export type LogSettings = ReturnType<typeof logSettings.schema.parse>;

/** Hidden from @everyone. A thread is as visible as its parent, and a private thread never is public. */
export function isPrivateChannel(channel: GuildTextBasedChannel): boolean {
  if (channel.isThread() && channel.type === ChannelType.PrivateThread) return true;
  const source = channel.isThread() ? channel.parent : channel;
  return !source?.permissionsFor(source.guild.roles.everyone)?.has('ViewChannel');
}

/** True when messages in this channel (or its parent, for threads) must not be copied into a log. */
export function isUnlogged(settings: Readonly<LogSettings>, channelId: string, parentId?: string | null): boolean {
  const skip = new Set([...CATEGORY_IDS.map((id) => settings[id]), ...settings.ignoredChannels]);
  return skip.has(channelId) || (!!parentId && skip.has(parentId));
}

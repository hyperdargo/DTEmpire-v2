import { PermissionFlagsBits, type GuildMember } from 'discord.js';
import { z } from 'zod';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import { assertCanPost } from '../../core/posting.js';
import { defineSettings } from '../../core/settings.js';

export const MAX_TIMEOUT_MS = 28 * 86_400_000;
const threshold = z.number().int('must be a whole number').min(0).max(50).default(0);

const NEEDS: Readonly<Record<string, bigint>> = { warnTimeoutAt: PermissionFlagsBits.ModerateMembers, warnTimeoutMinutes: PermissionFlagsBits.ModerateMembers, warnKickAt: PermissionFlagsBits.KickMembers, warnBanAt: PermissionFlagsBits.BanMembers };

/** Whoever changes an automatic punishment must be allowed to hand it out, in the whole server. */
function assertEscalationRights(actor: GuildMember, changed: readonly string[]): void {
  for (const key of changed) {
    const needed = Object.hasOwn(NEEDS, key) ? NEEDS[key]! : undefined;
    if (needed !== undefined && actor.id !== actor.guild.ownerId && !actor.permissions.has(needed)) throw new UserError(`You need ${permissionNames(needed)} in this server to change that.`);
  }
}
function assertAppealsChannel(actor: GuildMember, channelId: string): void {
  const channel = actor.guild.channels.cache.get(channelId);
  if (!channel) throw new UserError('The appeals channel no longer exists. Pick another one.');
  assertCanPost(channel, actor);
}

export const moderationSettings = defineSettings({
  id: 'moderation',
  title: 'Moderation',
  description: 'Messages to punished members, automatic punishments for repeated warnings, and appeals.',
  schema: z.object({
    dmOnAction: z.boolean().default(true),
    requireReason: z.boolean().default(false),
    warnTimeoutAt: threshold,
    warnTimeoutMinutes: z.number().int('must be a whole number').min(1).max(MAX_TIMEOUT_MS / 60_000).default(60),
    warnKickAt: threshold,
    warnBanAt: threshold,
    warnExpiryDays: z.number().int('must be a whole number').min(0).max(365).default(0),
    appealsEnabled: z.boolean().default(false),
    appealsChannelId: z.string().regex(/^(\d{17,20})?$/, 'must be a channel').nullable().default(null),
    appealCooldownHours: z.number().int('must be a whole number').min(1).max(720).default(24),
  }),
  fields: [
    { key: 'dmOnAction', label: 'Message members when they are punished', type: 'toggle', help: 'Sends the reason by direct message. Members with closed messages are still punished.' },
    { key: 'requireReason', label: 'Moderators must give a reason', type: 'toggle' },
    { key: 'warnTimeoutAt', label: 'Time out at this many active warnings', type: 'number', min: 0, max: 50, help: '0 turns this off. Each further warning repeats the strongest punishment reached.' },
    { key: 'warnTimeoutMinutes', label: 'Length of the automatic timeout (minutes)', type: 'number', min: 1, max: MAX_TIMEOUT_MS / 60_000 },
    { key: 'warnKickAt', label: 'Kick at this many active warnings', type: 'number', min: 0, max: 50, help: '0 turns this off.' },
    { key: 'warnBanAt', label: 'Ban at this many active warnings', type: 'number', min: 0, max: 50, help: '0 turns this off.' },
    { key: 'warnExpiryDays', label: 'Warnings expire after (days)', type: 'number', min: 0, max: 365, help: '0 means warnings never expire.' },
    { key: 'appealsEnabled', label: 'Let members appeal bans and timeouts', type: 'toggle', help: 'Adds an Appeal button to the direct message, so messages to punished members must be on.' },
    { key: 'appealsChannelId', label: 'Appeals channel', type: 'channel', help: 'A staff-only channel where appeals are reviewed.' },
    { key: 'appealCooldownHours', label: 'Hours between appeals by the same person', type: 'number', min: 1, max: 720 },
  ],
  authorize: (actor, next, previous, changed) => {
    assertEscalationRights(actor, changed);
    if (next.appealsChannelId && (changed.includes('appealsChannelId') || (next.appealsEnabled && !previous.appealsEnabled))) assertAppealsChannel(actor, next.appealsChannelId);
  },
});

export type ModerationSettings = ReturnType<typeof moderationSettings.schema.parse>;
export const settingsFor = (app: App, guildId: string): Readonly<ModerationSettings> => app.settings.get(guildId, moderationSettings);

/** For services and direct-message buttons, where core can't check the switch. */
export function moduleOn(app: App, guildId: string): boolean {
  const module = app.registry.modules.find((m) => m.id === 'moderation');
  return !!module && app.dispatcher.moduleEnabled(guildId, module);
}

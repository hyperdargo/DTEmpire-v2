import { ChannelType, PermissionFlagsBits, type GuildBasedChannel, type NonThreadGuildBasedChannel } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { formatDuration, parseDuration } from '../../../core/duration.js';
import { UserError } from '../../../core/errors.js';
import { permissionNames } from '../../../core/permissions.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { auditReason } from '../actions.js';
import { nameOf } from '../embeds.js';
import { LOCKABLE, lockable, lockChannel, missingToLock, unlockChannel } from '../locks.js';
import { NO_REASON, withTarget } from '../members.js';
import { collectMessages, type PurgeKind } from '../purge.js';
import { actionOf, CATEGORY } from './shared.js';

const MAX_SLOWMODE_MS = 6 * 3_600_000;
const NOTICE_MS = 5_000;

/** The dispatcher checked the current channel; a different one needs its own check for both sides. */
function assertChannelAccess(ctx: Ctx, channel: GuildBasedChannel, permissions: readonly bigint[], botOnly: readonly bigint[] = []): void {
  const missing = channel.permissionsFor(ctx.member)?.missing([...permissions]) ?? [];
  if (missing.length) throw new UserError(`You need ${permissionNames(missing)} in that channel.`);
  const me = ctx.guild.members.me;
  const mine = me ? channel.permissionsFor(me)?.missing([...permissions, ...botOnly]) ?? [] : [];
  if (mine.length) throw new UserError(`I need ${permissionNames(mine)} in that channel.`);
}

/** Seconds, or null when the text is not a slowmode length. A bare number means seconds. */
export function parseSlowmode(text: string): number | null {
  const clean = text.trim().toLowerCase();
  if (clean === 'off' || clean === '0' || clean === 'none') return 0;
  const ms = parseDuration(/^\d{1,6}$/.test(clean) ? `${clean}s` : clean);
  return ms !== null && ms <= MAX_SLOWMODE_MS ? Math.floor(ms / 1000) : null;
}

async function slowmode(ctx: Ctx, args: Args): Promise<void> {
  const seconds = parseSlowmode(args.strReq('duration'));
  if (seconds === null) throw new UserError('Give a length up to 6 hours, such as `10s` or `5m`, or `off`.');
  const channel = args.channel('channel') ?? ctx.channel;
  assertChannelAccess(ctx, channel, [PermissionFlagsBits.ViewChannel, channel.isThread() ? PermissionFlagsBits.ManageThreads : PermissionFlagsBits.ManageChannels]);
  if (!('setRateLimitPerUser' in channel)) throw new UserError('That channel does not support slowmode.');
  await channel.setRateLimitPerUser(seconds, auditReason(actionOf(ctx, 'Slowmode changed')));
  await ctx.success(seconds ? `Slowmode in <#${channel.id}> is now ${formatDuration(seconds * 1000)}.` : `Slowmode in <#${channel.id}> is off.`);
}

/** After locking the current channel the bot may be unable to talk in it. A reaction then confirms a prefix command. */
async function confirmLock(ctx: Ctx, text: string): Promise<void> {
  try {
    await ctx.success(text);
  } catch (err) {
    ctx.app.log.debug({ err }, 'could not reply after a lock');
    await ctx.message?.react('🔒').catch(() => undefined);
  }
}

function lockTarget(ctx: Ctx, args: Args): NonThreadGuildBasedChannel {
  const channel = lockable(args.channel('channel') ?? ctx.channel);
  assertChannelAccess(ctx, channel, [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels], [PermissionFlagsBits.ManageRoles]);
  const missing = missingToLock(channel);
  if (missing.length) throw new UserError(`I need ${permissionNames(missing)} in this server to do that.`);
  return channel;
}

async function lock(ctx: Ctx, args: Args): Promise<void> {
  const channel = lockTarget(ctx, args);
  const reason = auditReason(actionOf(ctx, args.str('reason')?.trim() || NO_REASON));
  await withTarget(ctx.guild.id, channel.id, () => lockChannel(ctx.app, channel, ctx.user.id, reason));
  await confirmLock(ctx, `Locked <#${channel.id}>. Roles that are explicitly allowed to write there still can.`);
}

async function unlock(ctx: Ctx, args: Args): Promise<void> {
  const channel = lockTarget(ctx, args);
  const reason = auditReason(actionOf(ctx, args.str('reason')?.trim() || NO_REASON));
  await withTarget(ctx.guild.id, channel.id, () => unlockChannel(ctx.app, channel, reason));
  await ctx.success(`Unlocked <#${channel.id}> and restored its earlier permissions.`);
}

/** `^purge 50 @user` puts the mention in the text option, where it clearly means the user. */
function mentionAsUser(ctx: Ctx, text: string | undefined): string | undefined {
  return ctx.message ? /^<@!?(\d{17,20})>$/.exec(text?.trim() ?? '')?.[1] : undefined;
}

async function cleanup(ctx: Ctx, args: Args): Promise<void> {
  const text = args.str('contains');
  const mentioned = mentionAsUser(ctx, text);
  const userId = args.user('user')?.id ?? mentioned;
  const contains = mentioned ? undefined : text?.trim() || undefined;
  const kind = args.str('filter') as PurgeKind | undefined;
  const count = args.num('count');
  if (count === undefined && !userId && !kind && !contains) throw new UserError('Say how many messages to delete, from 1 to 100, or pick a filter.');
  // `^clear @user` without a number has always meant 10.
  const onlyUser = !!ctx.message && !!userId && !kind && !contains;
  const ids = await collectMessages(ctx.channel, { userId, kind, contains }, count ?? (onlyUser ? 10 : 50), ctx.message?.id);
  if (!ids.length) throw new UserError('No matching messages. I skip pinned messages and anything older than 14 days.');
  await ctx.channel.bulkDelete(ids, true);
  await ctx.app.services.tryGet('logs')?.send(ctx.guild.id, 'moderation', embed('Messages deleted', `${nameOf(ctx.user)} deleted ${ids.length} message(s) in <#${ctx.channel.id}>${userId ? ` from <@${userId}>` : ''}.`));
  const reply = await ctx.success(`Deleted ${ids.length} message${ids.length === 1 ? '' : 's'}.`, true);
  if (ctx.message) {
    await ctx.message.delete().catch(() => undefined);
    setTimeout(() => void reply.delete().catch(() => undefined), NOTICE_MS).unref();
  }
}

const lockOptions: OptionDef[] = [
  { name: 'channel', type: 'channel', description: 'Which channel, this one by default', channelTypes: LOCKABLE },
  { name: 'reason', type: 'string', description: 'Shown in the Discord audit log', maxLength: 400 },
];

export const channelCommands: CommandDef[] = [
  {
    name: 'cleanup', description: 'Delete recent messages, all of them or only some', category: CATEGORY, aliases: ['clean', 'clear', 'purge', 'mod clear'], defer: 'ephemeral', cooldown: 5,
    userPermissions: ['ManageMessages'], botPermissions: ['ViewChannel', 'ManageMessages', 'ReadMessageHistory'],
    options: [
      { name: 'user', type: 'user', description: 'Only messages from this user' },
      { name: 'filter', type: 'string', description: 'Only this kind of message', choices: [{ name: 'From bots', value: 'bots' }, { name: 'With links', value: 'links' }, { name: 'With files', value: 'attachments' }, { name: 'With embeds', value: 'embeds' }] },
      { name: 'count', type: 'integer', description: 'How many to delete, up to 100 (50 when a filter is set)', min: 1, max: 100 },
      { name: 'contains', type: 'string', description: 'Only messages containing this text', maxLength: 200 },
    ],
    execute: cleanup,
  },
  {
    name: 'slowmode', description: 'Limit how often members can write in a channel', category: CATEGORY, userPermissions: ['ManageChannels'], botPermissions: ['ManageChannels'],
    options: [
      { name: 'channel', type: 'channel', description: 'Which channel, this one by default', channelTypes: [...LOCKABLE, ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread] },
      { name: 'duration', type: 'string', description: 'Such as 10s or 5m, up to 6h, or off', required: true, maxLength: 40 },
    ],
    execute: slowmode,
  },
  { name: 'lock', description: 'Stop members from writing in a channel', category: CATEGORY, defer: true, userPermissions: ['ManageChannels'], botPermissions: ['ManageChannels', 'ManageRoles'], options: lockOptions, execute: lock },
  { name: 'unlock', description: 'Undo a lock and restore the earlier permissions', category: CATEGORY, defer: true, userPermissions: ['ManageChannels'], botPermissions: ['ManageChannels', 'ManageRoles'], options: lockOptions, execute: unlock },
];

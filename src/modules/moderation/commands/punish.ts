import { PermissionFlagsBits } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { formatDuration } from '../../../core/duration.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef } from '../../../core/types.js';
import { auditReason, banUser, kickMember, removeTimeout, softbanMember, timeoutMember, unbanUser, type Outcome } from '../actions.js';
import { createCase } from '../cases.js';
import { nameOf } from '../embeds.js';
import { escalate } from '../escalation.js';
import { CODES, hasCode, readReason, requireTarget, resolveTarget, withTarget } from '../members.js';
import { notify } from '../notice.js';
import { MAX_TIMEOUT_MS, settingsFor } from '../settings.js';
import { actionOf, CATEGORY, checkDuration, countForGuard, deleteOption, outcomeText, readDeleteDays, reasonOption, userOption } from './shared.js';

const MINUTE = 60_000;
const YEAR = 365 * 86_400_000;
const DEFAULT_TIMEOUT_MS = 60 * MINUTE;
const dmOn = (ctx: Ctx, bot: boolean): boolean => !bot && settingsFor(ctx.app, ctx.guild.id).dmOnAction;

async function isBanned(ctx: Ctx, userId: string): Promise<boolean> {
  try {
    await ctx.guild.bans.fetch({ user: userId, force: true });
    return true;
  } catch (err) {
    if (hasCode(err, CODES.unknownBan)) return false;
    throw err;
  }
}

async function ban(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  const given = args.duration('duration');
  const durationMs = given === undefined ? undefined : checkDuration(given, MINUTE, 5 * YEAR);
  await withTarget(ctx.guild.id, user.id, async () => {
    const member = await resolveTarget(ctx, user, 'ban');
    if (!member && await isBanned(ctx, user.id)) throw new UserError('That user is already banned.');
    await countForGuard(ctx, 'ban');
    const outcome = await banUser(actionOf(ctx, reason), user, { deleteDays: readDeleteDays(args.str('delete_days'), 0), ...(durationMs !== undefined && { durationMs }) });
    await ctx.success(outcomeText(outcome, `banned ${nameOf(user)}${durationMs === undefined ? '' : ` for ${formatDuration(durationMs)}`}`, dmOn(ctx, user.bot)));
  });
}

async function unban(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  await withTarget(ctx.guild.id, user.id, async () => {
    const outcome = await unbanUser(actionOf(ctx, reason), user.id);
    if (!outcome) throw new UserError('That user is not banned.');
    await ctx.success(outcomeText(outcome, `unbanned ${nameOf(user)}`, false));
  });
}

async function kick(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  await withTarget(ctx.guild.id, user.id, async () => {
    const member = await requireTarget(ctx, user, 'kick');
    await countForGuard(ctx, 'kick');
    const outcome = await kickMember(actionOf(ctx, reason), member);
    await ctx.success(outcomeText(outcome, `kicked ${nameOf(user)}`, dmOn(ctx, user.bot)));
  });
}

async function softban(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  const days = readDeleteDays(args.str('delete_days'), 1);
  await withTarget(ctx.guild.id, user.id, async () => {
    const member = await requireTarget(ctx, user, 'softban');
    await countForGuard(ctx, 'ban');
    const outcome = await softbanMember(actionOf(ctx, reason), member, days);
    const text = outcome.record.type === 'ban' ? `banned ${nameOf(user)}, but Discord refused the unban. Unban them by hand` : `softbanned ${nameOf(user)} and removed ${days} day(s) of messages`;
    await ctx.success(outcomeText(outcome, text, dmOn(ctx, user.bot)));
  });
}

/** Without a length it is one hour, as in v2. A mistyped length must not silently become the reason. */
function timeoutLength(ctx: Ctx, args: Args): number {
  const given = args.duration('duration');
  if (given === undefined && ctx.message && /^\d/.test(args.str('reason') ?? '')) throw new UserError('I can\'t read that length. Write it like `10m`, `2h` or `7d`.');
  return checkDuration(given ?? DEFAULT_TIMEOUT_MS, MINUTE, MAX_TIMEOUT_MS);
}

async function timeout(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const durationMs = timeoutLength(ctx, args);
  const reason = readReason(ctx.app, ctx.guild.id, args);
  await withTarget(ctx.guild.id, user.id, async () => {
    const member = await requireTarget(ctx, user, 'time out');
    if (member.permissions.has(PermissionFlagsBits.Administrator)) throw new UserError('Discord does not allow timeouts for administrators.');
    const outcome = await timeoutMember(actionOf(ctx, reason), member, durationMs);
    await ctx.success(outcomeText(outcome, `timed out ${nameOf(user)} for ${formatDuration(durationMs)}`, dmOn(ctx, user.bot)));
  });
}

async function untimeout(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  await withTarget(ctx.guild.id, user.id, async () => {
    const member = await requireTarget(ctx, user, 'remove the timeout of');
    if (!member.isCommunicationDisabled()) throw new UserError('That member is not timed out.');
    const outcome = await removeTimeout(actionOf(ctx, reason), member);
    await ctx.success(outcomeText(outcome, `removed the timeout of ${nameOf(user)}`, false));
  });
}

async function warn(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const reason = readReason(ctx.app, ctx.guild.id, args);
  if (user.bot) throw new UserError('Bots can\'t be warned.');
  await withTarget(ctx.guild.id, user.id, async () => {
    const { app, guild } = ctx;
    const member = await requireTarget(ctx, user, 'warn');
    const result = await createCase(app, { guildId: guild.id, type: 'warn', userId: user.id, moderatorId: ctx.user.id, reason });
    const outcome: Outcome = { ...result, notified: (await notify(app, guild, user, 'warn', reason)) !== null };
    const text = outcomeText(outcome, `warned ${nameOf(user)}, now at ${outcome.warnings} active warning${outcome.warnings === 1 ? '' : 's'}`, dmOn(ctx, false));
    const extra = await escalate(outcome, { app, guild }, member);
    await ctx.success(extra ? `${text}\n${extra}` : text);
  });
}

async function nickname(ctx: Ctx, args: Args): Promise<void> {
  const user = args.userReq('user');
  const name = args.str('nickname')?.trim() || null;
  const member = await requireTarget(ctx, user, 'rename');
  await member.setNickname(name, auditReason(actionOf(ctx, 'Nickname changed')));
  await ctx.success(name ? `Changed the nickname of ${nameOf(user)}.` : `Reset the nickname of ${nameOf(user)}.`);
}

export const punishCommands: CommandDef[] = [
  {
    name: 'ban', description: 'Ban someone, for good or for a while, even if they already left', category: CATEGORY, aliases: ['mod ban'], defer: true,
    userPermissions: ['BanMembers'], botPermissions: ['BanMembers'],
    options: [userOption('Who to ban, or their ID'), { name: 'duration', type: 'duration', description: 'Lift the ban after this long, such as 7d' }, deleteOption, reasonOption],
    execute: ban,
  },
  { name: 'unban', description: 'Lift a ban', category: CATEGORY, aliases: ['mod unban'], defer: true, userPermissions: ['BanMembers'], botPermissions: ['BanMembers'], options: [userOption('The ID of the banned user'), reasonOption], execute: unban },
  { name: 'kick', description: 'Remove a member from the server', category: CATEGORY, aliases: ['mod kick'], defer: true, userPermissions: ['KickMembers'], botPermissions: ['KickMembers'], options: [userOption('Who to kick'), reasonOption], execute: kick },
  {
    name: 'softban', description: 'Kick a member and delete their recent messages', category: CATEGORY, defer: true,
    userPermissions: ['BanMembers'], botPermissions: ['BanMembers'], options: [userOption('Who to softban'), deleteOption, reasonOption], execute: softban,
  },
  {
    name: 'timeout', description: 'Stop a member from talking for up to 28 days', category: CATEGORY, aliases: ['mute', 'mod mute'], defer: true,
    userPermissions: ['ModerateMembers'], botPermissions: ['ModerateMembers'],
    options: [userOption('Who to time out'), { name: 'duration', type: 'duration', description: 'How long, such as 10m, 2h or 7d. One hour if empty' }, reasonOption],
    execute: timeout,
  },
  {
    name: 'untimeout', description: 'End a member\'s timeout early', category: CATEGORY, aliases: ['unmute', 'mod unmute'], defer: true,
    userPermissions: ['ModerateMembers'], botPermissions: ['ModerateMembers'], options: [userOption('Whose timeout to end'), reasonOption], execute: untimeout,
  },
  { name: 'warn', description: 'Warn a member', category: CATEGORY, aliases: ['mod warn'], defer: true, userPermissions: ['ModerateMembers'], options: [userOption('Who to warn'), reasonOption], execute: warn },
  {
    name: 'nickname', description: 'Change or reset a member\'s nickname', category: CATEGORY, aliases: ['nick'], defer: true,
    userPermissions: ['ManageNicknames'], botPermissions: ['ManageNicknames'],
    options: [userOption('Whose nickname to change'), { name: 'nickname', type: 'string', description: 'Leave empty to reset it', maxLength: 32 }], execute: nickname,
  },
];

import { ChannelType } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { formatDuration } from '../../../core/duration.js';
import { UserError } from '../../../core/errors.js';
import { assertCanPost } from '../../../core/posting.js';
import { safeText } from '../../../core/text.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { paginate } from '../../../ui/interactive.js';
import { decideAppeal, usableChannel } from '../appeals.js';
import { openAppeals } from '../appealStore.js';
import { decisionText } from '../components.js';
import { linePages, timestamp } from '../embeds.js';
import { saveAs } from '../save.js';
import { MAX_TIMEOUT_MS, moderationSettings, settingsFor, type ModerationSettings } from '../settings.js';
import { CATEGORY, checkDuration } from './shared.js';

const save = (ctx: Ctx, patch: Partial<ModerationSettings>) => saveAs(ctx, moderationSettings, patch);
const onOff = (value: boolean): string => (value ? 'on' : 'off');
const toggle = (description: string): OptionDef => ({ name: 'enabled', type: 'boolean', description, required: true });

async function appealsSetup(ctx: Ctx, args: Args): Promise<void> {
  const picked = args.channel('channel');
  const enabled = args.bool('enabled') ?? true;
  if (!enabled) { save(ctx, { appealsEnabled: false }); await ctx.success('Appeals are off.'); return; }
  const channel = picked ?? usableChannel(ctx.guild, settingsFor(ctx.app, ctx.guild.id).appealsChannelId);
  if (!channel) throw new UserError('Pick the staff channel where appeals should be posted.');
  assertCanPost(channel, ctx.member);
  const settings = save(ctx, { appealsEnabled: true, appealsChannelId: channel.id });
  await ctx.success(`Appeals go to <#${channel.id}>. Make sure only staff can see it.${settings.dmOnAction ? '' : '\nThe Appeal button is part of the message to punished members, which is off. Turn it on with `modsettings dm`.'}`);
}

async function appealsList(ctx: Ctx): Promise<void> {
  const appeals = openAppeals(ctx.app, ctx.guild.id);
  if (!appeals.length) return void (await ctx.reply('There are no open appeals.'));
  await paginate(ctx, linePages(`Open appeals: ${appeals.length}`, appeals.map((a) => `**Appeal ${a.id}** · <@${a.userId}> · case #${a.caseNumber} · ${timestamp(a.createdAt)}\n${safeText(a.body, 120)}`)));
}

async function decide(ctx: Ctx, args: Args, accept: boolean): Promise<void> {
  await ctx.success(decisionText(await decideAppeal(ctx.app, ctx.member, args.numReq('id'), accept, args.str('note')?.trim() || undefined)));
}

function settingsView(ctx: Ctx) {
  const s = settingsFor(ctx.app, ctx.guild.id);
  const at = (count: number, extra = '') => (count ? `at ${count} warnings${extra}` : 'off');
  const channel = usableChannel(ctx.guild, s.appealsChannelId);
  const appeals = !s.appealsEnabled ? 'off' : channel ? `<#${channel.id}>` : 'on, but the channel is missing or I can\'t post there';
  return ctx.reply(embed('Moderation settings').addFields(
    { name: 'Message punished members', value: onOff(s.dmOnAction), inline: true },
    { name: 'Reason required', value: onOff(s.requireReason), inline: true },
    { name: 'Warnings expire', value: s.warnExpiryDays ? `after ${s.warnExpiryDays} days` : 'never', inline: true },
    { name: 'Automatic timeout', value: at(s.warnTimeoutAt, `, for ${formatDuration(s.warnTimeoutMinutes * 60_000)}`), inline: true },
    { name: 'Automatic kick', value: at(s.warnKickAt), inline: true },
    { name: 'Automatic ban', value: at(s.warnBanAt), inline: true },
    { name: 'Appeals', value: appeals },
  ));
}

const STEPS: Readonly<Record<string, (warnings: number) => Partial<ModerationSettings>>> = {
  timeout: (warnTimeoutAt) => ({ warnTimeoutAt }),
  kick: (warnKickAt) => ({ warnKickAt }),
  ban: (warnBanAt) => ({ warnBanAt }),
};

async function setEscalation(ctx: Ctx, args: Args): Promise<void> {
  const action = args.strReq('action');
  const step = STEPS[action];
  if (!step) throw new UserError('Pick timeout, kick or ban.');
  const warnings = args.numReq('warnings');
  const duration = action === 'timeout' ? args.duration('duration') : undefined;
  const minutes = duration === undefined ? {} : { warnTimeoutMinutes: Math.floor(checkDuration(duration, 60_000, MAX_TIMEOUT_MS) / 60_000) };
  save(ctx, { ...step(warnings), ...minutes });
  await ctx.success(warnings ? `Members now get a ${action} at ${warnings} active warnings.` : `The automatic ${action} is off.`);
}

const idOption: OptionDef = { name: 'id', type: 'integer', description: 'The appeal number', required: true, min: 1 };
const noteOption: OptionDef = { name: 'note', type: 'string', description: 'A message for the person who appealed', maxLength: 400 };

export const adminCommands: CommandDef[] = [
  {
    name: 'appeals', description: 'Let people appeal bans and timeouts, and review their appeals', category: CATEGORY, userPermissions: ['ModerateMembers'],
    subcommands: [
      {
        name: 'setup', description: 'Choose the staff channel for appeals, or turn appeals off', userPermissions: ['ManageGuild'], execute: appealsSetup,
        options: [{ name: 'channel', type: 'channel', description: 'A staff-only channel', channelTypes: [ChannelType.GuildText] }, { name: 'enabled', type: 'boolean', description: 'Turn appeals on or off' }],
      },
      { name: 'list', description: 'Show open appeals', execute: appealsList },
      { name: 'accept', description: 'Accept an appeal and lift the punishment', defer: true, options: [idOption, noteOption], execute: (ctx, args) => decide(ctx, args, true) },
      { name: 'deny', description: 'Deny an appeal', defer: true, options: [idOption, noteOption], execute: (ctx, args) => decide(ctx, args, false) },
    ],
  },
  {
    name: 'modsettings', description: 'See and change how moderation works here', category: CATEGORY, aliases: ['mod settings'], userPermissions: ['ManageGuild'], defaultSubcommand: 'view',
    subcommands: [
      { name: 'view', description: 'Show the current settings', execute: settingsView },
      { name: 'dm', description: 'Message members when they are punished', options: [toggle('On or off')], execute: async (ctx, args) => { const dmOnAction = args.bool('enabled')!; save(ctx, { dmOnAction }); await ctx.success(`Messages to punished members are ${onOff(dmOnAction)}.`); } },
      { name: 'reason', description: 'Require a reason for every action', options: [toggle('On or off')], execute: async (ctx, args) => { const requireReason = args.bool('enabled')!; save(ctx, { requireReason }); await ctx.success(`Required reasons are ${onOff(requireReason)}.`); } },
      {
        name: 'expiry', description: 'Let warnings expire after some days', options: [{ name: 'days', type: 'integer', description: 'Days, or 0 for never', required: true, min: 0, max: 365 }],
        execute: async (ctx, args) => { const warnExpiryDays = args.numReq('days'); save(ctx, { warnExpiryDays }); await ctx.success(warnExpiryDays ? `Warnings expire after ${warnExpiryDays} days.` : 'Warnings never expire.'); },
      },
      {
        name: 'escalation', description: 'Punish automatically after a number of warnings', execute: setEscalation,
        options: [
          { name: 'action', type: 'string', description: 'What should happen', required: true, choices: [{ name: 'Timeout', value: 'timeout' }, { name: 'Kick', value: 'kick' }, { name: 'Ban', value: 'ban' }] },
          { name: 'warnings', type: 'integer', description: 'Active warnings needed, or 0 to turn it off', required: true, min: 0, max: 50 },
          { name: 'duration', type: 'duration', description: 'Length of the timeout, such as 1h' },
        ],
      },
    ],
  },
];

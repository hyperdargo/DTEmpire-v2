import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import type { Args } from '../../../core/args.js';
import type { Ctx } from '../../../core/context.js';
import { UserError } from '../../../core/errors.js';
import type { CommandDef, OptionDef } from '../../../core/types.js';
import { embed } from '../../../ui/embeds.js';
import { assertTextAllowed } from '../textFilter.js';
import { canDrawCards } from './card.js';
import { buildGreeting, factsFor, greetingProblem } from './deliver.js';
import { leaveSettings, welcomeSettings, type GreetingSettings } from './settings.js';
import type { GreetingKind } from './template.js';

const type = (both: boolean): OptionDef => ({
  name: 'type', description: 'Welcome or leave messages', type: 'string',
  choices: [{ name: 'Welcome', value: 'welcome' }, { name: 'Leave', value: 'leave' }, ...(both ? [{ name: 'Both', value: 'both' }] : [])],
});
const kinds = (args: Args, fallback: string): GreetingKind[] => { const value = args.str('type') ?? fallback; return value === 'both' ? ['welcome', 'leave'] : [value as GreetingKind]; };
const read = (ctx: Ctx, kind: GreetingKind): Readonly<GreetingSettings> => (kind === 'welcome' ? ctx.app.settings.get(ctx.guild.id, welcomeSettings) : ctx.app.settings.get(ctx.guild.id, leaveSettings));
function save(ctx: Ctx, kind: GreetingKind, patch: Partial<GreetingSettings>): void {
  if (kind === 'welcome') ctx.app.settings.update(ctx.guild.id, welcomeSettings, { ...patch }, ctx.user.id);
  else ctx.app.settings.update(ctx.guild.id, leaveSettings, patch, ctx.user.id);
}
const label = (list: readonly GreetingKind[]) => (list.length === 2 ? 'Welcome and leave messages' : list[0] === 'welcome' ? 'Welcome messages' : 'Leave messages');

function setup(ctx: Ctx, args: Args): Promise<unknown> {
  // `^welcome set #channel` has always set both.
  const channel = args.channel('channel') ?? ctx.channel, list = kinds(args, ctx.message ? 'both' : 'welcome');
  if (!channel.permissionsFor(ctx.member)?.has([P.ViewChannel, P.SendMessages])) throw new UserError('You can\'t post in that channel yourself.');
  for (const kind of list) {
    const problem = greetingProblem(ctx.guild, { ...read(ctx, kind), channelId: channel.id });
    if (problem) throw new UserError(`I can't use that channel: ${problem}.`);
  }
  for (const kind of list) save(ctx, kind, { channelId: channel.id });
  return ctx.success(`${label(list)} now go to <#${channel.id}>. Try \`welcome test\` to see one.`);
}

function message(ctx: Ctx, args: Args): Promise<unknown> {
  const [kind] = kinds(args, 'welcome');
  assertTextAllowed(ctx.app, ctx.member, read(ctx, kind!).channelId ?? ctx.channel.id, args.strReq('text'));
  save(ctx, kind!, { message: args.strReq('text') });
  return ctx.success(`${label([kind!])} updated. Try \`welcome test\` to see it.`);
}

function style(ctx: Ctx, args: Args): Promise<unknown> {
  const list = kinds(args, 'welcome');
  const box = args.bool('embed'), card = args.bool('card');
  if (box === undefined && card === undefined) throw new UserError('Choose `embed`, `card` or both.');
  if (card && !canDrawCards()) throw new UserError('Image cards are not available on this bot right now.');
  for (const kind of list) save(ctx, kind, { ...(box !== undefined && { embed: box }), ...(card !== undefined && { card }) });
  return ctx.success(list.map((kind) => { const now = read(ctx, kind); return `${label([kind])}: embed ${now.embed ? 'on' : 'off'}, image card ${now.card ? 'on' : 'off'}.`; }).join('\n'));
}

function dm(ctx: Ctx, args: Args): Promise<unknown> {
  const enabled = args.bool('enabled')!, text = args.str('text');
  assertTextAllowed(ctx.app, ctx.member, ctx.channel.id, text);
  ctx.app.settings.update(ctx.guild.id, welcomeSettings, { dm: enabled, ...(text && { dmMessage: text }) }, ctx.user.id);
  return ctx.success(enabled ? 'New members now also get a direct message.' : 'New members no longer get a direct message.');
}

async function test(ctx: Ctx, args: Args): Promise<void> {
  const [kind] = kinds(args, 'welcome');
  const settings = read(ctx, kind!);
  const preview = await buildGreeting(ctx.app, settings, ctx.member, factsFor(kind!, ctx.member, ctx.user.displayName));
  const problem = greetingProblem(ctx.guild, settings);
  const note = problem ? `-# Preview only: ${problem}.` : `-# Preview. The real one goes to <#${settings.channelId!}>.`;
  await ctx.reply({ content: `${preview.content ?? ''}\n${note}`.slice(-2_000), embeds: preview.embeds as never, files: preview.files, allowedMentions: { parse: [] } });
}

function view(ctx: Ctx): Promise<unknown> {
  const welcome = ctx.app.settings.get(ctx.guild.id, welcomeSettings);
  const describe = (kind: GreetingKind) => {
    const s = read(ctx, kind), problem = s.channelId && greetingProblem(ctx.guild, s);
    return [`Channel: ${s.channelId ? `<#${s.channelId}>` : 'off'}${problem ? ` (not working: ${problem})` : ''}`, `Embed: ${s.embed ? 'on' : 'off'}, image card: ${s.card ? 'on' : 'off'}`, `>>> ${s.message.slice(0, 800) || 'No text'}`].join('\n');
  };
  return ctx.reply(embed('Welcome and leave messages').addFields(
    { name: 'Welcome', value: describe('welcome') }, { name: 'Leave', value: describe('leave') },
    { name: 'Direct message', value: welcome.dm ? `>>> ${welcome.dmMessage.slice(0, 900) || 'No text'}` : 'off' },
    { name: 'Placeholders', value: '`{user}` `{username}` `{server}` `{membercount}` `{inviter}`' },
  ));
}

function disable(ctx: Ctx, args: Args): Promise<unknown> {
  const list = kinds(args, 'both');
  for (const kind of list) save(ctx, kind, { channelId: null });
  if (list.includes('welcome')) ctx.app.settings.update(ctx.guild.id, welcomeSettings, { dm: false }, ctx.user.id);
  return ctx.success(`${label(list)} are off.`);
}

const text = (required: boolean): OptionDef => ({ name: 'text', description: 'Placeholders: {user} {username} {server} {membercount} {inviter}', type: 'string', required, maxLength: 1500 });

export const welcomeCommand: CommandDef = {
  name: 'welcome', description: 'Greet people who join and say goodbye to those who leave', category: 'community', aliases: ['welcomesetup', 'greetings'],
  userPermissions: [P.ManageGuild], defaultSubcommand: 'view',
  subcommands: [
    { name: 'view', description: 'Show the current messages', execute: view },
    { name: 'setup', description: 'Choose the channel', aliases: ['set', 'channel'], execute: setup, options: [type(true), { name: 'channel', description: 'Where to post, default here', type: 'channel', channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement] }] },
    { name: 'message', description: 'Change the text', execute: message, options: [{ ...type(false), required: true }, text(true)] },
    { name: 'style', description: 'Turn the embed and image card on or off', execute: style, options: [{ ...type(true), required: true }, { name: 'embed', description: 'Show the text in an embed', type: 'boolean' }, { name: 'card', description: 'Add an image card', type: 'boolean' }] },
    { name: 'dm', description: 'Also send new members a direct message', execute: dm, options: [{ name: 'enabled', description: 'On or off', type: 'boolean', required: true }, text(false)] },
    { name: 'test', description: 'Preview a message here', aliases: ['preview'], cooldown: 5, defer: true, execute: test, options: [type(false)] },
    { name: 'disable', description: 'Turn the messages off', aliases: ['off'], execute: disable, options: [type(true)] },
  ],
};

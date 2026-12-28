import { ChannelType, type TextChannel } from 'discord.js';
import type { Args } from '../../core/args.js';
import type { Ctx } from '../../core/context.js';
import { formatDuration } from '../../core/duration.js';
import { UserError } from '../../core/errors.js';
import { assertCanPost } from '../../core/posting.js';
import { formatNumber, safeText, truncate } from '../../core/text.js';
import type { CommandDef, OptionDef, SubcommandDef } from '../../core/types.js';
import { embed, warningEmbed } from '../../ui/embeds.js';
import { confirm, paginate } from '../../ui/interactive.js';
import { closeTicket, reopenTicket, requestDelete, transcriptFiles } from './close.js';
import { buildTranscript, storedTranscript } from './collect.js';
import { assertBotCan, everyoneCanSee, LOG_ACCESS, ticketChannel } from './discord.js';
import { addMember, claim, removeMember, rename, unclaim } from './members.js';
import { postPanel, setupTypes } from './panel.js';
import { assertAllowed, staffTypes, type TicketAction } from './policy.js';
import { saveAs } from './save.js';
import { supportSettings, typeSettings, type TypeSettings } from './settings.js';
import { searchTickets, ticketByChannel, ticketByNumber, ticketStats } from './store.js';
import { TICKET_TYPES, TYPE_NAMES, type Ticket, type TicketType } from './types.js';

const typeChoices = TICKET_TYPES.map((value) => ({ name: TYPE_NAMES[value], value }));
const typeOption: OptionDef = { name: 'type', description: 'Ticket type', type: 'string', choices: typeChoices };
const managers = { userPermissions: ['ManageGuild'] } as const;

/** Loads the ticket of this channel and checks the caller against it. */
function here(ctx: Ctx, action: TicketAction): Ticket {
  const ticket = ticketByChannel(ctx.app.db, ctx.guild.id, ctx.channel.id);
  if (!ticket) throw new UserError('Use this inside a ticket channel.');
  assertAllowed(ctx.app, ctx.member, ticket, action);
  return ticket;
}
function assertStaff(ctx: Ctx): TicketType[] {
  const types = staffTypes(ctx.app, ctx.member);
  if (!types.length) throw new UserError('Only the ticket staff team can do that.');
  return types;
}
/** A `^` reply is visible to the whole channel, so private details are slash only. */
function assertPrivateReply(ctx: Ctx, name: string): void {
  if (!ctx.isSlash) throw new UserError(`Use \`/ticket ${name}\` so that only you see the result.`);
}

async function setup(ctx: Ctx, args: Args): Promise<void> {
  const choice = args.str('type') ?? 'support';
  const types = choice === 'all' ? TICKET_TYPES : [choice as TicketType];
  const label = args.str('label'), emoji = args.str('emoji'), welcome = args.str('welcome'), color = args.str('color') as TypeSettings['buttonColor'] | undefined, ping = args.bool('ping_staff');
  // Otherwise a mistyped type would become the button label.
  if (ctx.message && !args.str('type') && (label || emoji || welcome || color)) throw new UserError(`Pick a ticket type first: ${[...TICKET_TYPES, 'all'].join(', ')}.`);
  if (types.length > 1 && (label || emoji || welcome || color)) throw new UserError('Pick one ticket type to change its button or welcome text.');
  const patch: Partial<TypeSettings> = {
    ...(label && { buttonLabel: label }), ...(emoji && { buttonEmoji: emoji }), ...(welcome && { welcome }), ...(color && { buttonColor: color }), ...(ping !== undefined && { pingStaff: ping }),
  };
  await setupTypes(ctx.app, ctx.member, types, { role: args.role('staff_role'), categoryId: args.channel('category')?.id, patch });
  const noRole = types.some((t) => !ctx.app.settings.get(ctx.guild.id, typeSettings[t]).staffRole);
  await ctx.success(`Ready: ${types.map((t) => TYPE_NAMES[t].toLowerCase()).join(', ')}. Post the buttons with \`/ticket panel\`.${noRole ? '\nNo staff role is set, so only people with Manage Channels can handle these tickets.' : ''}`);
}

async function panel(ctx: Ctx, args: Args): Promise<void> {
  const channel = args.channel('channel') ?? ctx.channel;
  if (channel.type !== ChannelType.GuildText) throw new UserError('Pick a normal text channel.');
  assertCanPost(channel, ctx.member);
  await postPanel(ctx.app, ctx.guild, channel as TextChannel, args.str('type') as TicketType | undefined);
  await ctx.success(`Panel posted in <#${channel.id}>.`, true);
}

async function disable(ctx: Ctx, args: Args): Promise<void> {
  const choice = args.str('type') as TicketType | undefined;
  for (const type of choice ? [choice] : TICKET_TYPES) ctx.app.settings.update(ctx.guild.id, typeSettings[type], { enabled: false }, ctx.user.id);
  await ctx.success(`${choice ? TYPE_NAMES[choice] : 'All'} tickets are off. Tickets that are already open keep working.`);
}

async function logs(ctx: Ctx, args: Args): Promise<void> {
  const channel = args.channelReq('channel');
  assertCanPost(channel, ctx.member);
  assertBotCan(ctx.guild, LOG_ACCESS, channel);
  saveAs(ctx.app, ctx.member, supportSettings, { logChannel: channel.id });
  const warning = everyoneCanSee(channel) ? '\nEveryone can see that channel, so everyone could read the transcripts. Make it private.' : '';
  await ctx.success(`Closed tickets are posted in <#${channel.id}>.${warning}`);
}

async function close(ctx: Ctx, args: Args): Promise<void> {
  here(ctx, 'close');
  const reason = args.str('reason') ?? '';
  if (!(await confirm(ctx, warningEmbed('Close this ticket?'), 'Close ticket'))) return;
  // The state may have changed while the question was on screen.
  await closeTicket(ctx.app, ctx.guild, here(ctx, 'close'), ctx.user.id, reason);
}

async function remove(ctx: Ctx, args: Args): Promise<void> {
  const target = args.userReq('user');
  await removeMember(ctx.app, ctx.guild, here(ctx, 'remove'), target.id);
  await ctx.success(`<@${target.id}> can no longer see this ticket.`);
}

async function deleteCommand(ctx: Ctx): Promise<void> {
  here(ctx, 'delete');
  if (!(await confirm(ctx, warningEmbed('Delete this ticket channel? This can\'t be undone. The transcript is kept.'), 'Delete channel'))) return;
  await requestDelete(ctx.app, ctx.guild, here(ctx, 'delete'), ctx.user.id);
}

async function transcript(ctx: Ctx, args: Args): Promise<void> {
  assertPrivateReply(ctx, 'transcript');
  const number = args.num('number');
  const ticket = number === undefined ? ticketByChannel(ctx.app.db, ctx.guild.id, ctx.channel.id) : ticketByNumber(ctx.app.db, ctx.guild.id, number);
  // One answer for "missing" and "not yours", so numbers can't be probed.
  if (!ticket || !staffTypes(ctx.app, ctx.member).includes(ticket.type)) throw new UserError('I found no ticket here that you can read. Use this in a ticket channel or give a ticket number.');
  const channel = ticketChannel(ctx.guild, ticket);
  const data = channel && ticket.status === 'open' ? await buildTranscript(ctx.app, ctx.guild, ticket, channel) : storedTranscript(ctx.app, ticket);
  if (!data) throw new UserError('There is no saved transcript for that ticket.');
  await ctx.reply({ content: `Transcript of ticket ${ticket.number}.`, files: transcriptFiles(data), ephemeral: true });
}

const line = (t: Ticket): string =>
  `**${t.number}** ${TYPE_NAMES[t.type]}, ${t.status === 'open' ? `open in <#${t.channel_id}>` : 'closed'}, ${safeText(t.user_name, 40)}, <t:${Math.floor(t.opened_at / 1000)}:d>${t.close_reason ? `\n${safeText(t.close_reason, 100)}` : ''}`;

async function search(ctx: Ctx, args: Args): Promise<void> {
  const mine = assertStaff(ctx);
  assertPrivateReply(ctx, 'search');
  const type = args.str('type') as TicketType | undefined;
  if (type && !mine.includes(type)) throw new UserError('You are not on the staff team for that ticket type.');
  const found = searchTickets(ctx.app.db, ctx.guild.id, { types: type ? [type] : mine, userId: args.user('user')?.id, status: args.str('status') as 'open' | 'closed' | undefined, text: args.str('text') });
  if (!found.length) { await ctx.reply(embed('Tickets', 'No ticket matches that.')); return; }
  const pages = [];
  for (let i = 0; i < found.length; i += 10) pages.push(embed('Tickets', truncate(found.slice(i, i + 10).map(line).join('\n'), 4000)));
  await paginate(ctx, pages);
}

async function stats(ctx: Ctx): Promise<void> {
  assertStaff(ctx);
  const s = ticketStats(ctx.app.db, ctx.guild.id);
  await ctx.reply(embed('Ticket statistics').addFields(
    { name: 'All time', value: formatNumber(s.total), inline: true },
    { name: 'Open now', value: formatNumber(s.open), inline: true },
    { name: 'Opened this week', value: formatNumber(s.lastWeek), inline: true },
    { name: 'Average time to close', value: s.avgCloseMs === null ? 'No closed tickets' : formatDuration(s.avgCloseMs), inline: true },
    { name: 'By type', value: s.byType.map((t) => `${TYPE_NAMES[t.type]}: ${formatNumber(t.n)}`).join('\n') || 'None yet' },
    { name: 'Closed most', value: s.byCloser.map((c) => `<@${c.userId}>: ${formatNumber(c.n)}`).join('\n') || 'None yet' },
  ));
}

const subcommands: SubcommandDef[] = [
  { name: 'setup', description: 'Turn on a ticket type and choose who handles it', ...managers, defer: true, cooldown: 5, execute: setup, options: [
    { name: 'type', description: 'Ticket type, support if empty', type: 'string', choices: [...typeChoices, { name: 'All types', value: 'all' }] },
    { name: 'staff_role', description: 'Role that can see and manage these tickets', type: 'role' },
    { name: 'category', description: 'Category for new tickets. Created when left out', type: 'channel', channelTypes: [ChannelType.GuildCategory] },
    { name: 'ping_staff', description: 'Ping the staff role on every new ticket', type: 'boolean' },
    { name: 'color', description: 'Button colour', type: 'string', choices: [{ name: 'Blue', value: 'blue' }, { name: 'Grey', value: 'grey' }, { name: 'Green', value: 'green' }, { name: 'Red', value: 'red' }] },
    { name: 'label', description: 'Button label', type: 'string', maxLength: 80 },
    { name: 'emoji', description: 'Button emoji', type: 'string', maxLength: 60 },
    { name: 'welcome', description: 'First message. Placeholders: {user}, {server}, {number}', type: 'string', maxLength: 1500 },
  ] },
  { name: 'panel', description: 'Post the buttons that open a ticket', ...managers, defer: 'ephemeral', cooldown: 5, execute: panel, options: [
    typeOption, { name: 'channel', description: 'Where to post. Default: here', type: 'channel', channelTypes: [ChannelType.GuildText] },
  ] },
  { name: 'disable', description: 'Stop accepting new tickets', ...managers, execute: disable, options: [typeOption] },
  { name: 'logs', description: 'Choose the private channel for closed tickets and transcripts', ...managers, execute: logs, options: [
    { name: 'channel', description: 'Log channel', type: 'channel', required: true, channelTypes: [ChannelType.GuildText] },
  ] },
  { name: 'close', description: 'Close this ticket', cooldown: 5, execute: close, options: [{ name: 'reason', description: 'Why it is closed', type: 'string', maxLength: 400 }] },
  { name: 'reopen', description: 'Reopen this closed ticket', defer: 'ephemeral', cooldown: 5, execute: async (ctx) => {
    await reopenTicket(ctx.app, ctx.guild, here(ctx, 'reopen'), ctx.user.id);
    await ctx.success('Ticket reopened.', true);
  } },
  { name: 'claim', description: 'Take responsibility for this ticket', execute: async (ctx) => {
    await claim(ctx.app, ctx.guild, here(ctx, 'claim'), ctx.member);
    await ctx.success('You claimed this ticket.', true);
  } },
  { name: 'unclaim', description: 'Release this ticket for someone else', execute: async (ctx) => {
    await unclaim(ctx.app, ctx.guild, here(ctx, 'unclaim'));
    await ctx.success('Ticket released.', true);
  } },
  { name: 'add', description: 'Let a member see this ticket', defer: 'ephemeral', execute: async (ctx, args) => {
    const target = await args.memberReq('user');
    await addMember(ctx.app, ctx.guild, here(ctx, 'add'), target);
    await ctx.success(`<@${target.id}> can see this ticket now.`, true);
  }, options: [{ name: 'user', description: 'Member to add', type: 'user', required: true }] },
  { name: 'remove', description: 'Remove an added member from this ticket', defer: true, execute: remove, options: [{ name: 'user', description: 'Member to remove', type: 'user', required: true }] },
  { name: 'rename', description: 'Rename this ticket channel', defer: true, execute: async (ctx, args) => {
    await ctx.success(`Renamed to \`${await rename(ctx.guild, here(ctx, 'rename'), args.strReq('name'))}\`.`);
  }, options: [{ name: 'name', description: 'New channel name', type: 'string', required: true, maxLength: 90 }] },
  { name: 'transcript', description: 'Get a ticket transcript', defer: 'ephemeral', cooldown: 15, execute: transcript, options: [{ name: 'number', description: 'Ticket number. Default: this ticket', type: 'integer', min: 1 }] },
  { name: 'delete', description: 'Delete this ticket channel and keep its transcript', cooldown: 5, execute: deleteCommand },
  { name: 'search', description: 'Find tickets you can manage', defer: 'ephemeral', cooldown: 3, execute: search, options: [
    { name: 'user', description: 'Who opened it', type: 'user' }, typeOption,
    { name: 'status', description: 'Open or closed', type: 'string', choices: [{ name: 'Open', value: 'open' }, { name: 'Closed', value: 'closed' }] },
    { name: 'text', description: 'Words in the name, answers or close reason', type: 'string', maxLength: 100 },
  ] },
  { name: 'stats', description: 'Show ticket numbers for this server', cooldown: 5, execute: stats },
];

export const ticketCommand: CommandDef = { name: 'ticket', description: 'Private tickets between members and staff', category: 'Support', aliases: ['tickets', 'support'], subcommands };

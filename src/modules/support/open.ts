import { ChannelType, DiscordAPIError, EmbedBuilder, type Guild, type GuildMember, type TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { fillTemplate, safeText, truncate } from '../../core/text.js';
import { embed } from '../../ui/embeds.js';
import { assertBotCanOpen, notify, openControls, ticketOverwrites } from './discord.js';
import { supportSettings, typeSettings, type TypeSettings } from './settings.js';
import { activateTicket, dropReservation, markGone, openTicketsOf, reserveTicket } from './store.js';
import { readAnswers, TYPE_NAMES, type Answer, type Ticket, type TicketType } from './types.js';

const CATEGORY_LIMIT = 50;
const MAX_GUILD_CHANNELS = 30013, INVALID_FORM = 50035;
const FULL_CATEGORY = 'The ticket category is full. Ask the staff team to close some tickets, then try again.';

export function assertAccepting(app: App, guildId: string, type: TicketType): Readonly<TypeSettings> {
  const config = app.settings.get(guildId, typeSettings[type]);
  if (!config.enabled) throw new UserError('These tickets are not open right now.');
  return config;
}

/** Frees slots held by tickets whose channel was deleted while the bot was not looking. */
function releaseMissing(app: App, guild: Guild, userId: string): void {
  for (const ticket of openTicketsOf(app.db, guild.id, userId)) {
    if (!guild.channels.cache.has(ticket.channel_id!)) markGone(app.db, ticket.id);
  }
}

function usableCategory(guild: Guild, id: string): string | undefined {
  const category = id ? guild.channels.cache.get(id) : undefined;
  if (category?.type !== ChannelType.GuildCategory) return undefined;
  if (guild.channels.cache.filter((c) => c.parentId === id).size >= CATEGORY_LIMIT) throw new UserError(FULL_CATEGORY);
  return id;
}

function explainCreateFailure(err: unknown): unknown {
  if (!(err instanceof DiscordAPIError)) return err;
  if (err.code === MAX_GUILD_CHANNELS) return new UserError('This server has reached Discord\'s channel limit, so I can\'t open a ticket.');
  if (err.code === INVALID_FORM && /CHANNEL_PARENT_MAX_CHANNELS/.test(JSON.stringify(err.rawError))) return new UserError(FULL_CATEGORY);
  return err;
}

async function createChannel(guild: Guild, ticket: Ticket, parent: string | undefined, staffRole: string | undefined): Promise<TextChannel> {
  try {
    return await guild.channels.create({
      name: `${ticket.type}-${String(ticket.number).padStart(4, '0')}`,
      type: ChannelType.GuildText,
      ...(parent && { parent }),
      topic: `${TYPE_NAMES[ticket.type]} ticket ${ticket.number}`,
      permissionOverwrites: ticketOverwrites(guild, ticket.user_id, staffRole),
      reason: `Ticket ${ticket.number} opened by ${ticket.user_id}`,
    });
  } catch (err) { throw explainCreateFailure(err); }
}

function answerEmbeds(ticket: Ticket): EmbedBuilder[] {
  const answers = readAnswers(ticket).filter((a) => a.answer);
  if (!answers.length) return [];
  return [embed('Answers').addFields(answers.map((a) => ({ name: truncate(safeText(a.question, 100), 256), value: truncate(safeText(a.answer, 900), 1000) })))];
}

async function welcome(app: App, guild: Guild, ticket: Ticket, channel: TextChannel, config: Readonly<TypeSettings>, staffRole: string | undefined): Promise<void> {
  const text = fillTemplate(config.welcome, { user: `<@${ticket.user_id}>`, server: safeText(guild.name, 100), number: ticket.number });
  const ping = config.pingStaff && staffRole ? staffRole : undefined;
  await notify(app, channel, {
    content: `<@${ticket.user_id}>${ping ? ` <@&${ping}>` : ''}`,
    embeds: [embed(`${TYPE_NAMES[ticket.type]} ticket ${ticket.number}`, truncate(text, 4000)), ...answerEmbeds(ticket)],
    components: openControls(),
    allowedMentions: { users: [ticket.user_id], roles: ping ? [ping] : [] },
  });
}

/** Reserves in the database first, then creates the channel; every failure path gives the slot back. */
export async function openTicket(app: App, member: GuildMember, type: TicketType, answers: readonly Answer[]): Promise<TextChannel> {
  const { guild } = member;
  const config = assertAccepting(app, guild.id, type);
  assertBotCanOpen(guild);
  const parent = usableCategory(guild, config.category);
  const staffRole = config.staffRole !== guild.id && guild.roles.cache.has(config.staffRole) ? config.staffRole : undefined;
  releaseMissing(app, guild, member.id);
  const ticket = reserveTicket(app.db, {
    guildId: guild.id, userId: member.id, userName: member.user.username, type, answers,
    limit: app.settings.get(guild.id, supportSettings).maxOpenPerType,
  });
  let channel: TextChannel | undefined;
  try {
    channel = await createChannel(guild, ticket, parent, staffRole);
    if (!activateTicket(app.db, ticket.id, channel.id)) throw new Error('ticket reservation disappeared');
  } catch (err) {
    dropReservation(app.db, ticket.id);
    await channel?.delete('Ticket could not be opened').catch(() => undefined);
    throw err;
  }
  await welcome(app, guild, ticket, channel, config, staffRole);
  await app.services.tryGet('logs')?.send(guild.id, 'ticket', embed(`Ticket ${ticket.number} opened`, `${TYPE_NAMES[type]} ticket by <@${member.id}> in <#${channel.id}>`));
  return channel;
}

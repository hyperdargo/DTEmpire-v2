import { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type ModalSubmitInteraction } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import type { ComponentDef, ComponentInteraction } from '../../core/types.js';
import { successEmbed } from '../../ui/embeds.js';
import { closeTicket, reopenTicket, requestDelete } from './close.js';
import { deleteConfirm } from './discord.js';
import { claim } from './members.js';
import { assertAccepting, openTicket } from './open.js';
import { assertAllowed, type TicketAction } from './policy.js';
import { ticketByChannel } from './store.js';
import { isTicketType, type Answer, type Ticket, type TicketType } from './types.js';

type Click = ButtonInteraction<'cached'>;
type Submit = ModalSubmitInteraction<'cached'>;
const OPTIONAL = /\s*\(optional\)$/i;

function asButton(i: ComponentInteraction): Click {
  if (!i.isButton() || !i.inCachedGuild()) throw new UserError('This button no longer works.');
  return i;
}
function asSubmit(i: ComponentInteraction): Submit {
  if (!i.isModalSubmit() || !i.inCachedGuild()) throw new UserError('This form no longer works.');
  return i;
}
function readType(value: string | undefined): TicketType {
  if (!isTicketType(value)) throw new UserError('This button no longer works.');
  return value;
}

/** The ticket comes from the channel, never from the customId, and rights are checked on every click. */
function ticketHere(app: App, i: Click | Submit, action: TicketAction): Ticket {
  const ticket = i.channelId ? ticketByChannel(app.db, i.guildId, i.channelId) : undefined;
  if (!ticket) throw new UserError('This is not an active ticket.');
  assertAllowed(app, i.member, ticket, action);
  return ticket;
}

const input = (id: string, label: string, style: TextInputStyle, required: boolean, max: number) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max));

export function questionForm(type: TicketType, title: string, questions: readonly string[]): ModalBuilder {
  return new ModalBuilder().setCustomId(`support:form:${type}`).setTitle(title.slice(0, 45))
    .addComponents(...questions.map((q, n) => input(`q${n}`, q, TextInputStyle.Paragraph, !OPTIONAL.test(q), 900)));
}

function readAnswer(i: Submit, field: string): string {
  try { return i.fields.getTextInputValue(field).trim().slice(0, 900); } catch { return ''; }
}

async function open(app: App, i: Click | Submit, type: TicketType, answers: Answer[]): Promise<void> {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const channel = await openTicket(app, i.member, type, answers);
  await i.editReply({ embeds: [successEmbed(`Your ticket is ready: <#${channel.id}>`)] });
}

async function onOpen(app: App, raw: ComponentInteraction, params: string[]): Promise<void> {
  const i = asButton(raw);
  const type = readType(params[0]);
  const { questions, buttonLabel } = assertAccepting(app, i.guildId, type);
  if (questions.length) await i.showModal(questionForm(type, buttonLabel, questions));
  else await open(app, i, type, []);
}

async function onForm(app: App, raw: ComponentInteraction, params: string[]): Promise<void> {
  const i = asSubmit(raw);
  const type = readType(params[0]);
  const { questions } = assertAccepting(app, i.guildId, type);
  await open(app, i, type, questions.map((q, n) => ({ question: q.replace(OPTIONAL, ''), answer: readAnswer(i, `q${n}`) })));
}

async function onClose(app: App, raw: ComponentInteraction): Promise<void> {
  const i = asButton(raw);
  ticketHere(app, i, 'close');
  await i.showModal(new ModalBuilder().setCustomId('support:close-form').setTitle('Close this ticket?')
    .addComponents(input('reason', 'Reason (optional)', TextInputStyle.Short, false, 400)));
}

async function onCloseForm(app: App, raw: ComponentInteraction): Promise<void> {
  const i = asSubmit(raw);
  const ticket = ticketHere(app, i, 'close');
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await closeTicket(app, i.guild, ticket, i.user.id, readAnswer(i, 'reason').slice(0, 400));
  await i.editReply({ embeds: [successEmbed('Ticket closed.')] });
}

/** Defers, then acts, so the check and the action see the same state. */
const staffButton = (action: TicketAction, done: string, run: (app: App, i: Click, ticket: Ticket) => Promise<void>) => async (app: App, raw: ComponentInteraction): Promise<void> => {
  const i = asButton(raw);
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await run(app, i, ticketHere(app, i, action));
  await i.editReply({ embeds: [successEmbed(done)] });
};

export const supportComponents: ComponentDef[] = [
  { id: 'support:open', run: onOpen },
  { id: 'support:form', run: onForm },
  { id: 'support:close', run: onClose },
  { id: 'support:close-form', run: onCloseForm },
  { id: 'support:claim', run: staffButton('claim', 'You claimed this ticket.', (app, i, ticket) => claim(app, i.guild, ticket, i.member)) },
  { id: 'support:reopen', run: staffButton('reopen', 'Ticket reopened.', (app, i, ticket) => reopenTicket(app, i.guild, ticket, i.user.id)) },
  { id: 'support:delete', run: async (app, raw) => {
    const i = asButton(raw);
    ticketHere(app, i, 'delete');
    await i.reply({ ...deleteConfirm(), flags: MessageFlags.Ephemeral });
  } },
  { id: 'support:delete-yes', run: staffButton('delete', 'This channel will be deleted in a moment.', (app, i, ticket) => requestDelete(app, i.guild, ticket, i.user.id)) },
];

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder, type EmbedBuilder, type GuildTextBasedChannel } from 'discord.js';
import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import type { Job } from '../../../core/scheduler.js';
import { safeText, truncate } from '../../../core/text.js';
import type { ComponentInteraction } from '../../../core/types.js';
import { COLORS, embed, successEmbed } from '../../../ui/embeds.js';
import { Debouncer, isPermanent, perApp, textChannel } from '../util.js';
import { readChoices, resultBar } from './logic.js';
import { PollStore, type NewPoll, type Poll, type Tally } from './store.js';

export const pollStore = perApp((app) => new PollStore(app.db));
export const pollRefresh = perApp((app) => new Debouncer(app, 3_000));
export const POLL_JOB = 'engagement.poll-end';
const jobKey = (id: number) => `engagement.poll:${id}`;

type Row = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>;

export function pollEmbed(poll: Poll, { counts, voters }: Tally): EmbedBuilder {
  const best = Math.max(...counts);
  const lines = poll.options.map((option, i) => {
    const won = poll.status === 'closed' && best > 0 && counts[i] === best;
    return `**${i + 1}. ${safeText(option, 80)}**${won ? ' (most votes)' : ''}\n${resultBar(counts[i]!, voters)}`;
  });
  const state = poll.status === 'closed' ? 'This poll is closed.' : poll.endsAt ? `Ends <t:${Math.floor(poll.endsAt / 1000)}:R>.` : 'Open until someone ends it.';
  const rules = [poll.multiple ? 'Pick as many as you like.' : 'Pick one.', poll.anonymous ? 'Votes are anonymous.' : 'Votes can be seen in the results.'].join(' ');
  return embed(truncate(safeText(poll.question, 250), 256), truncate(`${lines.join('\n')}\n\n${poll.status === 'open' ? `${rules}\n` : ''}${state}`, 4096))
    .setColor(poll.status === 'open' ? COLORS.brand : COLORS.neutral)
    .setFooter({ text: `Poll #${poll.id}, ${voters} ${voters === 1 ? 'voter' : 'voters'}` });
}

function pollRows(poll: Poll): Row[] {
  if (poll.status === 'closed') return [];
  if (poll.multiple) {
    const menu = new StringSelectMenuBuilder().setCustomId(`engagement:pollpick:${poll.id}`).setPlaceholder('Choose your answers').setMinValues(0).setMaxValues(poll.options.length)
      .addOptions(poll.options.map((option, i) => ({ label: truncate(`${i + 1}. ${option}`, 100), value: String(i) })));
    return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)];
  }
  const buttons = poll.options.map((_, i) => new ButtonBuilder().setCustomId(`engagement:poll:${poll.id}:${i}`).setLabel(String(i + 1)).setStyle(ButtonStyle.Primary));
  return Array.from({ length: Math.ceil(buttons.length / 5) }, (_, i) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(i * 5, i * 5 + 5)));
}

const pollMessage = (poll: Poll, tally: Tally) => ({ embeds: [pollEmbed(poll, tally)], components: pollRows(poll) });

export async function createPoll(app: App, channel: GuildTextBasedChannel, input: NewPoll): Promise<Poll> {
  const store = pollStore(app);
  const poll = app.db.transaction(() => {
    const id = store.create(input);
    if (input.endsAt) app.scheduler.schedule(POLL_JOB, input.endsAt, { id }, { guildId: input.guildId, key: jobKey(id) });
    return store.get(input.guildId, id)!;
  })();
  try {
    const message = await channel.send(pollMessage(poll, store.tally(poll)));
    store.setMessage(input.guildId, poll.id, message.id);
    return { ...poll, messageId: message.id };
  } catch (err) {
    app.scheduler.cancel(jobKey(poll.id));
    store.remove(input.guildId, poll.id);
    throw err;
  }
}

/** Handles both the buttons (one choice) and the menu (several). */
export async function onVote(app: App, interaction: ComponentInteraction, params: string[]): Promise<void> {
  if (!interaction.inCachedGuild() || !(interaction.isButton() || interaction.isStringSelectMenu())) return;
  const store = pollStore(app);
  const id = Number(params[0]);
  const poll = Number.isSafeInteger(id) ? store.get(interaction.guildId, id) : undefined;
  if (!poll || poll.messageId !== interaction.message.id) throw new UserError('This poll no longer exists.');
  const picked = readChoices(interaction.isButton() ? [params[1] ?? ''] : interaction.values, poll.options.length, poll.multiple);
  if (!picked) throw new UserError('That is not an option in this poll.');
  const current = store.choicesOf(id, interaction.user.id);
  const choices = interaction.isButton() && current.length === 1 && current[0] === picked[0] ? [] : picked;
  if (!store.vote(interaction.guildId, id, interaction.user.id, choices, Date.now())) throw new UserError('This poll is closed.');
  const names = choices.map((i) => `**${safeText(poll.options[i]!, 80)}**`).join(', ');
  await interaction.reply({ embeds: [successEmbed(choices.length ? `You voted for ${names}. Vote again to change it.` : 'Your vote was taken back.')], flags: MessageFlags.Ephemeral });
  pollRefresh(app).run(`poll:${id}`, () => refreshPoll(app, poll.guildId, id));
}

/** Redraws the poll. Throws only when Discord may be down; a deleted message is ignored. */
export async function refreshPoll(app: App, guildId: string, id: number): Promise<void> {
  const store = pollStore(app);
  const poll = store.get(guildId, id);
  const guild = app.client.guilds.cache.get(guildId);
  const channel = poll && guild ? textChannel(guild, poll.channelId) : undefined;
  if (!poll?.messageId || !channel) return;
  try { await channel.messages.edit(poll.messageId, pollMessage(poll, store.tally(poll))); } catch (err) {
    if (!isPermanent(err)) throw err;
    app.log.debug({ err, poll: id }, 'could not update poll message');
  }
}

export async function closePoll(app: App, guildId: string, id: number): Promise<boolean> {
  if (!pollStore(app).close(guildId, id, Date.now())) return false;
  app.scheduler.cancel(jobKey(id));
  await refreshPoll(app, guildId, id);
  return true;
}

/** Closing and redrawing are both repeatable, so a retry after a crash just finishes the job. */
export async function pollJob(app: App, job: Job): Promise<void> {
  const { id } = job.payload as { id: number };
  if (!job.guildId) return;
  pollStore(app).close(job.guildId, id, Date.now());
  await refreshPoll(app, job.guildId, id);
}

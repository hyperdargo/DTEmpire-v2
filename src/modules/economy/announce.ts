import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, DiscordAPIError, MessageFlags, PermissionFlagsBits, type Guild, type GuildBasedChannel, type GuildTextBasedChannel, type MessageCreateOptions } from 'discord.js';
import type { App } from '../../core/app.js';
import { isOutage, OutageError, UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import type { Job } from '../../core/scheduler.js';
import { safeText } from '../../core/text.js';
import { TtlMap } from '../../core/ttlMap.js';
import type { ComponentInteraction } from '../../core/types.js';
import { COLORS, embed, successEmbed } from '../../ui/embeds.js';
import { replyError } from '../../core/dispatcher.js';
import { HOUR } from './catalog.js';
import { drawLottery, type DrawResult } from './lottery.js';
import { ecoOf, economyEnabled, moneyOf, settingsOf } from './runtime.js';
import { attachMessage, cancelDraw, closeDraw, entryCount, getDraw, joinDraw, openDraw, shuffledEntrants, type TaxDraw } from './tax.js';

const NEEDED = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
export const ANNOUNCE_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

/** Finds a saved channel and says exactly what is wrong when it can't be used. */
export function usableChannel(guild: Guild, id: string | null): GuildTextBasedChannel {
  if (!id) throw new UserError('No channel is set for this yet.');
  const channel: GuildBasedChannel | undefined = guild.channels.cache.get(id);
  if (!channel?.isTextBased()) throw new UserError('The saved channel no longer exists. Set a new one.');
  const missing = guild.members.me?.permissionsIn(channel).missing(NEEDED) ?? [];
  if (missing.length) throw new UserError(`I need ${permissionNames(missing)} in <#${id}>.`);
  return channel;
}

/** For results of timed work: a missing channel or permission is logged, never retried. */
async function post(app: App, guildId: string, channelId: string | null, payload: MessageCreateOptions): Promise<boolean> {
  const guild = app.client.guilds.cache.get(guildId);
  if (!guild || !channelId) return false;
  try {
    await usableChannel(guild, channelId).send(payload);
    return true;
  } catch (err) {
    app.log.warn({ err, guild: guildId }, 'economy announcement not delivered');
    return false;
  }
}

export function runDraw(app: App, guildId: string, round?: number): DrawResult | undefined {
  const { gambling, fullTaxes } = settingsOf(app, guildId);
  const auto = gambling && economyEnabled(app, guildId) && app.client.guilds.cache.has(guildId);
  return drawLottery(ecoOf(app), guildId, { taxed: fullTaxes, auto, ...(round !== undefined && { round }) });
}

export function lotteryEmbed(app: App, guildId: string, result: DrawResult) {
  const money = moneyOf(app, guildId);
  const view = embed('Lottery draw').addFields({ name: 'Winning number', value: `#${result.number}`, inline: true }, { name: 'Jackpot', value: money(result.pot), inline: true });
  if (!result.winnerId) return view.setDescription('Nobody had that number. The jackpot rolls over to the next round.');
  const tax = result.tax ? ` after ${money(result.tax)} tax` : '';
  return view.setColor(COLORS.success).setDescription(`<@${result.winnerId}> wins ${money(result.paid - result.tax)}${tax}.`);
}

export async function announceLottery(app: App, guildId: string, result: DrawResult): Promise<void> {
  const view = lotteryEmbed(app, guildId, result);
  await post(app, guildId, settingsOf(app, guildId).lotteryChannelId, { embeds: [view], ...(result.winnerId && { content: `<@${result.winnerId}>` }) });
  if (!result.winnerId) return;
  const guild = app.client.guilds.cache.get(guildId);
  const user = await app.client.users.fetch(result.winnerId).catch(() => undefined);
  await user?.send({ content: `You won the lottery in ${safeText(guild?.name ?? 'your server')}.`, embeds: [view] }).catch(() => undefined);
}

export async function lotteryJob(app: App, job: Job): Promise<void> {
  if (!job.guildId) return;
  const result = runDraw(app, job.guildId, (job.payload as { round: number }).round);
  if (result) await announceLottery(app, job.guildId, result);
}

function drawMessage(app: App, draw: TaxDraw, ended = false) {
  const ends = `<t:${Math.floor(draw.ends_at / 1000)}:R>`;
  const view = embed('Tax giveaway', ended ? `This giveaway ended ${ends}.` : `Press the button to enter. One person wins everything.\nEnds ${ends}.`)
    .addFields({ name: 'Prize', value: moneyOf(app, draw.guild_id)(draw.prize), inline: true });
  const button = new ButtonBuilder().setCustomId(`economy:taxjoin:${draw.id}`).setLabel('Enter').setStyle(ButtonStyle.Primary).setDisabled(ended);
  return { embeds: [view], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)] };
}

/** Starts the pending giveaway. If the message can't be posted the prize goes back to pending. */
export async function startTaxDraw(app: App, guild: Guild): Promise<TaxDraw> {
  const eco = ecoOf(app);
  const { taxChannelId, taxDrawSeconds } = settingsOf(app, guild.id);
  const channel = usableChannel(guild, taxChannelId);
  const draw = openDraw(eco, guild.id, channel.id, taxDrawSeconds * 1_000);
  try {
    const message = await channel.send(drawMessage(app, draw));
    attachMessage(eco, draw.id, message.id);
  } catch (err) {
    cancelDraw(eco, draw.id);
    throw err;
  }
  return draw;
}

export async function joinTaxDraw(app: App, interaction: ComponentInteraction, params: string[]): Promise<void> {
  const id = Number(params[0]);
  if (!interaction.guildId || !Number.isSafeInteger(id)) return replyError(interaction, 'This giveaway has ended.');
  const eco = ecoOf(app);
  const added = joinDraw(eco, id, { guildId: interaction.guildId, userId: interaction.user.id });
  await interaction.reply({ embeds: [successEmbed(`${added ? 'You are in.' : 'You already entered.'} Entries: ${entryCount(eco, id)}.`)], flags: MessageFlags.Ephemeral });
}

export async function taxDrawJob(app: App, job: Job): Promise<void> {
  const eco = ecoOf(app);
  const { id } = job.payload as { id: number };
  const draw = getDraw(eco, id);
  if (draw?.status !== 'open') return;
  const entered = entryCount(eco, id) > 0;
  const result = closeDraw(eco, id, await pickWinner(app, draw));
  if (!result) return;
  const winner = getDraw(eco, id)?.winner_id;
  const view = winner
    ? embed('Tax giveaway ended', `<@${winner}> wins ${moneyOf(app, draw.guild_id)(result.paid)}.`).setColor(COLORS.success)
    : embed('Tax giveaway ended', `${entered ? 'Everyone who entered has left the server.' : 'Nobody entered.'} The prize goes back into the tax pool.`);
  await closeEntry(app, draw);
  await post(app, draw.guild_id, draw.channel_id, { embeds: [view], ...(winner && { content: `<@${winner}>` }) });
}

/** Turns the Enter button off. The result is already saved, so a missing message changes nothing. */
async function closeEntry(app: App, draw: TaxDraw): Promise<void> {
  const channel = app.client.guilds.cache.get(draw.guild_id)?.channels.cache.get(draw.channel_id);
  if (!draw.message_id || !channel?.isTextBased()) return;
  try { await channel.messages.edit(draw.message_id, drawMessage(app, draw, true)); } catch (err) {
    app.log.debug({ err, guild: draw.guild_id }, 'could not close the tax giveaway message');
  }
}

/** Only a clear answer from Discord means that someone left; anything else is tried again later. */
async function stillHere(guild: Guild, userId: string): Promise<boolean> {
  try { await guild.members.fetch(userId); return true; } catch (err) {
    if (err instanceof DiscordAPIError && !isOutage(err)) return false;
    throw err;
  }
}

async function pickWinner(app: App, draw: TaxDraw): Promise<string | null> {
  const guild = app.client.guilds.cache.get(draw.guild_id);
  if (!guild) return null;
  if (guild.available === false) throw new OutageError('Guild is unavailable');
  for (const userId of shuffledEntrants(ecoOf(app), draw.id)) {
    if (await stillHere(guild, userId)) return userId;
  }
  return null;
}

const failedStarts = new WeakMap<App, TtlMap<string, true>>();

/** Starts waiting giveaways where the server asked for that. A failure pauses that server for an hour. */
export async function autoStartDraws(app: App): Promise<void> {
  const failed = failedStarts.get(app) ?? new TtlMap<string, true>(HOUR);
  failedStarts.set(app, failed);
  const rows = app.db.prepare(`
    SELECT guild_id FROM economy_tax_pools p WHERE pending > 0
    AND NOT EXISTS (SELECT 1 FROM economy_tax_draws d WHERE d.guild_id = p.guild_id AND d.status = 'open')`).all() as { guild_id: string }[];
  for (const { guild_id: guildId } of rows) {
    const guild = app.client.guilds.cache.get(guildId);
    const { taxAutoStart, taxChannelId } = settingsOf(app, guildId);
    if (!guild || !taxAutoStart || !taxChannelId || failed.has(guildId) || !economyEnabled(app, guildId)) continue;
    try { await startTaxDraw(app, guild); } catch (err) {
      failed.set(guildId, true);
      app.log.warn({ err, guild: guildId }, 'tax giveaway could not start');
    }
  }
}

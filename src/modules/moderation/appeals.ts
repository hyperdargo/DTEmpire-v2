import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, type EmbedBuilder, type Guild, type GuildMember, type GuildTextBasedChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { assertCanModerate } from '../../core/permissions.js';
import type { CaseRecord } from '../../core/services.js';
import { safeText } from '../../core/text.js';
import { COLORS, embed } from '../../ui/embeds.js';
import { removeTimeout, unbanUser, type Action } from './actions.js';
import { claimAppeal, discardAppeal, finishAppeal, getAppeal, openAppeal, appealBlock, releaseAppeal, setAppealMessage, type Appeal, type AppealBlock } from './appealStore.js';
import { activePunishment, getCase } from './cases.js';
import { CASE_LABELS, timestamp } from './embeds.js';
import { fetchMember, requireBotGuildPermission, requireGuildPermission } from './members.js';
import { appealsOpen } from './notice.js';
import { moduleOn, settingsFor } from './settings.js';

export type AppealType = 'ban' | 'timeout';
export type Decision = 'accepted' | 'denied' | 'closed';
const REVIEW_PERMISSION = { ban: PermissionFlagsBits.BanMembers, timeout: PermissionFlagsBits.ModerateMembers } as const;
const POST_PERMISSIONS = ['ViewChannel', 'SendMessages', 'EmbedLinks'] as const;

/** The channel, if it still exists and the bot can post there. */
export function usableChannel(guild: Guild, channelId: string | null): GuildTextBasedChannel | null {
  const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
  const me = guild.members.me;
  return channel?.isTextBased() && me && channel.permissionsFor(me)?.has([...POST_PERMISSIONS]) ? channel : null;
}

function blockText(block: AppealBlock): string {
  return block.reason === 'open' ? 'You already have an open appeal. Staff will review it.' : `You can appeal again ${timestamp(block.until)}.`;
}
const cooldownMs = (app: App, guildId: string): number => settingsFor(app, guildId).appealCooldownHours * 3_600_000;

/** The guild id and type come from a button, so everything is looked up again for the person clicking. */
export function checkAppeal(app: App, guildId: string, userId: string, type: string): { guild: Guild; punishment: CaseRecord } {
  const guild = /^\d{17,20}$/.test(guildId) ? app.client.guilds.cache.get(guildId) : undefined;
  if (!guild) throw new UserError('I am no longer in that server, so I can\'t pass on an appeal.');
  if (!appealsOpen(app, guildId) || !moduleOn(app, guildId)) throw new UserError('That server does not accept appeals right now.');
  const punishment = type === 'ban' || type === 'timeout' ? activePunishment(app, guildId, userId, type) : undefined;
  if (!punishment) throw new UserError('You have no active punishment there to appeal.');
  const block = appealBlock(app, guildId, userId, punishment.number, cooldownMs(app, guildId));
  if (block) throw new UserError(blockText(block));
  return { guild, punishment };
}

function appealEmbed(appeal: Appeal, punishment: CaseRecord | undefined): EmbedBuilder {
  return embed(`Appeal ${appeal.id}`, safeText(appeal.body, 1000))
    .addFields(
      { name: 'Member', value: `<@${appeal.userId}> (\`${appeal.userId}\`)`, inline: true },
      { name: 'Case', value: punishment ? `#${punishment.number} ${CASE_LABELS[punishment.type]}` : `#${appeal.caseNumber}`, inline: true },
      { name: 'Original reason', value: punishment ? safeText(punishment.reason, 300) : 'The case was deleted.' },
    ).setTimestamp(appeal.createdAt);
}
const reviewButtons = (id: number) => new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder().setCustomId(`moderation:appealaccept:${id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId(`moderation:appealdeny:${id}`).setLabel('Deny').setStyle(ButtonStyle.Danger),
);

export async function submitAppeal(app: App, guildId: string, userId: string, type: string, text: string): Promise<void> {
  const body = text.trim().slice(0, 1000);
  if (!body) throw new UserError('Write a few words about why this should be lifted.');
  const { guild, punishment } = checkAppeal(app, guildId, userId, type);
  const channel = usableChannel(guild, settingsFor(app, guildId).appealsChannelId);
  if (!channel) throw new UserError('That server\'s appeals channel is not available. Try again later.');
  const opened = openAppeal(app, { guildId, userId, caseNumber: punishment.number, body }, cooldownMs(app, guildId));
  if ('reason' in opened) throw new UserError(blockText(opened));
  try {
    const appeal = getAppeal(app, guildId, opened.id)!;
    const message = await channel.send({ embeds: [appealEmbed(appeal, punishment)], components: [reviewButtons(opened.id)], allowedMentions: { parse: [] } });
    setAppealMessage(app, guildId, opened.id, channel.id, message.id);
  } catch (err) {
    discardAppeal(app, guildId, opened.id);
    app.log.warn({ err, guild: guildId }, 'could not post an appeal');
    throw new UserError('I could not deliver your appeal. Try again later.');
  }
}

/** Replaces the buttons on the staff message with the outcome. Best effort: the message may be gone. */
async function showOutcome(app: App, guild: Guild, appeal: Appeal, status: Decision, reviewerId: string | null): Promise<void> {
  const channel = appeal.channelId ? guild.channels.cache.get(appeal.channelId) : undefined;
  if (!channel?.isTextBased() || !appeal.messageId) return;
  const outcome = status === 'closed' ? 'Closed, the punishment had already ended' : `${status === 'accepted' ? 'Accepted' : 'Denied'}${reviewerId ? ` by <@${reviewerId}>` : ''}`;
  const view = appealEmbed(appeal, getCase(app, guild.id, appeal.caseNumber)).setColor(status === 'accepted' ? COLORS.success : COLORS.neutral).addFields({ name: 'Outcome', value: outcome });
  await channel.messages.edit(appeal.messageId, { embeds: [view], components: [] }).catch((err: unknown) => app.log.debug({ err }, 'could not update an appeal message'));
}

async function tellUser(app: App, guild: Guild, userId: string, accepted: boolean, note: string | undefined): Promise<void> {
  const extra = note ? `\n**Note from staff:** ${safeText(note, 500)}` : '';
  const text = accepted ? `Your appeal in **${safeText(guild.name, 100)}** was accepted and the punishment was lifted.` : `Your appeal in **${safeText(guild.name, 100)}** was denied.`;
  await app.client.users.send(userId, { embeds: [embed(undefined, text + extra)] }).catch((err: unknown) => app.log.debug({ err }, 'could not tell a user about their appeal'));
}

async function checkReviewer(guild: Guild, reviewer: GuildMember, appeal: Appeal, type: AppealType): Promise<GuildMember | null> {
  requireGuildPermission(reviewer, REVIEW_PERMISSION[type]);
  if (reviewer.id === appeal.userId) throw new UserError('You can\'t review your own appeal.');
  const target = type === 'timeout' ? await fetchMember(guild, appeal.userId) : null;
  if (target) assertCanModerate(reviewer, target, 'lift the timeout of');
  return target;
}

async function undo(action: Action, punishment: CaseRecord, target: GuildMember | null): Promise<void> {
  if (punishment.type === 'ban') {
    requireBotGuildPermission(action.guild, PermissionFlagsBits.BanMembers);
    await unbanUser(action, punishment.userId);
    return;
  }
  requireBotGuildPermission(action.guild, PermissionFlagsBits.ModerateMembers);
  if (!target) throw new UserError('They are not in this server, so I can\'t lift the timeout. Deny the appeal or wait until they return.');
  await removeTimeout(action, target);
}

/** Decides an appeal once. Throws a UserError when the reviewer may not, or someone else was faster. */
export async function decideAppeal(app: App, reviewer: GuildMember, id: number, accept: boolean, note?: string): Promise<Decision> {
  const { guild } = reviewer;
  const appeal = Number.isSafeInteger(id) ? getAppeal(app, guild.id, id) : undefined;
  if (!appeal) throw new UserError('That appeal does not exist in this server.');
  const punishment = getCase(app, guild.id, appeal.caseNumber);
  const type: AppealType = punishment?.type === 'timeout' ? 'timeout' : 'ban';
  const target = await checkReviewer(guild, reviewer, appeal, type);
  if (!claimAppeal(app, guild.id, id, reviewer.id)) {
    const latest = getAppeal(app, guild.id, id);
    if (latest && latest.status !== 'processing' && latest.status !== 'open') await showOutcome(app, guild, latest, latest.status, latest.reviewerId);
    throw new UserError('That appeal was already handled.');
  }
  let status: Decision = accept ? 'accepted' : 'denied';
  try {
    if (accept) {
      const current = getCase(app, guild.id, appeal.caseNumber);
      if (!current?.active) status = 'closed';
      else await undo({ app, guild, actor: { id: reviewer.id, username: reviewer.user.username }, reason: `Appeal accepted (case #${current.number})` }, current, target);
    }
  } catch (err) {
    releaseAppeal(app, guild.id, id);
    throw err;
  }
  finishAppeal(app, guild.id, id, status);
  await showOutcome(app, guild, appeal, status, reviewer.id);
  if (status !== 'closed') await tellUser(app, guild, appeal.userId, accept, note);
  return status;
}

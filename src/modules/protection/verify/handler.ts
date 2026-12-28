import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle, type Guild, type GuildMember, type GuildTextBasedChannel, type Message, type Role } from 'discord.js';
import type { App } from '../../../core/app.js';
import { formatDuration } from '../../../core/duration.js';
import { UserError } from '../../../core/errors.js';
import { isPrivilegedRole } from '../../../core/permissions.js';
import type { ComponentInteraction } from '../../../core/types.js';
import { embed, successEmbed } from '../../../ui/embeds.js';
import { botCanManageRole } from '../guards.js';
import { verificationSettings, type VerificationSettings } from '../settings.js';
import { stateOf } from '../state.js';
import { answerChallenge, issueChallenge } from './challenge.js';
import { drawCode } from './image.js';

const buttons = (id: string, label: string) => new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Primary));
const STAFF = 'Please tell a server manager.';

/** The caller has checked the channel with `assertCanPost`. */
export async function postPanel(channel: GuildTextBasedChannel, s: Readonly<VerificationSettings>): Promise<Message> {
  return channel.send({ embeds: [embed('Verification', s.message || 'Press the button below to get access to the server.')], components: [buttons('protection:verify', 'Verify')] });
}

/** Checked on every click: the role may have changed since it was set up. */
export function usableRole(guild: Guild, roleId: string): Role {
  const role = roleId ? guild.roles.cache.get(roleId) : undefined;
  if (!role) throw new UserError(`The verification role is not set or was deleted. ${STAFF}`);
  if (isPrivilegedRole(role)) throw new UserError(`The verification role has moderation powers, so I won't give it out. ${STAFF}`);
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) throw new UserError(`I need the **Manage Roles** permission to verify you. ${STAFF}`);
  if (!botCanManageRole(guild, role)) throw new UserError(`I can't give the verification role, because it is above mine or managed by an integration. ${STAFF}`);
  return role;
}

interface Click { member: GuildMember; settings: Readonly<VerificationSettings>; role: Role }
function context(app: App, interaction: ComponentInteraction): Click {
  if (!interaction.inCachedGuild()) throw new UserError('Use this in a server.');
  const settings = app.settings.get(interaction.guildId, verificationSettings);
  if (!settings.enabled) throw new UserError('Verification is turned off in this server.');
  const role = usableRole(interaction.guild, settings.roleId);
  if (interaction.member.roles.cache.has(role.id)) throw new UserError('You are already verified.');
  return { member: interaction.member, settings, role };
}

async function grant(interaction: ComponentInteraction, { member, role }: Click): Promise<void> {
  if (!interaction.deferred) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await member.roles.add(role, 'Passed verification');
  await interaction.editReply({ embeds: [successEmbed('You are verified. Welcome!')] });
}

export async function onVerifyClick(app: App, interaction: ComponentInteraction): Promise<void> {
  const click = context(app, interaction);
  if (click.settings.mode === 'button') return grant(interaction, click);
  await sendCode(app, interaction, click);
}

async function sendCode(app: App, interaction: ComponentInteraction, { member, settings }: Click): Promise<void> {
  const who = { guildId: member.guild.id, userId: member.id };
  const now = Date.now();
  const wait = stateOf(app).newCodes.take(`${who.guildId}:${who.userId}`);
  if (wait) throw new UserError(`You asked for too many codes. Try again in ${formatDuration(wait)}.`);
  const issued = issueChallenge(app.db, who, settings.expiryMinutes * 60_000, now);
  if ('lockedUntil' in issued) throw new UserError(`Too many wrong answers. Try again in ${formatDuration(issued.lockedUntil - now)}.`);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const file = new AttachmentBuilder(await drawCode(issued.code), { name: 'code.png', description: 'Verification code' });
  await interaction.editReply({
    embeds: [embed('Type the code', `Press **Enter code** and type the 6 characters from the image. It works for ${settings.expiryMinutes} minutes.\nCan't read it? Press **Verify** again for a new one, or ask a moderator.`).setImage('attachment://code.png')],
    files: [file], components: [buttons('protection:answer', 'Enter code')],
  });
}

export async function onAnswerClick(app: App, interaction: ComponentInteraction): Promise<void> {
  context(app, interaction);
  if (!interaction.isButton()) return;
  const input = new TextInputBuilder().setCustomId('code').setLabel('Code from the image').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(20).setRequired(true);
  await interaction.showModal(new ModalBuilder().setCustomId('protection:code').setTitle('Verification').addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)));
}

export async function onCodeSubmit(app: App, interaction: ComponentInteraction): Promise<void> {
  const click = context(app, interaction);
  if (!interaction.isModalSubmit()) return;
  const { member, settings } = click;
  const now = Date.now();
  const answer = answerChallenge(app.db, { guildId: member.guild.id, userId: member.id }, interaction.fields.getTextInputValue('code'), settings.attempts, now);
  switch (answer.result) {
    case 'correct': return grant(interaction, click);
    case 'wrong': throw new UserError(`That is not the code. ${answer.left} ${answer.left === 1 ? 'try' : 'tries'} left.`);
    case 'locked': throw new UserError(`Too many wrong answers. Try again in ${formatDuration(answer.until - now)}.`);
    default: throw new UserError('That code is no longer valid. Press **Verify** again for a new one.');
  }
}

import { ActionRowBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits as P, TextInputBuilder, TextInputStyle, type VoiceBasedChannel } from 'discord.js';
import type { App } from '../../../core/app.js';
import { UserError } from '../../../core/errors.js';
import type { ComponentDef, ComponentInteraction } from '../../../core/types.js';
import { successEmbed } from '../../../ui/embeds.js';
import { stateOf } from '../state.js';
import { assertTextAllowed } from '../textFilter.js';
import { cleanRoomName, containsBlocked, isRoomAction, roomDenial, type RoomAction } from './logic.js';
import { memberPicker } from './panel.js';
import { missingRoomPermissions, occupants, overwritesNow } from './service.js';
import { changeOwner, roomByChannel, saveFlags, type Room } from './store.js';

interface Access { room: Room; channel: VoiceBasedChannel; people: string[] }

/** The only way to a room: looks it up from the channel and checks ownership as it is right now. */
export function authorize(app: App, interaction: Pick<ComponentInteraction, 'channelId' | 'guildId' | 'user' | 'guild'>, action: RoomAction): Access {
  const guild = interaction.guild!, channelId = interaction.channelId ?? '';
  const room = roomByChannel(app.db, guild.id, channelId), { people } = occupants(guild, channelId);
  const denial = roomDenial(room, action, interaction.user.id, new Set(people));
  if (denial) throw new UserError(denial);
  const channel = guild.channels.cache.get(channelId), problem = missingRoomPermissions(guild);
  if (!channel?.isVoiceBased()) throw new UserError('This room no longer exists.');
  if (problem) throw new UserError(problem);
  return { room: room!, channel, people };
}

const applyAccess = (channel: VoiceBasedChannel, room: Room, blocked: readonly string[] = []) => channel.permissionOverwrites.set(overwritesNow(channel, room, blocked), 'Personal room settings');
const done = (interaction: ComponentInteraction, text: string) => (interaction.deferred || interaction.replied
  ? interaction.editReply({ embeds: [successEmbed(text)], components: [] }) : interaction.reply({ embeds: [successEmbed(text)], flags: MessageFlags.Ephemeral }));

function modal(action: 'rename' | 'limit', channel: VoiceBasedChannel): ModalBuilder {
  const input = action === 'rename'
    ? new TextInputBuilder().setCustomId('value').setLabel('New name').setMaxLength(100).setValue(channel.name.slice(0, 100))
    : new TextInputBuilder().setCustomId('value').setLabel('How many people, 0 to 99 (0 = no limit)').setMaxLength(2).setValue(String(channel.userLimit));
  return new ModalBuilder().setCustomId(`community:roommodal:${action}`).setTitle(action === 'rename' ? 'Rename room' : 'User limit')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input.setStyle(TextInputStyle.Short).setRequired(true)));
}

async function toggle(app: App, interaction: ComponentInteraction, access: Access, flag: 'locked' | 'hidden'): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const next = { ...access.room, [flag]: !access.room[flag] };
  await applyAccess(access.channel, next);
  saveFlags(app.db, next);
  const text = flag === 'locked' ? (next.locked ? 'The room is locked. Nobody new can join.' : 'The room is open again.') : (next.hidden ? 'The room is hidden.' : 'The room is visible again.');
  await done(interaction, text);
}

async function giveTo(app: App, interaction: ComponentInteraction, access: Access, userId: string): Promise<void> {
  if (!changeOwner(app.db, access.room, userId)) throw new UserError('The owner just changed. Try again.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await applyAccess(access.channel, { ...access.room, ownerId: userId });
  await access.channel.send({ content: `<@${userId}> now owns this room.`, allowedMentions: { parse: [] } }).catch(() => undefined);
  await done(interaction, 'The room has a new owner.');
}

async function pick(interaction: ComponentInteraction, access: Access, action: 'kick' | 'transfer'): Promise<void> {
  const others = access.people.filter((id) => id !== access.room.ownerId).map((id) => ({ id, name: interaction.guild!.members.cache.get(id)?.displayName ?? id }));
  if (!others.length) throw new UserError('Nobody else is in the room.');
  await interaction.reply({ components: [memberPicker(action, others)], flags: MessageFlags.Ephemeral });
}

/** Blocks and disconnects. Staff who manage this channel or move members can't be removed by a room owner. */
async function kick(interaction: ComponentInteraction, access: Access, userId: string): Promise<void> {
  const member = await interaction.guild!.members.fetch(userId).catch(() => null);
  if (!member) throw new UserError('That person is no longer here.');
  if (member.id === interaction.guild!.ownerId || member.permissions.any([P.Administrator, P.ManageChannels, P.MoveMembers])) throw new UserError('You can\'t remove server staff from a room.');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await applyAccess(access.channel, access.room, [userId]);
  if (member.voice.channelId === access.channel.id) await member.voice.disconnect('Removed by the room owner');
  await done(interaction, `<@${userId}> was removed and can't rejoin this room.`);
}

async function rename(app: App, interaction: ComponentInteraction, access: Access, value: string): Promise<void> {
  const name = cleanRoomName(value);
  if (!name) throw new UserError('That name is empty.');
  if (containsBlocked(name, app.services.tryGet('globalWords')?.list() ?? [])) throw new UserError('That name contains a word that is not allowed.');
  if (interaction.inCachedGuild()) assertTextAllowed(app, interaction.member, access.channel.id, name);
  const wait = stateOf(app).roomRenames.take(access.channel.id);
  if (wait) throw new UserError(`Discord allows two renames every ten minutes. Try again in ${Math.ceil(wait / 60_000)} min.`);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await access.channel.setName(name, 'Renamed by the room owner');
  await done(interaction, 'The room has a new name.');
}

async function limit(interaction: ComponentInteraction, access: Access, value: string): Promise<void> {
  if (!/^\d{1,2}$/.test(value.trim())) throw new UserError('The limit must be a whole number from 0 to 99.');
  const count = Number(value);
  await access.channel.setUserLimit(count, 'Changed by the room owner');
  await done(interaction, count ? `The room now takes ${count} people.` : 'The room has no user limit.');
}

async function onButton(app: App, interaction: ComponentInteraction, action: string | undefined): Promise<void> {
  if (!isRoomAction(action) || !interaction.isButton()) throw new UserError('This button no longer works.');
  const access = authorize(app, interaction, action);
  switch (action) {
    case 'rename': case 'limit': return interaction.showModal(modal(action, access.channel)) as Promise<never>;
    case 'lock': return toggle(app, interaction, access, 'locked');
    case 'hide': return toggle(app, interaction, access, 'hidden');
    case 'kick': case 'transfer': return pick(interaction, access, action);
    case 'claim': return giveTo(app, interaction, access, interaction.user.id);
  }
}

async function onPick(app: App, interaction: ComponentInteraction, action: string | undefined): Promise<void> {
  const target = interaction.isStringSelectMenu() ? interaction.values[0] : undefined;
  if (!target || (action !== 'kick' && action !== 'transfer')) throw new UserError('This menu no longer works.');
  const access = authorize(app, interaction, action);
  if (target === access.room.ownerId || !access.people.includes(target)) throw new UserError('That person is not in the room any more.');
  await (action === 'kick' ? kick(interaction, access, target) : giveTo(app, interaction, access, target));
}

async function onModal(app: App, interaction: ComponentInteraction, action: string | undefined): Promise<void> {
  if (!interaction.isModalSubmit() || (action !== 'rename' && action !== 'limit')) throw new UserError('This form no longer works.');
  const access = authorize(app, interaction, action), value = interaction.fields.getTextInputValue('value');
  await (action === 'rename' ? rename(app, interaction, access, value) : limit(interaction, access, value));
}

/** One change per room at a time, so ownership can't change between the check and the action. */
const serial = (run: (app: App, interaction: ComponentInteraction, action: string | undefined) => Promise<void>): ComponentDef['run'] =>
  (app, interaction, [action]) => stateOf(app).locks.run(`roomctl:${interaction.channelId}`, () => run(app, interaction, action));

export const roomComponents: ComponentDef[] = [
  { id: 'community:room', run: serial(onButton) },
  { id: 'community:roompick', run: serial(onPick) },
  { id: 'community:roommodal', run: serial(onModal) },
];

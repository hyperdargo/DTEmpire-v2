import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type MessageCreateOptions } from 'discord.js';
import { truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import type { RoomAction } from './logic.js';

const button = (action: RoomAction, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`community:room:${action}`).setLabel(label).setStyle(style);

/** Posted in the room's own chat; the room is taken from the channel, never from the button. */
export function roomPanel(ownerId: string): MessageCreateOptions {
  return {
    embeds: [embed('Your room', `<@${ownerId}> owns this room and can change it here. It is deleted when everyone has left.\nIf the owner leaves, anyone inside can claim it.`)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(button('rename', 'Rename'), button('limit', 'User limit'), button('lock', 'Lock or unlock'), button('hide', 'Hide or show')),
      new ActionRowBuilder<ButtonBuilder>().addComponents(button('kick', 'Remove someone', ButtonStyle.Danger), button('transfer', 'Transfer'), button('claim', 'Claim', ButtonStyle.Primary)),
    ],
    allowedMentions: { parse: [] },
  };
}

export function memberPicker(action: 'kick' | 'transfer', people: readonly { id: string; name: string }[]) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`community:roompick:${action}`)
    .setPlaceholder(action === 'kick' ? 'Who should leave?' : 'Who gets the room?').addOptions(people.slice(0, 25).map((p) => ({ label: truncate(p.name, 80), value: p.id }))));
}

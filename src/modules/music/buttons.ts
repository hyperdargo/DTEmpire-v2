import { MessageFlags, type GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import type { ComponentDef, ComponentInteraction } from '../../core/types.js';
import { successEmbed } from '../../ui/embeds.js';
import { addedText, takeChoice } from './actions.js';
import type { Controls } from './controls.js';
import { musicOf } from './registry.js';

const PANEL: Readonly<Record<string, (controls: Controls, member: GuildMember) => Promise<string>>> = {
  toggle: (c, m) => c.toggle(m), skip: (c, m) => c.skip(m), stop: (c, m) => c.stop(m), loop: (c, m) => c.loop(m), shuffle: (c, m) => c.shuffle(m),
};

function panelButton(action: string): ComponentDef {
  return {
    id: `music:${action}`,
    run: async (app: App, interaction: ComponentInteraction) => {
      if (!interaction.inCachedGuild()) return;
      const { service, controls } = musicOf(app);
      const { session } = service.active(interaction.guildId);
      if (interaction.message?.id !== session.panel.messageId) throw new UserError('That is an old player. Use the newest one.');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply({ embeds: [successEmbed(await PANEL[action]!(controls, interaction.member))] });
    },
  };
}

const pick: ComponentDef = {
  id: 'music:pick',
  run: async (app, interaction, [token, index]) => {
    if (!interaction.inCachedGuild() || !interaction.isButton()) return;
    const { service } = musicOf(app);
    service.assertOnline();
    if (!interaction.member.voice.channelId) throw new UserError('Join a voice channel first.');
    const { track, putBack } = takeChoice(token, index, interaction.guildId, interaction.user.id);
    let result;
    try {
      await interaction.deferUpdate();
      result = await service.enqueue(interaction.member, interaction.channelId, [track]);
    } catch (err) { putBack(); throw err; }
    await interaction.editReply({ embeds: [addedText(result, [track], null)], components: [] });
  },
};

export const components: ComponentDef[] = [...Object.keys(PANEL).map(panelButton), pick];

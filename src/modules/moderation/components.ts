import { LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import type { ComponentDef } from '../../core/types.js';
import { successEmbed } from '../../ui/embeds.js';
import { checkAppeal, decideAppeal, submitAppeal } from './appeals.js';

const DECIDED = { accepted: 'Appeal accepted. The punishment is lifted.', denied: 'Appeal denied.', closed: 'That punishment had already ended, so the appeal is closed.' } as const;
export const decisionText = (status: keyof typeof DECIDED): string => DECIDED[status];

function appealModal(guildId: string, type: string): ModalBuilder {
  const input = new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMinLength(10).setMaxLength(1000).setRequired(true);
  return new ModalBuilder().setCustomId(`moderation:appealsubmit:${guildId}:${type}`).setTitle('Appeal')
    .addLabelComponents(new LabelBuilder().setLabel('Why should this be lifted?').setTextInputComponent(input));
}

function reviewButton(action: 'appealaccept' | 'appealdeny'): ComponentDef {
  return {
    id: `moderation:${action}`,
    run: async (app, interaction, [id = '']) => {
      if (!interaction.isButton() || !interaction.inCachedGuild()) return;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const status = await decideAppeal(app, interaction.member, /^\d{1,15}$/.test(id) ? Number(id) : NaN, action === 'appealaccept');
      await interaction.editReply({ embeds: [successEmbed(decisionText(status))] });
    },
  };
}

export const components: ComponentDef[] = [
  {
    id: 'moderation:appeal', allowDm: true,
    run: async (app, interaction, [guildId = '', type = '']) => {
      if (!interaction.isButton()) return;
      checkAppeal(app, guildId, interaction.user.id, type);
      await interaction.showModal(appealModal(guildId, type));
    },
  },
  {
    id: 'moderation:appealsubmit', allowDm: true,
    run: async (app, interaction, [guildId = '', type = '']) => {
      if (!interaction.isModalSubmit()) return;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await submitAppeal(app, guildId, interaction.user.id, type, interaction.fields.getTextInputValue('text'));
      await interaction.editReply({ embeds: [successEmbed('Your appeal was sent to the server\'s staff. When they decide, you get a message here if I can still message you.')] });
    },
  },
  reviewButton('appealaccept'),
  reviewButton('appealdeny'),
];

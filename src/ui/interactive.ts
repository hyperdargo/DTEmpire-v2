import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags, type EmbedBuilder } from 'discord.js';
import type { Ctx } from '../core/context.js';
import { errorEmbed } from './embeds.js';

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

/** Pages that only the invoker can turn. ids start with "ui:", which the dispatcher leaves alone. */
export async function paginate(ctx: Ctx, pages: readonly EmbedBuilder[], idleMs = 120_000): Promise<void> {
  const first = pages[0];
  if (!first) return;
  if (pages.length === 1) { await ctx.reply({ embeds: [first] }); return; }
  let index = 0;
  const view = (disabled = false) => ({
    embeds: [pages[index]!],
    components: [row(
      new ButtonBuilder().setCustomId('ui:prev').setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(disabled || index === 0),
      new ButtonBuilder().setCustomId('ui:page').setLabel(`${index + 1} / ${pages.length}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('ui:next').setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(disabled || index === pages.length - 1),
    )],
  });
  const message = await ctx.reply(view());
  const collector = message.createMessageComponentCollector({ componentType: ComponentType.Button, idle: idleMs });
  collector.on('collect', (i) => {
    if (i.user.id !== ctx.user.id) { void i.reply({ embeds: [errorEmbed('Only the person who ran the command can use these buttons.')], flags: MessageFlags.Ephemeral }).catch(() => undefined); return; }
    index = Math.min(pages.length - 1, Math.max(0, index + (i.customId === 'ui:next' ? 1 : -1)));
    void i.update(view()).catch(() => undefined);
  });
  collector.on('end', () => void ctx.edit(view(true)).catch(() => undefined));
}

/** Asks the invoker to confirm. Resolves false on cancel or timeout. */
export async function confirm(ctx: Ctx, prompt: EmbedBuilder, confirmLabel: string): Promise<boolean> {
  const buttons = (disabled: boolean) => [row(
    new ButtonBuilder().setCustomId('ui:yes').setLabel(confirmLabel).setStyle(ButtonStyle.Danger).setDisabled(disabled),
    new ButtonBuilder().setCustomId('ui:no').setLabel('Cancel').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
  )];
  const message = await ctx.reply({ embeds: [prompt], components: buttons(false) });
  try {
    const click = await message.awaitMessageComponent({ componentType: ComponentType.Button, time: 30_000, filter: (i) => i.user.id === ctx.user.id });
    await click.update({ components: buttons(true) });
    return click.customId === 'ui:yes';
  } catch {
    await ctx.edit({ embeds: [prompt], components: buttons(true) }).catch(() => undefined);
    return false;
  }
}

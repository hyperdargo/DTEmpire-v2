import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type BaseMessageOptions, type Guild } from 'discord.js';
import { truncate } from '../../../core/text.js';
import { embed } from '../../../ui/embeds.js';
import type { Panel } from './logic.js';

/** The message for a buttons or menu panel. Roles that were deleted are left out. */
export function renderPanel(guild: Guild, panel: Panel): BaseMessageOptions {
  const roles = panel.roles.flatMap((entry) => { const role = guild.roles.cache.get(entry.roleId); return role ? [{ ...entry, label: truncate(entry.label || role.name, 80) }] : []; });
  const list = roles.map((r) => `${r.emoji ? `${r.emoji} ` : ''}<@&${r.roleId}>`).join('\n');
  const hint = panel.mode === 'unique' ? 'You can have one of these roles at a time.' : 'Choose a role to get it. Choose it again to remove it.';
  const box = embed(panel.title || 'Choose your roles', [panel.description, list].filter(Boolean).join('\n\n').slice(0, 4_000)).setFooter({ text: hint });
  return { embeds: [box], components: roles.length ? (panel.style === 'menu' ? [menu(panel, roles)] : buttons(panel, roles)) : [], allowedMentions: { parse: [] } };
}

type Entry = Panel['roles'][number];
function buttons(panel: Panel, roles: readonly Entry[]) {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < roles.length && rows.length < 5; i += 5) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(roles.slice(i, i + 5).map((r) => {
      const button = new ButtonBuilder().setCustomId(`community:rr:${panel.id}:${r.roleId}`).setLabel(r.label).setStyle(ButtonStyle.Secondary);
      return r.emoji ? button.setEmoji(r.emoji) : button;
    })));
  }
  return rows;
}
function menu(panel: Panel, roles: readonly Entry[]) {
  const options = roles.slice(0, 25).map((r) => ({ label: r.label, value: r.roleId, ...(r.emoji && { emoji: r.emoji }) }));
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`community:rrmenu:${panel.id}`)
    .setPlaceholder(panel.mode === 'unique' ? 'Choose one role' : 'Choose roles to add or remove').setMinValues(1).setMaxValues(panel.mode === 'unique' ? 1 : options.length).addOptions(options));
}

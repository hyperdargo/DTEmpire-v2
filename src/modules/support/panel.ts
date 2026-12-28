import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, DiscordAPIError, PermissionFlagsBits, type Guild, type GuildMember, type Role, type TextChannel } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { assertCanManageRole } from '../../core/permissions.js';
import { embed } from '../../ui/embeds.js';
import { assertBotCan, assertBotCanOpen } from './discord.js';
import { assertMaySave, saveAs } from './save.js';
import { supportSettings, typeSettings, type TypeSettings } from './settings.js';
import { TICKET_TYPES, type TicketType } from './types.js';

const INVALID_FORM = 50035;
const STYLES = { blue: ButtonStyle.Primary, grey: ButtonStyle.Secondary, green: ButtonStyle.Success, red: ButtonStyle.Danger } as const;
const CATEGORY_NAMES: Readonly<Record<TicketType, string>> = { support: 'Support Tickets', staff: 'Staff Applications', bug: 'Bug Reports', reports: 'User Reports' };

export const enabledTypes = (app: App, guildId: string): TicketType[] => TICKET_TYPES.filter((type) => app.settings.get(guildId, typeSettings[type]).enabled);

export function panelMessage(app: App, guildId: string, types: readonly TicketType[]) {
  const { panelTitle, panelText } = app.settings.get(guildId, supportSettings);
  const buttons = types.map((type) => {
    const config = app.settings.get(guildId, typeSettings[type]);
    const button = new ButtonBuilder().setCustomId(`support:open:${type}`).setLabel(config.buttonLabel).setStyle(STYLES[config.buttonColor]);
    return config.buttonEmoji ? button.setEmoji(config.buttonEmoji) : button;
  });
  return { embeds: [embed(panelTitle, panelText)], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)] };
}

export async function postPanel(app: App, guild: Guild, channel: TextChannel, only?: TicketType): Promise<void> {
  const enabled = enabledTypes(app, guild.id);
  const types = only ? enabled.filter((t) => t === only) : enabled;
  if (!types.length) throw new UserError('Set up that ticket type first with `/ticket setup`.');
  assertBotCan(guild, ['ViewChannel', 'SendMessages', 'EmbedLinks'], channel);
  try { await channel.send(panelMessage(app, guild.id, types)); } catch (err) {
    if (err instanceof DiscordAPIError && err.code === INVALID_FORM) throw new UserError('Discord rejected the panel. Check that each button emoji still exists.');
    throw err;
  }
}

export interface SetupInput { role?: Role; categoryId?: string; patch: Partial<TypeSettings> }

/** Uses the given category, keeps a saved one that still exists, or creates a private one. */
async function resolveCategory(guild: Guild, type: TicketType, wanted: string | undefined, saved: string): Promise<string> {
  if (wanted) return wanted;
  if (guild.channels.cache.get(saved)?.type === ChannelType.GuildCategory) return saved;
  const category = await guild.channels.create({
    name: CATEGORY_NAMES[type],
    type: ChannelType.GuildCategory,
    permissionOverwrites: [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels] },
    ],
  });
  return category.id;
}

export async function setupTypes(app: App, member: GuildMember, types: readonly TicketType[], input: SetupInput): Promise<void> {
  const { guild } = member;
  if (input.role) assertCanManageRole(member, input.role);
  const wanted = { ...input.patch, ...(input.role && { staffRole: input.role.id }), enabled: true };
  // Checked for every type first, so a refusal leaves no half-finished setup or empty category.
  for (const type of types) assertMaySave(app, member, typeSettings[type], wanted);
  assertBotCanOpen(guild);
  for (const type of types) {
    const def = typeSettings[type];
    const category = await resolveCategory(guild, type, input.categoryId, app.settings.get(guild.id, def).category);
    saveAs(app, member, def, { ...wanted, category });
  }
}

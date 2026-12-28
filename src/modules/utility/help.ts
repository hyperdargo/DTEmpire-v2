import { ActionRowBuilder, StringSelectMenuBuilder, type EmbedBuilder } from 'discord.js';
import type { App } from '../../core/app.js';
import { coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import { pathOf, usageOf, type RegisteredCommand, type Resolved } from '../../core/registry.js';
import { safeText, truncate } from '../../core/text.js';
import type { BotModule, CommandDef, ComponentDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';

export interface HelpSection { module: BotModule; commands: CommandDef[] }

const visible = (app: App, guildId: string, { module, def }: RegisteredCommand, owner: boolean): boolean =>
  (!def.ownerOnly || owner) && app.dispatcher.moduleEnabled(guildId, module) && !app.settings.get(guildId, coreSettings).disabledCommands.includes(def.name);

/** Commands this person can find here: nothing turned off, no owner tools for others. */
export function helpSections(app: App, guildId: string, owner: boolean): HelpSection[] {
  return app.registry.modules
    .map((module) => ({ module, commands: (module.commands ?? []).filter((def) => visible(app, guildId, { module, def }, owner)) }))
    .filter((s) => s.commands.length > 0);
}

export function overviewEmbed(app: App, sections: readonly HelpSection[], prefix: string): EmbedBuilder {
  const total = sections.reduce((n, s) => n + s.commands.length, 0);
  return embed('DTEmpire help', `Pick a category below, or use \`/help command\` for one command.\nEvery command works with \`/\` and with \`${prefix}\`.`)
    .addFields(sections.slice(0, 25).map((s) => ({ name: s.module.name, value: truncate(s.module.description, 200), inline: true })))
    .setFooter({ text: `${total} commands` });
}

export function sectionEmbed({ module, commands }: HelpSection, prefix: string): EmbedBuilder {
  const lines = commands.map((c) => `**${c.ownerOnly ? prefix : '/'}${c.name}** ${c.description}${c.subcommands?.length ? ` (${c.subcommands.length} subcommands)` : ''}`);
  return embed(module.name, truncate(`${module.description}\n\n${lines.join('\n')}`, 4096));
}

export function commandEmbed({ command: { def }, sub, run, path }: Resolved, prefix: string): EmbedBuilder {
  const usage = def.subcommands?.length && !sub
    ? def.subcommands.map((s) => `\`${usageOf(def.ownerOnly ? prefix : '/', `${def.name} ${pathOf(s)}`, s)}\` ${s.description}`)
    : [...(def.ownerOnly ? [] : [`\`${usageOf('/', path, run)}\``]), ...(def.slashOnly ? [] : [`\`${usageOf(prefix, path, run)}\``])];
  const result = embed(path, truncate(`${sub?.description ?? def.description}\n\n${usage.join('\n')}`, 4096));
  if (def.subcommands?.length && !sub && !def.slashOnly) result.setFooter({ text: `Also works as ${prefix}${def.name} ...` });
  const options = (run.options ?? []).map((o) => `\`${o.name}\` ${o.description}${o.required ? '' : ' (optional)'}`);
  if (options.length) result.addFields({ name: 'Options', value: truncate(options.join('\n'), 1024) });
  const needed = [...(def.userPermissions ?? []), ...(sub?.userPermissions ?? [])];
  if (needed.length) result.addFields({ name: 'You need', value: permissionNames(needed), inline: true });
  const bot = [...(def.botPermissions ?? []), ...(sub?.botPermissions ?? [])];
  if (bot.length) result.addFields({ name: 'I need', value: permissionNames(bot), inline: true });
  if (def.aliases?.length && !sub) result.addFields({ name: 'Other names', value: truncate(def.aliases.map((a) => `\`${prefix}${a}\``).join(' '), 1024) });
  return result;
}

function menu(sections: readonly HelpSection[], userId: string, selected?: string) {
  const select = new StringSelectMenuBuilder().setCustomId(`utility:help:${userId}`).setPlaceholder('Choose a category')
    .addOptions(sections.slice(0, 25).map((s) => ({ label: truncate(s.module.name, 100), value: s.module.id, description: truncate(s.module.description, 100), default: s.module.id === selected })));
  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

/** Finds what `help <text>` means. Hidden commands look the same as unknown ones. */
export function findHelp(app: App, guildId: string, owner: boolean, text: string): Resolved | HelpSection {
  const query = text.trim().replace(/^[/^]/, '').toLowerCase();
  const resolved = app.registry.resolve(query);
  // Old names such as "music" stand for "help music", so what they ask about is the answer.
  const topic = resolved?.command.def.name === 'help' ? resolved.rest : '';
  const name = topic || query;
  if (resolved && !topic && visible(app, guildId, resolved.command, owner)) return resolved;
  const section = helpSections(app, guildId, owner).find((s) => s.module.id === name || s.module.name.toLowerCase() === name);
  if (section) return section;
  throw new UserError(`There is no command or category called "${safeText(text, 50)}" here.`);
}

export const helpCommand: CommandDef = {
  name: 'help', description: 'Shows every command, or how to use one', category: 'utility', cooldown: 3,
  aliases: ['commands', 'h', 'musichelp', 'mhelp', 'mod help', 'mod'],
  options: [{
    name: 'command', description: 'Command or category to explain', type: 'string', maxLength: 100,
    autocomplete: (app, guildId, typed, userId) => {
      const query = typed.toLowerCase().replace(/^\//, '');
      return helpSections(app, guildId, app.isOwner(userId)).flatMap((s) => s.commands)
        .flatMap((c) => [c.name, ...(query ? (c.subcommands ?? []).map((s) => `${c.name} ${pathOf(s)}`) : [])])
        .filter((name) => name.includes(query)).sort((a, b) => Number(b.startsWith(query)) - Number(a.startsWith(query)))
        .slice(0, 25).map((name) => ({ name: `/${name}`, value: name }));
    },
  }],
  execute: async (ctx, args) => {
    const owner = ctx.app.isOwner(ctx.user.id);
    const query = args.str('command');
    if (!query) {
      const sections = helpSections(ctx.app, ctx.guild.id, owner);
      return ctx.reply({ embeds: [overviewEmbed(ctx.app, sections, ctx.prefix)], components: menu(sections, ctx.user.id) });
    }
    const found = findHelp(ctx.app, ctx.guild.id, owner, query);
    return ctx.reply('module' in found ? sectionEmbed(found, ctx.prefix) : commandEmbed(found, ctx.prefix));
  },
};

export const helpComponent: ComponentDef = {
  id: 'utility:help',
  run: async (app, interaction, [invoker]) => {
    if (!interaction.isStringSelectMenu() || !interaction.inCachedGuild()) return;
    const sections = helpSections(app, interaction.guildId, app.isOwner(interaction.user.id));
    const section = sections.find((s) => s.module.id === interaction.values[0]);
    if (!section) throw new UserError('That category is turned off in this server.');
    const embeds = [sectionEmbed(section, app.dispatcher.prefixFor(interaction.guildId))];
    if (invoker === interaction.user.id) await interaction.update({ embeds, components: menu(sections, invoker, section.module.id) });
    else await interaction.reply({ embeds, flags: 64 });
  },
};

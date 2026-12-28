import type { App } from '../../core/app.js';
import { ALWAYS_ON, coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import { safeText, truncate } from '../../core/text.js';
import type { Ctx } from '../../core/context.js';
import type { CommandDef, OptionDef } from '../../core/types.js';
import { embed } from '../../ui/embeds.js';

/** Turning these off would leave a server unable to turn anything back on. */
export const PROTECTED_COMMANDS: ReadonlySet<string> = new Set(['settings', 'help']);

/** Turning these off also stops anti-nuke, which must hold against a rogue manager. The dashboard applies the same rule. */
const OWNER_ONLY_MODULE = 'protection';
const OWNER_ONLY_COMMAND = 'antinuke';
export interface Actor { id: string; isGuildOwner: boolean }
const actorOf = (ctx: Ctx): Actor => ({ id: ctx.user.id, isGuildOwner: ctx.user.id === ctx.guild.ownerId });

const findModule = (app: App, text: string) => {
  const query = text.trim().toLowerCase();
  const module = app.registry.modules.find((m) => m.id === query || m.name.toLowerCase() === query);
  if (!module) throw new UserError(`I don't have a module called "${safeText(text, 40)}". Use \`/settings modules list\`.`);
  return module;
};

/** Returns the module name, or throws when it is locked or already in that state. */
export function setModule(app: App, guildId: string, text: string, enabled: boolean, actor: Actor): string {
  const module = findModule(app, text);
  if (ALWAYS_ON.has(module.id)) throw new UserError(`${module.name} is always on. You can turn off single commands instead.`);
  if (!enabled && module.id === OWNER_ONLY_MODULE && !actor.isGuildOwner) throw new UserError(`Only the server owner can turn off ${module.name}, because that also stops anti-nuke.`);
  const { disabledModules } = app.settings.get(guildId, coreSettings);
  if (!disabledModules.includes(module.id) === enabled) throw new UserError(`${module.name} is already ${enabled ? 'on' : 'off'}.`);
  app.settings.update(guildId, coreSettings, { disabledModules: enabled ? disabledModules.filter((id) => id !== module.id) : [...disabledModules, module.id] }, actor.id);
  return module.name;
}

export function setCommand(app: App, guildId: string, text: string, enabled: boolean, actor: Actor): string {
  const def = app.registry.resolve(text.trim().replace(/^\//, ''))?.command.def;
  if (!def || def.ownerOnly) throw new UserError(`There is no command called "${safeText(text, 40)}".`);
  if (!enabled && PROTECTED_COMMANDS.has(def.name)) throw new UserError(`\`${def.name}\` can't be turned off.`);
  if (!enabled && def.name === OWNER_ONLY_COMMAND && !actor.isGuildOwner) throw new UserError('Only the server owner can turn off `antinuke`.');
  const { disabledCommands } = app.settings.get(guildId, coreSettings);
  if (!disabledCommands.includes(def.name) === enabled) throw new UserError(`\`${def.name}\` is already ${enabled ? 'on' : 'off'}.`);
  app.settings.update(guildId, coreSettings, { disabledCommands: enabled ? disabledCommands.filter((n) => n !== def.name) : [...disabledCommands, def.name] }, actor.id);
  return def.name;
}

const moduleOption: OptionDef = {
  name: 'module', description: 'Which module', type: 'string', required: true, maxLength: 40,
  autocomplete: (app, _guildId, typed) => app.registry.modules.filter((m) => !ALWAYS_ON.has(m.id) && m.name.toLowerCase().includes(typed.toLowerCase())).map((m) => ({ name: m.name, value: m.id })),
};
const commandOption = (off: boolean): OptionDef => ({
  name: 'command', description: 'Which command', type: 'string', required: true, maxLength: 40,
  autocomplete: (app, guildId, typed) => {
    const disabled = app.settings.get(guildId, coreSettings).disabledCommands;
    return [...app.registry.commands.values()]
      .filter(({ def }) => !def.ownerOnly && !PROTECTED_COMMANDS.has(def.name) && disabled.includes(def.name) !== off && def.name.includes(typed.toLowerCase()))
      .slice(0, 25).map(({ def }) => ({ name: def.name, value: def.name }));
  },
});

export const settingsCommand: CommandDef = {
  name: 'settings', description: 'Prefix, modules and commands of this server', category: 'utility', userPermissions: ['ManageGuild'],
  subcommands: [
    { group: 'prefix', name: 'view', description: 'Shows the prefix', execute: (ctx) => ctx.reply(embed('Prefix', `Use \`${ctx.prefix}\` before a command, or type \`/\`.`)) },
    {
      group: 'prefix', name: 'set', description: 'Changes the prefix', options: [{ name: 'prefix', description: '1 to 5 characters, no spaces', type: 'string', required: true, maxLength: 5 }],
      execute: (ctx, args) => {
        const { prefix } = ctx.app.settings.update(ctx.guild.id, coreSettings, { prefix: args.strReq('prefix') }, ctx.user.id);
        return ctx.success(`The prefix is now \`${prefix || ctx.app.env.BOT_PREFIX}\`.`);
      },
    },
    {
      group: 'prefix', name: 'reset', description: 'Goes back to the default prefix',
      execute: (ctx) => { ctx.app.settings.update(ctx.guild.id, coreSettings, { prefix: '' }, ctx.user.id); return ctx.success(`The prefix is \`${ctx.app.env.BOT_PREFIX}\` again.`); },
    },
    { group: 'modules', name: 'enable', description: 'Turns a module on', options: [moduleOption], execute: (ctx, args) => ctx.success(`${setModule(ctx.app, ctx.guild.id, args.strReq('module'), true, actorOf(ctx))} is on.`) },
    { group: 'modules', name: 'disable', description: 'Turns a module off', options: [moduleOption], execute: (ctx, args) => ctx.success(`${setModule(ctx.app, ctx.guild.id, args.strReq('module'), false, actorOf(ctx))} is off. Its settings are kept.`) },
    {
      group: 'modules', name: 'list', description: 'Shows which modules are on',
      execute: (ctx) => ctx.reply(embed('Modules', ctx.app.registry.modules.map((m) => `**${m.name}** ${ALWAYS_ON.has(m.id) ? 'always on' : ctx.app.dispatcher.moduleEnabled(ctx.guild.id, m) ? 'on' : 'off'}`).join('\n'))),
    },
    { group: 'commands', name: 'enable', description: 'Turns a command back on', options: [commandOption(false)], execute: (ctx, args) => ctx.success(`\`${setCommand(ctx.app, ctx.guild.id, args.strReq('command'), true, actorOf(ctx))}\` is on.`) },
    { group: 'commands', name: 'disable', description: 'Turns a command off for everyone', options: [commandOption(true)], execute: (ctx, args) => ctx.success(`\`${setCommand(ctx.app, ctx.guild.id, args.strReq('command'), false, actorOf(ctx))}\` is off.`) },
    {
      group: 'commands', name: 'list', description: 'Shows which commands are off',
      execute: (ctx) => {
        const off = ctx.app.settings.get(ctx.guild.id, coreSettings).disabledCommands;
        return ctx.reply(embed('Turned off commands', off.length ? truncate(off.map((n) => `\`${n}\``).join(' '), 4096) : 'None. Every command is on.'));
      },
    },
  ],
};

const SETUP: readonly (readonly [label: string, command: string])[] = [
  ['Logs', 'logs'], ['Welcome and leave messages', 'welcome'], ['Verification', 'verify'], ['Music requests', 'setmusicchannel'], ['Suggestions', 'suggestions'], ['Level-up messages', 'level'],
  ['Starboard', 'starboard'], ['Birthdays', 'birthday'], ['Tickets', 'ticket'], ['Ban appeals', 'appeals'], ['Auto voice rooms', 'autoroom'], ['AI chat', 'aichat'], ['Media notifications', 'medianotifi'], ['Sticky messages', 'sticky'],
];

/** Only points at commands that exist and are on in this server. */
export function setupGuide(app: App, guildId: string): string[] {
  const off = app.settings.get(guildId, coreSettings).disabledCommands;
  return SETUP.flatMap(([label, name]) => {
    const command = app.registry.commands.get(name);
    return command && app.dispatcher.moduleEnabled(guildId, command.module) && !off.includes(name) ? [`**${label}** \`/${name}\``] : [];
  });
}

export const setchannelCommand: CommandDef = {
  name: 'setchannel', description: 'Shows which command sets each channel', category: 'utility', aliases: ['configchannel', 'channelset'], userPermissions: ['ManageGuild'],
  execute: (ctx) => ctx.reply(embed('Channel setup', `Each feature has its own setup command. Everything can also be changed on the website dashboard.\n\n${setupGuide(ctx.app, ctx.guild.id).join('\n')}`)),
};

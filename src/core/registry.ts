import { ApplicationCommandOptionType as T, ApplicationIntegrationType, InteractionContextType, PermissionsBitField, type ApplicationCommandOptionData, type ChatInputApplicationCommandData } from 'discord.js';
import type { BotModule, CommandDef, ComponentDef, MessageHandlerDef, OptionDef, Runnable, SubcommandDef } from './types.js';

export interface RegisteredCommand { module: BotModule; def: CommandDef }
export interface Resolved { command: RegisteredCommand; sub: SubcommandDef | undefined; run: Runnable; rest: string; path: string }

const TYPES = { string: T.String, integer: T.Integer, number: T.Number, boolean: T.Boolean, user: T.User, channel: T.Channel, role: T.Role, attachment: T.Attachment, duration: T.String } as const;

export class Registry {
  readonly commands = new Map<string, RegisteredCommand>();
  readonly components = new Map<string, { module: BotModule; def: ComponentDef }>();
  readonly messageHandlers: { module: BotModule; def: MessageHandlerDef }[] = [];
  private readonly aliases = new Map<string, string>();
  private readonly rewrites = new Map<string, string>();

  constructor(readonly modules: readonly BotModule[]) {
    for (const module of modules) {
      for (const def of module.commands ?? []) {
        if (this.commands.has(def.name)) throw new Error(`Duplicate command ${def.name}`);
        this.commands.set(def.name, { module, def });
      }
      for (const def of module.components ?? []) {
        if (this.components.has(def.id) || def.id.startsWith('ui:') || !/^[\w-]+:[\w-]+$/.test(def.id)) throw new Error(`Bad or duplicate component id ${def.id}`);
        this.components.set(def.id, { module, def });
      }
      for (const def of module.messageHandlers ?? []) this.messageHandlers.push({ module, def });
    }
    this.messageHandlers.sort((a, b) => a.def.priority - b.def.priority);
    for (const { def } of this.commands.values()) for (const alias of def.aliases ?? []) {
      if (this.commands.has(alias) || this.aliases.has(alias)) throw new Error(`Alias "${alias}" of ${def.name} is already taken`);
      this.aliases.set(alias, def.name);
    }
    for (const module of modules) for (const [from, to] of Object.entries(module.rewrites ?? {})) {
      if (this.rewrites.has(from) || !this.lookup(to)) throw new Error(`Bad or duplicate rewrite "${from}"`);
      this.rewrites.set(from, to);
    }
  }

  /** Resolves the text after the prefix, longest path first ("mod ban" before "mod"). */
  resolve(input: string): Resolved | undefined { return this.lookup(this.rewrite(input)); }

  /** Applied once, longest path first, so a rewrite can never loop. */
  private rewrite(input: string): string {
    const words = [...input.matchAll(/\S+/g)].slice(0, 3);
    for (let length = words.length; length > 0; length--) {
      const to = this.rewrites.get(words.slice(0, length).map((w) => w[0].toLowerCase()).join(' '));
      if (to) return `${to}${input.slice(end(words[length - 1]!))}`;
    }
    return input;
  }

  private lookup(input: string): Resolved | undefined {
    const words = [...input.matchAll(/\S+/g)].slice(0, 4);
    for (let length = Math.min(3, words.length); length > 0; length--) {
      const name = words.slice(0, length).map((w) => w[0].toLowerCase()).join(' ');
      const command = this.commands.get(name) ?? this.commands.get(this.aliases.get(name) ?? '');
      if (!command) continue;
      return this.resolveSub(command, input.slice(end(words[length - 1]!)).trim());
    }
    return undefined;
  }

  private resolveSub(command: RegisteredCommand, rest: string): Resolved {
    const { def } = command;
    if (!def.subcommands?.length) return { command, sub: undefined, run: def, rest, path: def.name };
    const words = [...rest.matchAll(/\S+/g)].slice(0, 2);
    const first = words[0]?.[0].toLowerCase();
    const second = words[1]?.[0].toLowerCase();
    const matches = (s: SubcommandDef, word: string | undefined) => !!word && (s.name === word || !!s.aliases?.includes(word));
    const grouped = def.subcommands.find((s) => s.group && s.group === first && matches(s, second));
    if (grouped) return this.found(command, grouped, rest.slice(end(words[1]!)).trim());
    const direct = def.subcommands.find((s) => !s.group && matches(s, first));
    if (direct) return this.found(command, direct, rest.slice(end(words[0]!)).trim());
    const fallback = def.subcommands.find((s) => pathOf(s) === def.defaultSubcommand);
    // Text that is neither a subcommand nor an argument of the default one falls through to usage help.
    if (fallback && (!rest || fallback.options?.length)) return this.found(command, fallback, rest);
    return { command, sub: undefined, run: def, rest, path: def.name };
  }
  private found(command: RegisteredCommand, sub: SubcommandDef, rest: string): Resolved {
    return { command, sub, run: sub, rest, path: `${command.def.name} ${pathOf(sub)}` };
  }

  findSlash(name: string, group: string | null, sub: string | null): Resolved | undefined {
    const command = this.commands.get(name);
    if (!command || command.def.ownerOnly) return undefined;
    if (!sub) return command.def.execute ? { command, sub: undefined, run: command.def, rest: '', path: name } : undefined;
    const found = command.def.subcommands?.find((s) => s.name === sub && (s.group ?? null) === group);
    return found && this.found(command, found, '');
  }

  slashData(): ChatInputApplicationCommandData[] {
    return [...this.commands.values()].filter(({ def }) => !def.ownerOnly).map(({ def }) => ({
      name: def.name,
      description: def.description,
      contexts: [InteractionContextType.Guild],
      integrationTypes: [ApplicationIntegrationType.GuildInstall],
      defaultMemberPermissions: def.userPermissions?.length ? new PermissionsBitField(def.userPermissions).bitfield : null,
      options: def.subcommands?.length ? subcommandData(def.subcommands) : optionData(def.options),
    }));
  }
}

const end = (match: RegExpExecArray) => match.index + match[0].length;
export const pathOf = (sub: SubcommandDef): string => (sub.group ? `${sub.group} ${sub.name}` : sub.name);

export function usageOf(prefix: string, path: string, run: Runnable): string {
  return [`${prefix}${path}`, ...(run.options ?? []).map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`))].join(' ');
}

function subcommandData(subs: readonly SubcommandDef[]): ApplicationCommandOptionData[] {
  const data = (s: SubcommandDef) => ({ type: T.Subcommand as const, name: s.name, description: s.description, options: optionData(s.options) });
  const groups = [...new Set(subs.flatMap((s) => (s.group ? [s.group] : [])))];
  return [
    ...subs.filter((s) => !s.group).map(data),
    ...groups.map((group) => ({ type: T.SubcommandGroup as const, name: group, description: `${group} commands`, options: subs.filter((s) => s.group === group).map(data) })),
  ] as ApplicationCommandOptionData[];
}

function optionData(options: readonly OptionDef[] = []): never[] {
  const sorted = [...options].sort((a, b) => Number(!!b.required) - Number(!!a.required));
  return sorted.map((o) => ({
    type: TYPES[o.type], name: o.name, description: o.description, required: !!o.required,
    ...(o.choices && { choices: [...o.choices] }),
    ...(o.autocomplete && { autocomplete: true }),
    ...(o.channelTypes && { channelTypes: [...o.channelTypes] }),
    ...((o.type === 'integer' || o.type === 'number') && { minValue: o.min, maxValue: o.max }),
    ...(o.type === 'string' && o.maxLength && { maxLength: Math.min(6000, o.maxLength) }),
  })) as never[];
}

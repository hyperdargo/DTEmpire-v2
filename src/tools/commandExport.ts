import { PermissionsBitField, type PermissionResolvable } from 'discord.js';
import { pathOf, usageOf } from '../core/registry.js';
import type { BotModule } from '../core/types.js';

export interface CommandExport {
  prefix: string;
  categories: { id: string; name: string; description: string; commands: { name: string; description: string; aliases: string[]; usage: string; permissions: string[]; subcommands: { path: string; description: string; usage: string; permissions: string[] }[] }[] }[];
}

const names = (list: readonly PermissionResolvable[] = []) => new PermissionsBitField(list).toArray().map((p) => p.replace(/([a-z])([A-Z])/g, '$1 $2'));

/** Public command list for the website. Owner-only commands are left out. */
export function buildCommandExport(modules: readonly BotModule[], prefix: string): CommandExport {
  return {
    prefix,
    categories: modules.map((m) => ({
      id: m.id, name: m.name, description: m.description,
      commands: (m.commands ?? []).filter((c) => !c.ownerOnly).map((c) => ({
        name: c.name, description: c.description, aliases: [...(c.aliases ?? [])], usage: usageOf('/', c.name, c), permissions: names(c.userPermissions),
        subcommands: (c.subcommands ?? []).map((s) => ({ path: `${c.name} ${pathOf(s)}`, description: s.description, usage: usageOf('/', `${c.name} ${pathOf(s)}`, s), permissions: names([...(c.userPermissions ?? []), ...(s.userPermissions ?? [])]) })),
      })),
    })).filter((c) => c.commands.length > 0),
  };
}

import raw from './commands.json';

export interface Subcommand { path: string; description: string; usage: string; permissions: string[] }
export interface Command { name: string; description: string; aliases: string[]; usage: string; permissions: string[]; subcommands: Subcommand[] }
export interface Category { id: string; name: string; description: string; commands: Command[] }

/** Generated from the bot's own command definitions: `npm run commands:export` in the repository root. */
const data = raw as { prefix: string; categories: Category[] };
export const { prefix } = data;
/** General tools come last: people look for a feature first. */
export const categories: readonly Category[] = [...data.categories.filter((c) => c.id !== 'utility'), ...data.categories.filter((c) => c.id === 'utility')];
export const actionsIn = (c: Category): number => c.commands.reduce((n, cmd) => n + Math.max(1, cmd.subcommands.length), 0);
export const commandCount = categories.reduce((sum, c) => sum + c.commands.length, 0);
export const actionCount = categories.reduce((sum, c) => sum + actionsIn(c), 0);

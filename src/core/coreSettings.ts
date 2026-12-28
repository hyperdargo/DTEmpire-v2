import { z } from 'zod';
import { defineSettings } from './settings.js';

/** Without these a server could lock itself out. */
const ALWAYS_ON_COMMANDS = new Set(['help', 'settings']);

/** Read by the dispatcher. An empty prefix means "use the bot default". */
export const coreSettings = defineSettings({
  id: 'core',
  title: 'General',
  description: 'Prefix and which features are on.',
  schema: z.object({
    prefix: z.string().trim().max(5).regex(/^[^\s@#<>`\\]*$/, 'can\'t contain spaces, mentions or backticks').default(''),
    disabledModules: z.array(z.string().max(40)).max(50).default([]),
    disabledCommands: z.array(z.string().max(40)).max(150).default([])
      .transform((names) => names.filter((name) => !ALWAYS_ON_COMMANDS.has(name))),
  }),
  fields: [
    { key: 'prefix', label: 'Command prefix', type: 'text', help: 'Leave empty for the default. Slash commands always work.' },
    { key: 'disabledCommands', label: 'Disabled commands', type: 'list', help: 'Command names, one per line.' },
  ],
});
/** Modules a server cannot switch off. */
export const ALWAYS_ON = new Set(['utility']);

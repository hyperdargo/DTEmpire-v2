import type { BotModule } from '../../core/types.js';
import { aiChannelHandler } from './channel.js';
import { aiCommands } from './commands.js';
import { aiSettings } from './settings.js';
import { aiMigrations, pruneUsage } from './usage.js';

export const aiModule: BotModule = {
  id: 'ai',
  name: 'AI',
  description: 'AI chat and text to speech.',
  commands: aiCommands,
  messageHandlers: [aiChannelHandler],
  migrations: aiMigrations,
  settings: [aiSettings],
  intervals: [{ name: 'prune-usage', everyMs: 86_400_000, run: (app) => pruneUsage(app.db) }],
};

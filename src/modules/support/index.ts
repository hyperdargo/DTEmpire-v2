import type { BotModule } from '../../core/types.js';
import { DELETE_JOB, runDeleteJob } from './close.js';
import { ticketCommand } from './commands.js';
import { supportComponents } from './components.js';
import { activityHandler, reconcile, supportEvents, supportIntervals } from './lifecycle.js';
import { supportSettings, typeSettings } from './settings.js';
import { supportMigrations } from './store.js';

export const supportModule: BotModule = {
  id: 'support',
  name: 'Tickets',
  description: 'Private tickets with forms, claims and transcripts.',
  commands: [ticketCommand],
  events: supportEvents,
  components: supportComponents,
  messageHandlers: [activityHandler],
  jobs: { [DELETE_JOB]: runDeleteJob },
  intervals: supportIntervals,
  migrations: supportMigrations,
  settings: [supportSettings, ...Object.values(typeSettings)],
  ready: (app) => reconcile(app),
};

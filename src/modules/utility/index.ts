import { on, type BotModule } from '../../core/types.js';
import { infoCommand, inviteCommand, uptimeCommand } from './about.js';
import { afkCommand, afkHandler } from './afk.js';
import { announceCommand, announceComponent } from './announce.js';
import { backupCommand } from './backup/command.js';
import { customCommand, customHandler } from './customCommands.js';
import { dmCommand, dmComponent } from './dm.js';
import { errorlogCommand, recordError, unwatchProcess, watchProcess } from './errorLog.js';
import { eventCommand, restoreEvents, rsvpComponent, runEvent } from './events.js';
import { helpCommand, helpComponent } from './help.js';
import { mediaCommand, mediaInterval } from './media/command.js';
import { migrations } from './migrations.js';
import { restartCommand, sendNotice, serversCommand, setguildjoinCommand } from './owner.js';
import { serverstatsCommand, whoisCommand } from './people.js';
import { remindCommand, restoreReminders, runReminder } from './reminders.js';
import { restoreSchedules, runSchedule, scheduleCommand } from './schedules.js';
import { mediaSettings, snipeSettings } from './settings.js';
import { setchannelCommand, settingsCommand } from './settingsCommand.js';
import { recordDeleted, snipeCommand, snipeHandler } from './snipe.js';
import { onStickyMessage, restoreStickies, stickyCommand, stopStickies } from './sticky.js';

export const utilityModule: BotModule = {
  id: 'utility',
  name: 'Utility',
  description: 'Help, reminders, announcements, custom commands, backups and server settings.',
  migrations,
  settings: [snipeSettings, mediaSettings],
  commands: [
    helpCommand, infoCommand, inviteCommand, uptimeCommand, whoisCommand, serverstatsCommand, remindCommand, afkCommand, snipeCommand, stickyCommand, announceCommand, eventCommand, dmCommand,
    customCommand, scheduleCommand, backupCommand, mediaCommand, settingsCommand, setchannelCommand, serversCommand, setguildjoinCommand, errorlogCommand, restartCommand,
  ],
  components: [helpComponent, announceComponent, rsvpComponent, dmComponent],
  // Snipe marks first: a custom command ends the chain.
  messageHandlers: [snipeHandler, customHandler, afkHandler],
  events: [
    on('messageCreate', onStickyMessage),
    on('messageDelete', (app, message) => recordDeleted(app, message)),
    on('guildCreate', (app, guild) => sendNotice(app, 'join', guild)),
    on('guildDelete', (app, guild) => sendNotice(app, 'leave', guild)),
    on('error', (app, err) => recordError(app, 'gateway', err)),
    on('shardError', (app, err) => recordError(app, 'connection', err)),
  ],
  jobs: { 'utility.remind': runReminder, 'utility.schedule': runSchedule, 'utility.event': runEvent },
  intervals: [mediaInterval],
  ready: (app) => {
    watchProcess(app);
    restoreReminders(app);
    restoreSchedules(app);
    restoreEvents(app);
    restoreStickies(app);
  },
  shutdown: (app) => { stopStickies(app); unwatchProcess(app); },
};

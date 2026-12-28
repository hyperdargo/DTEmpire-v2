import { on, type BotModule } from '../../core/types.js';
import { onMessageEdit, runAutomod } from './automod/handler.js';
import { antinukeCommand } from './commands/antinuke.js';
import { antiraidCommand } from './commands/antiraid.js';
import { automodCommand } from './commands/automod.js';
import { globalBadWordsCommand } from './commands/globalbadwords.js';
import { linksCommand } from './commands/links.js';
import { textFilter } from './automod/textFilter.js';
import { verifyCommand } from './commands/verify.js';
import { nukeGuard } from './nuke/guard.js';
import { onAuditEntry } from './nuke/handler.js';
import { endRaid, onJoin, RAID_END_JOB } from './raid/handler.js';
import { antinukeSettings, antiraidSettings, automodSettings, verificationSettings } from './settings.js';
import { stateOf } from './state.js';
import { migrations } from './storage.js';
import { cleanChallenges } from './verify/challenge.js';
import { onAnswerClick, onCodeSubmit, onVerifyClick } from './verify/handler.js';

export const protectionModule: BotModule = {
  id: 'protection',
  name: 'Protection',
  description: 'Automod, anti-raid, anti-nuke and verification.',
  commands: [automodCommand, linksCommand, antiraidCommand, antinukeCommand, verifyCommand, globalBadWordsCommand],
  settings: [automodSettings, antiraidSettings, antinukeSettings, verificationSettings],
  migrations,
  messageHandlers: [{ name: 'automod', priority: 10, run: (app, message) => runAutomod(app, message) }],
  events: [
    on('messageUpdate', (app, before, after) => onMessageEdit(app, before, after)),
    on('guildMemberAdd', (app, member) => onJoin(app, member)),
    on('guildAuditLogEntryCreate', (app, entry, guild) => onAuditEntry(app, entry, guild)),
  ],
  components: [
    { id: 'protection:verify', run: (app, interaction) => onVerifyClick(app, interaction) },
    { id: 'protection:answer', run: (app, interaction) => onAnswerClick(app, interaction) },
    { id: 'protection:code', run: (app, interaction) => onCodeSubmit(app, interaction) },
  ],
  jobs: { [RAID_END_JOB]: async (app, job) => { if (job.guildId) await endRaid(app, job.guildId); } },
  intervals: [{ name: 'expired-codes', everyMs: 3_600_000, run: (app) => { cleanChallenges(app.db, Date.now()); } }],
  setup: (app) => {
    app.services.provide('globalWords', stateOf(app).globalWords.service);
    app.services.provide('nukeGuard', nukeGuard(app));
    app.services.provide('textFilter', textFilter(app));
  },
};

import { on, type BotModule } from '../../core/types.js';
import { closeBan } from './actions.js';
import { recoverAppeals } from './appealStore.js';
import { activeWarnings, createCase, sweepTimeouts, UNBAN_JOB } from './cases.js';
import { adminCommands } from './commands/admin.js';
import { channelCommands } from './commands/channels.js';
import { punishCommands } from './commands/punish.js';
import { recordCommands } from './commands/records.js';
import { roleCommands } from './commands/roles.js';
import { components } from './components.js';
import { escalateAutomatic } from './escalation.js';
import { forgetLock } from './locks.js';
import { CODES, hasCode } from './members.js';
import { migrations } from './migrations.js';
import { moderationSettings } from './settings.js';
import { liftTempBan } from './tempban.js';

export const moderationModule: BotModule = {
  id: 'moderation',
  name: 'Moderation',
  description: 'Bans, timeouts, warnings, numbered cases, appeals and channel tools.',
  commands: [...punishCommands, ...recordCommands, ...channelCommands, ...roleCommands, ...adminCommands],
  components,
  migrations,
  settings: [moderationSettings],
  jobs: { [UNBAN_JOB]: liftTempBan },
  intervals: [{ name: 'timeouts', everyMs: 5 * 60_000, run: (app) => sweepTimeouts(app) }],
  events: [
    // Someone unbanned by hand: end our record and its timer. The ban is looked up because a new one may already exist.
    on('guildBanRemove', async (app, { guild, user }) => {
      try {
        await guild.bans.fetch({ user: user.id, force: true });
      } catch (err) {
        if (hasCode(err, CODES.unknownBan)) closeBan(app, guild.id, user.id);
      }
    }),
    on('channelDelete', (app, channel) => { if (!channel.isDMBased()) forgetLock(app, channel.guild.id, channel.id); }),
  ],
  setup: (app) => {
    recoverAppeals(app);
    app.services.provide('cases', {
      create: async (input) => {
        const result = await createCase(app, input);
        await escalateAutomatic(app, result);
        return result.record;
      },
      activeWarnings: (guildId, userId) => activeWarnings(app, guildId, userId),
    });
  },
};

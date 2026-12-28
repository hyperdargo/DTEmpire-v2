import type { App } from '../../core/app.js';
import { on, type BotModule } from '../../core/types.js';
import { birthdayCommand } from './birthdays/commands.js';
import { birthdayStore, birthdayTick, removeRoleJob, ROLE_JOB } from './birthdays/service.js';
import { giveawayCommand } from './giveaways/commands.js';
import { END_JOB, endJob, giveawayRefresh, giveawayStore, onEntryClick, rearmGiveaways, refreshMessage } from './giveaways/service.js';
import { levelCommand } from './leveling/commands.js';
import { awardMessageXp, createLevelingService, voiceTick } from './leveling/service.js';
import { engagementMigrations } from './migrations.js';
import { pollCommand } from './polls/commands.js';
import { onVote, pollJob, pollRefresh, pollStore, POLL_JOB } from './polls/service.js';
import { birthdaySettings, giveawaySettings, levelingSettings, starboardSettings, suggestionSettings } from './settings.js';
import { starboardCommand } from './starboard/commands.js';
import { onMessageDeleted, onReaction, onStarsChanged } from './starboard/service.js';
import { suggestCommand, suggestionsCommand } from './suggestions/commands.js';
import { onSuggestionVote, suggestionRefresh, suggestionStore } from './suggestions/service.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
const KEEP_FINISHED_MS = 90 * DAY;
const KEEP_REVIEWED_MS = 180 * DAY;
/** Longer than the longest birthday limit. */
const KEEP_LIMITS_MS = 400 * DAY;

function maintain(app: App): void {
  rearmGiveaways(app);
  const before = Date.now() - KEEP_FINISHED_MS;
  giveawayStore(app).prune(before);
  pollStore(app).prune(before);
  suggestionStore(app).prune(Date.now() - KEEP_REVIEWED_MS);
  birthdayStore(app).pruneLimits(Date.now() - KEEP_LIMITS_MS);
}

/** Entry counts and buttons may be stale after downtime or an import, so open giveaways are redrawn once. */
async function redrawGiveaways(app: App): Promise<void> {
  for (const g of rearmGiveaways(app)) await refreshMessage(app, g.guildId, g.id);
}

export const engagementModule: BotModule = {
  id: 'engagement',
  name: 'Engagement',
  description: 'Levels, giveaways, polls, suggestions, birthdays and a starboard.',
  commands: [levelCommand, giveawayCommand, pollCommand, suggestCommand, suggestionsCommand, birthdayCommand, starboardCommand],
  settings: [levelingSettings, giveawaySettings, suggestionSettings, birthdaySettings, starboardSettings],
  migrations: engagementMigrations,
  components: [
    { id: 'engagement:giveaway', run: onEntryClick },
    { id: 'engagement:poll', run: onVote },
    { id: 'engagement:pollpick', run: onVote },
    { id: 'engagement:suggestion', run: onSuggestionVote },
  ],
  messageHandlers: [{ name: 'xp', priority: 70, run: (app, message) => awardMessageXp(app, message) }],
  events: [
    on('messageReactionAdd', (app, reaction) => onReaction(app, reaction)),
    on('messageReactionRemove', (app, reaction) => onReaction(app, reaction)),
    on('messageReactionRemoveEmoji', (app, reaction) => onReaction(app, reaction)),
    on('messageReactionRemoveAll', (app, message) => onStarsChanged(app, message)),
    on('messageDelete', (app, message) => onMessageDeleted(app, message)),
    on('messageDeleteBulk', async (app, messages) => { for (const message of messages.values()) await onMessageDeleted(app, message); }),
  ],
  jobs: { [END_JOB]: endJob, [POLL_JOB]: pollJob, [ROLE_JOB]: removeRoleJob },
  intervals: [
    { name: 'voice-xp', everyMs: MINUTE, run: voiceTick },
    { name: 'birthdays', everyMs: 5 * MINUTE, run: (app) => birthdayTick(app) },
    { name: 'maintenance', everyMs: 15 * MINUTE, run: maintain },
  ],
  setup: (app) => { app.services.provide('leveling', createLevelingService(app)); },
  ready: (app) => { app.safely('engagement:redraw', () => redrawGiveaways(app)); },
  shutdown: (app) => { giveawayRefresh(app).clear(); pollRefresh(app).clear(); suggestionRefresh(app).clear(); },
};

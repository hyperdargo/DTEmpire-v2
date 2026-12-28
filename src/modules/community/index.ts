import { on, type BotModule } from '../../core/types.js';
import { invitesCommand } from './invites/command.js';
import { joinEvents } from './joins.js';
import { logsCommand } from './logs/command.js';
import { logEvents } from './logs/events.js';
import { logSettings } from './logs/settings.js';
import { communityMigrations } from './migrations.js';
import { autoroleCommand, sweepPending } from './roles/autorole.js';
import { autoroleSettings } from './roles/autoroleSettings.js';
import { reactionRoleCommand } from './roles/command.js';
import { reactionRoleComponents, reactionRoleEvents } from './roles/handlers.js';
import { autoroomCommand } from './rooms/command.js';
import { roomComponents } from './rooms/controls.js';
import { onVoiceState, sweepRooms } from './rooms/service.js';
import { autoroomSettings } from './rooms/settings.js';
import { deleteRoom } from './rooms/store.js';
import { stateOf } from './state.js';
import { welcomeCommand } from './welcome/command.js';
import { leaveSettings, welcomeSettings } from './welcome/settings.js';

export const communityModule: BotModule = {
  id: 'community',
  name: 'Community',
  description: 'Logs, welcome messages, automatic and self-chosen roles, invite tracking and personal voice rooms.',
  commands: [logsCommand, welcomeCommand, autoroleCommand, invitesCommand, reactionRoleCommand, autoroomCommand],
  components: [...reactionRoleComponents, ...roomComponents],
  events: [
    ...logEvents, ...joinEvents, ...reactionRoleEvents,
    on('voiceStateUpdate', onVoiceState),
    on('channelDelete', (app, channel) => { if (!channel.isDMBased()) deleteRoom(app.db, channel.guild.id, channel.id); }),
    on('guildDelete', (app, guild) => stateOf(app).invites.forget(guild.id)),
  ],
  intervals: [{ name: 'rooms', everyMs: 300_000, run: (app) => sweepRooms(app) }],
  migrations: communityMigrations,
  settings: [logSettings, welcomeSettings, leaveSettings, autoroleSettings, autoroomSettings],
  setup: (app) => { app.services.provide('logs', stateOf(app).logs); },
  ready: (app, client) => {
    app.safely('community:rooms', () => sweepRooms(app));
    app.safely('community:pending-roles', () => sweepPending(app));
    // One server at a time: this is one request each and must not delay the start.
    app.safely('community:invites', async () => { for (const guild of client.guilds.cache.values()) await stateOf(app).invites.load(guild); });
  },
  shutdown: (app) => stateOf(app).logs.flushAll(),
};

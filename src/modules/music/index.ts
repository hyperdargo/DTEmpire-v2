import { ChannelType } from 'discord.js';
import { on, type BotModule } from '../../core/types.js';
import { components } from './buttons.js';
import { handleMusicChannel } from './channel.js';
import { playerCommands } from './commands.js';
import { installMusic, musicOf } from './registry.js';
import type { MakeBackend } from './service.js';
import { musicSettings } from './settings.js';
import { setupCommands } from './setupCommands.js';

const SWEEP_MS = 10_000;

/** Tests pass their own backend; the bot uses Lavalink. */
export function createMusicModule(makeBackend?: MakeBackend): BotModule {
  const module: BotModule = {
    id: 'music',
    name: 'Music',
    description: 'Plays music in voice channels, with a queue, DJ mode and a music channel.',
    commands: [...playerCommands, ...setupCommands],
    components,
    settings: [musicSettings],
    messageHandlers: [{ name: 'music-channel', priority: 60, run: handleMusicChannel }],
    events: [
      on('guildDelete', (app, guild) => musicOf(app).service.endGuild(guild.id, 'I am no longer in this server.')),
      on('voiceStateUpdate', async (app, before, after) => {
        if (after.id !== app.client.user?.id) return;
        if (before.channelId && !after.channelId) {
          const { service } = musicOf(app);
          const player = service.backend.get(after.guild.id);
          if (player) service.disconnected(player);
          return;
        }
        // On a stage I join as audience and have to step up to be heard.
        if (after.channel?.type === ChannelType.GuildStageVoice && after.suppress && musicOf(app).service.backend.get(after.guild.id)) {
          await after.setSuppressed(false).catch((err: unknown) => app.log.debug({ err }, 'could not become a stage speaker'));
        }
      }),
    ],
    intervals: [{ name: 'sweep', everyMs: SWEEP_MS, run: (app) => musicOf(app).service.sweep((guild) => app.dispatcher.moduleEnabled(guild.id, module)) }],
    setup: (app) => { installMusic(app, makeBackend); },
    ready: (app, client) => musicOf(app).service.backend.start({ id: client.user.id, username: client.user.username }),
    shutdown: (app) => musicOf(app).service.shutdown(),
  };
  return module;
}

export const musicModule = createMusicModule();

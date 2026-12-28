import type { Message } from 'discord.js';
import type { App } from '../../core/app.js';
import { Ctx } from '../../core/context.js';
import { coreSettings } from '../../core/coreSettings.js';
import { UserError } from '../../core/errors.js';
import { RateLimiter } from '../../core/rateLimiter.js';
import { nowPlaying, play, showQueue, smartSearch, volume } from './actions.js';
import { musicOf } from './registry.js';
import { musicSettings } from './settings.js';

export interface Request { command: string; text: string; /** The member typed a command word, so they expect an answer. */ explicit: boolean }

/** Words that only count when they are the whole message: "stop" is a command, "Stop in the name of love" is a song. */
const ALONE: Readonly<Record<string, string>> = {
  pause: 'pause', resume: 'resume', skip: 'skip', s: 'skip', next: 'skip', stop: 'stop', st: 'stop', queue: 'queue', q: 'queue',
  nowplaying: 'nowplaying', np: 'nowplaying', now: 'nowplaying', current: 'nowplaying', volume: 'volume', vol: 'volume',
  shuffle: 'shuffle', random: 'shuffle', mix: 'shuffle', loop: 'loop', repeat: 'loop',
};

const LOOPS: Readonly<Record<string, string>> = { none: 'none', off: 'none', disable: 'none', single: 'single', song: 'single', track: 'single', queue: 'queue', all: 'queue', playlist: 'queue' };

export function readRequest(content: string): Request | undefined {
  const text = content.trim();
  // Commands for other bots, and messages that are only emoji or punctuation, are not songs.
  if (!/^[\p{L}\p{N}"'(<¿¡]/u.test(text) || !/[\p{L}\p{N}]/u.test(text) || /^<(?:[@#]|a?:|t:|\/)/.test(text)) return undefined;
  const [first = '', ...others] = text.split(/\s+/);
  const word = first.toLowerCase();
  const rest = text.slice(first.length).trim();
  if (word === 'play' || word === 'p') return { command: 'play', text: rest, explicit: true };
  if (['search', 'find', 'lookup'].includes(word) && rest) return { command: 'smartsearch', text: rest, explicit: true };
  if ((word === 'volume' || word === 'vol') && /^\d{1,3}%?$/.test(rest)) return { command: 'volume', text: rest.replace('%', ''), explicit: true };
  if ((word === 'loop' || word === 'repeat') && Object.hasOwn(LOOPS, rest.toLowerCase())) return { command: 'loop', text: LOOPS[rest.toLowerCase()]!, explicit: true };
  const alone = Object.hasOwn(ALONE, word) ? ALONE[word] : undefined;
  if (alone && !others.length) return { command: alone, text: '', explicit: true };
  return { command: 'play', text, explicit: false };
}

const limiter = new RateLimiter(5, 15_000);

export async function handleMusicChannel(app: App, message: Message<true>): Promise<'stop' | void> {
  if (app.settings.get(message.guildId, musicSettings).musicChannelId !== message.channelId) return;
  const prefix = app.dispatcher.prefixFor(message.guildId);
  if (message.content.startsWith(prefix)) return;
  const request = readRequest(message.content);
  if (!request) return;
  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  // Someone chatting outside voice is not asking for music.
  if (!member || (!request.explicit && !member.voice.channelId)) return;
  if (app.settings.get(message.guildId, coreSettings).disabledCommands.includes(request.command)) return;
  if (limiter.take(`${message.guildId}:${message.author.id}`)) return 'stop';
  const ctx = new Ctx(app, message, member, prefix);
  try {
    await run(ctx, request);
  } catch (err) {
    if (!(err instanceof UserError)) app.log.error({ err, guild: message.guildId }, 'music channel request failed');
    await ctx.fail(err instanceof UserError ? err.message : 'Something went wrong on my side. Try again.').catch((e: unknown) => app.log.debug({ err: e }, 'could not answer in the music channel'));
  }
  return 'stop';
}

async function run(ctx: Ctx, { command, text }: Request): Promise<unknown> {
  const { controls } = musicOf(ctx.app);
  const { member } = ctx;
  switch (command) {
    case 'pause': return ctx.success(await controls.pause(member));
    case 'resume': return ctx.success(await controls.resume(member));
    case 'skip': return ctx.success(await controls.skip(member));
    case 'stop': return ctx.success(await controls.stop(member));
    case 'shuffle': return ctx.success(await controls.shuffle(member));
    case 'loop': return ctx.success(await controls.loop(member, text || undefined));
    case 'volume': return volume(ctx, text ? Number(text) : undefined);
    case 'queue': return showQueue(ctx);
    case 'nowplaying': return nowPlaying(ctx);
    case 'smartsearch': return smartSearch(ctx, text);
    default: return play(ctx, text);
  }
}

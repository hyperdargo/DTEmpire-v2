import type { Ctx } from '../../core/context.js';
import type { CommandDef } from '../../core/types.js';
import { nowPlaying, play, recommend, showQueue, smartSearch, suggest, volume } from './actions.js';
import type { Controls } from './controls.js';
import { MAX_QUERY } from './query.js';
import { musicOf } from './registry.js';

const category = 'music';
const control = (run: (controls: Controls, ctx: Ctx) => Promise<string>) => async (ctx: Ctx) => { await ctx.success(await run(musicOf(ctx.app).controls, ctx)); };

export const playerCommands: CommandDef[] = [
  {
    name: 'play', description: 'Play a song or playlist, or add it to the queue', category, aliases: ['p'], defer: true, cooldown: 3,
    options: [{
      name: 'query', description: 'Song name, or a YouTube, Spotify, SoundCloud or similar link', type: 'string', required: true, maxLength: MAX_QUERY,
      autocomplete: (app, _guildId, typed, userId) => suggest(app, typed, userId),
    }],
    execute: (ctx, args) => play(ctx, args.strReq('query')),
  },
  { name: 'pause', description: 'Pause the music', category, execute: control((c, ctx) => c.pause(ctx.member)) },
  { name: 'resume', description: 'Resume the music', category, execute: control((c, ctx) => c.resume(ctx.member)) },
  { name: 'skip', description: 'Skip this track, or vote to skip it', category, aliases: ['s', 'next'], execute: control((c, ctx) => c.skip(ctx.member)) },
  { name: 'stop', description: 'Stop the music, clear the queue and leave', category, aliases: ['leave', 'disconnect'], execute: control((c, ctx) => c.stop(ctx.member)) },
  { name: 'queue', description: 'Show what plays next', category, aliases: ['q', 'list'], cooldown: 5, execute: (ctx) => showQueue(ctx) },
  { name: 'nowplaying', description: 'Show the current track and its progress', category, aliases: ['np', 'current', 'now'], execute: (ctx) => nowPlaying(ctx) },
  {
    name: 'volume', description: 'Show or change the volume', category, aliases: ['vol'],
    options: [{ name: 'level', description: 'From 0 to 150', type: 'integer', min: 0, max: 150 }],
    execute: (ctx, args) => volume(ctx, args.num('level')),
  },
  {
    name: 'loop', description: 'Repeat the current track or the whole queue', category, aliases: ['repeat'],
    options: [{ name: 'mode', description: 'Leave empty to switch to the next mode', type: 'string', choices: [{ name: 'none', value: 'none' }, { name: 'single', value: 'single' }, { name: 'queue', value: 'queue' }] }],
    execute: (ctx, args) => control((c) => c.loop(ctx.member, args.str('mode')))(ctx),
  },
  { name: 'shuffle', description: 'Shuffle the waiting tracks', category, aliases: ['mix', 'random'], execute: control((c, ctx) => c.shuffle(ctx.member)) },
  {
    name: 'recommend', description: 'Queue songs similar to this one, or for a mood', category, aliases: ['rec'], defer: true, cooldown: 15,
    options: [{ name: 'mood', description: 'A mood or genre, such as "rainy evening jazz"', type: 'string', maxLength: 100 }],
    execute: (ctx, args) => recommend(ctx, args.str('mood')),
  },
  {
    name: 'smartsearch', description: 'Show the top 5 matches and pick one', category, aliases: ['search', 'find', 'lookup'], defer: true, cooldown: 5,
    options: [{ name: 'query', description: 'What to search for', type: 'string', required: true, maxLength: MAX_QUERY }],
    execute: (ctx, args) => smartSearch(ctx, args.strReq('query')),
  },
];

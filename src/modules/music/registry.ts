import type { App } from '../../core/app.js';
import { Controls } from './controls.js';
import { createBackend } from './lavalink.js';
import { MusicService, type MakeBackend } from './service.js';

export interface Music { service: MusicService; controls: Controls }
const running = new WeakMap<App, Music>();

export function installMusic(app: App, makeBackend: MakeBackend = createBackend): Music {
  const service = new MusicService(app, makeBackend);
  const music = { service, controls: new Controls(service) };
  running.set(app, music);
  return music;
}
export function musicOf(app: App): Music {
  const music = running.get(app);
  if (!music) throw new Error('music module is not set up');
  return music;
}

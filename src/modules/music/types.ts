import type { RepeatMode, Track } from 'lavalink-client';
import type { Query } from './query.js';

export type { RepeatMode, Track };

/** The part of lavalink-client's Player this module uses, so tests can supply a fake. */
export interface MusicPlayer {
  readonly guildId: string;
  readonly voiceChannelId: string | null;
  readonly paused: boolean;
  readonly repeatMode: RepeatMode;
  readonly volume: number;
  readonly position: number;
  readonly queue: {
    readonly current: Track | null;
    readonly tracks: Track[];
    add(tracks: Track[]): Promise<unknown>;
    splice(index: number, amount: number, tracks?: Track[]): Promise<unknown>;
  };
  connect(): Promise<unknown>;
  changeVoiceState(data: { voiceChannelId: string }): Promise<unknown>;
  play(): Promise<unknown>;
  pause(): Promise<unknown>;
  resume(): Promise<unknown>;
  skip(skipTo: number, throwError: boolean): Promise<unknown>;
  setVolume(volume: number): Promise<unknown>;
  setRepeatMode(mode: RepeatMode): Promise<unknown>;
  destroy(reason?: string): Promise<unknown>;
}

export interface SearchOutcome { tracks: Track[]; playlist: string | null }
export interface NewPlayer { guildId: string; voiceChannelId: string; textChannelId: string; volume: number }

/** What the player backend reports. Handlers never throw. */
export interface BackendEvents {
  trackStart(player: MusicPlayer, track: Track | null): void;
  trackFinished(player: MusicPlayer): void;
  trackFailed(player: MusicPlayer, track: Track | null): void;
  queueEnd(player: MusicPlayer): void;
  moved(player: MusicPlayer): void;
  disconnected(player: MusicPlayer): void;
  destroyed(player: MusicPlayer): void;
  /** The connection to the music server dropped; every player on it is gone. */
  nodeLost(): void;
}

export interface Backend {
  /** True while tracks can be searched and played right now. */
  readonly available: boolean;
  start(user: { id: string; username: string }): Promise<void>;
  stop(): Promise<void>;
  search(query: Query, requesterId: string): Promise<SearchOutcome>;
  get(guildId: string): MusicPlayer | undefined;
  players(): MusicPlayer[];
  create(options: NewPlayer): MusicPlayer;
}

export function requesterOf(track: Track | null | undefined): string | undefined {
  const { id } = (track?.requester ?? track?.userData?.requester ?? {}) as { id?: unknown };
  return typeof id === 'string' ? id : undefined;
}

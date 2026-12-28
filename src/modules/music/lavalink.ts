import type { Client } from 'discord.js';
import { LavalinkManager, type LavalinkNode, type Player } from 'lavalink-client';
import type { App } from '../../core/app.js';
import { LINK_WHITELIST, type Query } from './query.js';
import { retryDelay } from './rules.js';
import type { Backend, BackendEvents, MusicPlayer, NewPlayer, SearchOutcome, Track } from './types.js';

const NODE_ID = 'main';

/** Used when no music server is configured. */
export class OfflineBackend implements Backend {
  readonly available = false;
  start(): Promise<void> { return Promise.resolve(); }
  stop(): Promise<void> { return Promise.resolve(); }
  search(): Promise<SearchOutcome> { return Promise.reject(new Error('music is not configured')); }
  get(): undefined { return undefined; }
  players(): MusicPlayer[] { return []; }
  create(): MusicPlayer { throw new Error('music is not configured'); }
}

export function createBackend(app: App, events: BackendEvents): Backend {
  const { LAVALINK_HOST, LAVALINK_PASSWORD } = app.env;
  if (!LAVALINK_HOST) { app.log.info('music is off: LAVALINK_HOST is not set'); return new OfflineBackend(); }
  if (!LAVALINK_PASSWORD) { app.log.warn('music is off: LAVALINK_PASSWORD is not set'); return new OfflineBackend(); }
  try {
    return new LavalinkBackend(app, events);
  } catch (err) {
    app.log.error({ err }, 'music is off: check the LAVALINK_ settings');
    return new OfflineBackend();
  }
}

// We never queue unresolved tracks, so the library's wider queue type narrows to ours.
const ours = (player: Player): MusicPlayer => player as unknown as MusicPlayer;

export class LavalinkBackend implements Backend {
  private readonly manager: LavalinkManager;
  private failedAttempts = 0;
  private wasUp = false;
  private stopped = false;
  private readonly onRaw = (packet: unknown): void => {
    this.app.safely('music:raw', () => this.manager.sendRawData(packet as Parameters<LavalinkManager['sendRawData']>[0]));
  };

  constructor(private readonly app: App, private readonly events: BackendEvents) {
    const { env, client } = app;
    this.manager = new LavalinkManager({
      nodes: [{
        id: NODE_ID, host: env.LAVALINK_HOST!, port: env.LAVALINK_PORT, authorization: env.LAVALINK_PASSWORD!, secure: env.LAVALINK_SECURE,
        retryAmount: Number.MAX_SAFE_INTEGER, retryDelay: retryDelay(0),
      }],
      sendToShard: (guildId, payload) => { client.guilds.cache.get(guildId)?.shard.send(payload); },
      client: { id: env.CLIENT_ID },
      autoSkip: true,
      catchLifeCycleRejections: true,
      linksWhitelist: LINK_WHITELIST,
      queueOptions: { maxPreviousTracks: 1 },
      playerOptions: { defaultSearchPlatform: 'ytmsearch', onDisconnect: { destroyPlayer: false, autoReconnect: false } },
    });
    this.listenToNode();
    this.listenToPlayers();
  }

  private get node(): LavalinkNode | undefined { return this.manager.nodeManager.nodes.get(NODE_ID); }
  get available(): boolean {
    const { node } = this;
    return !this.stopped && !!node && node.connected && !!node.sessionId && !!node.info;
  }

  async start(user: { id: string; username: string }): Promise<void> {
    (this.app.client as Client).on('raw' as never, this.onRaw as never); // not in ClientEvents, but documented by lavalink-client
    await this.manager.init({ id: user.id, username: user.username });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.app.client.off('raw' as never, this.onRaw as never);
    await Promise.allSettled([...this.manager.players.values()].map((player) => player.destroy('shutdown')));
    const { node } = this;
    if (!node) return;
    const { socket } = node as unknown as { socket: { on(event: 'error', listener: () => void): void } | null };
    node.destroy('shutdown');
    // Closing a socket that is still connecting emits "error" after the library removed its listeners.
    socket?.on('error', () => undefined);
  }

  async search(query: Query, requesterId: string): Promise<SearchOutcome> {
    const { node } = this;
    if (!node || !this.available) throw new Error('music server is not connected');
    const result = await node.search(query.kind === 'url' ? { query: query.url } : { query: query.text, source: 'ytmsearch' }, { id: requesterId });
    if (result.loadType === 'error') throw new Error(`music server could not load it: ${result.exception?.message ?? 'no reason given'}`);
    const selected = result.playlist?.selectedTrack?.info.identifier;
    const first = selected ? result.tracks.filter((t) => t.info.identifier === selected).slice(0, 1) : [];
    const tracks = first.length ? [...first, ...result.tracks.filter((t) => t !== first[0])] : result.tracks;
    return { tracks, playlist: result.loadType === 'playlist' ? result.playlist?.name || 'Playlist' : null };
  }

  get(guildId: string): MusicPlayer | undefined {
    const player = this.manager.getPlayer(guildId);
    return player && ours(player);
  }
  players(): MusicPlayer[] { return [...this.manager.players.values()].map(ours); }
  create(options: NewPlayer): MusicPlayer { return ours(this.manager.createPlayer({ ...options, selfDeaf: true })); }

  private listenToNode(): void {
    const { nodeManager } = this.manager;
    const { log } = this.app;
    nodeManager.on('connect', () => { this.failedAttempts = 0; this.wasUp = true; log.info('music server connected'); });
    // Emitted right before the library reads retryDelay, which is how the wait grows.
    nodeManager.on('reconnectinprogress', (node) => { node.options.retryDelay = retryDelay(this.failedAttempts++); });
    nodeManager.on('error', (node, err) => {
      if (this.failedAttempts === 0) log.warn({ err }, 'music server connection failed, retrying in the background');
      else log.debug({ err }, 'music server still unreachable');
      // Connected but useless (its info request failed): drop the socket so the library reconnects.
      if (node.connected && !node.info) (node as unknown as { socket: { terminate(): void } | null }).socket?.terminate();
    });
    nodeManager.on('disconnect', (node, reason) => {
      node.sessionId = null;
      if (!this.wasUp) return;
      this.wasUp = false;
      if (this.stopped) return;
      log.warn({ code: reason.code }, 'music server disconnected');
      this.events.nodeLost();
    });
  }

  private listenToPlayers(): void {
    const { manager, events } = this;
    manager.on('trackStart', (player, track) => events.trackStart(ours(player), track));
    manager.on('trackEnd', (player, _track, payload) => { if (payload.reason === 'finished') events.trackFinished(ours(player)); });
    manager.on('queueEnd', (player, _track, payload) => {
      if (payload.type === 'TrackEndEvent' && payload.reason === 'finished') events.trackFinished(ours(player));
      events.queueEnd(ours(player));
    });
    manager.on('trackError', (player, track, payload) => {
      this.app.log.debug({ guild: player.guildId, reason: payload.exception?.message }, 'track failed');
      events.trackFailed(ours(player), track as Track | null);
    });
    manager.on('trackStuck', (player, track) => events.trackFailed(ours(player), track));
    manager.on('playerMove', (player) => events.moved(ours(player)));
    manager.on('playerDisconnect', (player) => events.disconnected(ours(player)));
    manager.on('playerDestroy', (player) => events.destroyed(ours(player)));
  }
}

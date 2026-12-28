import type { Guild, GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { safeText } from '../../core/text.js';
import { TtlMap } from '../../core/ttlMap.js';
import { warningEmbed } from '../../ui/embeds.js';
import { autoplayQueries, pickFresh, relatedQueries, songKey } from './autoplay.js';
import { closedEmbed, controlRow, trackEmbed } from './format.js';
import { Panel, type PanelView } from './panel.js';
import type { Query } from './query.js';
import { roomFor, sweep } from './rules.js';
import { musicSettings, type MusicSettings } from './settings.js';
import { requesterOf, type Backend, type BackendEvents, type MusicPlayer, type NewPlayer, type SearchOutcome, type Track } from './types.js';
import { assertCanJoin, listenersIn } from './voice.js';

export const OFFLINE = 'Music is not available right now.';
const LEAVING = 'I am just leaving the channel. Try again in a moment.';
export const MAX_FAILURES = 3;
const HISTORY = 100, LATE_LEAVE_MS = 5_000, SHUTDOWN_MS = 4_000;

/** What we remember about one running player. Lives exactly as long as the player object. */
export interface Session {
  readonly panel: Panel;
  readonly createdAt: number;
  votes: { skip: Set<string>; stop: Set<string> };
  /** The track a skip was already sent for, so a double click does not skip two. */
  skipping: Track | null;
  /** Most recent track, which DJ mode follows once the queue is empty. */
  last: Track | null;
  failures: number;
  broken: WeakSet<Track>;
  idleSince: number | undefined;
  emptySince: number | undefined;
  ended: string | undefined;
}
export interface Added { added: number; left: number; position: number; startedNow: boolean }
export type MakeBackend = (app: App, events: BackendEvents) => Backend;

export class MusicService implements BackendEvents {
  readonly backend: Backend;
  private readonly sessions = new WeakMap<MusicPlayer, Session>();
  private readonly heard = new TtlMap<string, string[]>(6 * 3_600_000, 5_000);

  constructor(readonly app: App, makeBackend: MakeBackend, private readonly now: () => number = Date.now) {
    this.backend = makeBackend(app, this);
  }

  settings(guildId: string): Readonly<MusicSettings> { return this.app.settings.get(guildId, musicSettings); }
  assertOnline(): void { if (!this.backend.available) throw new UserError(OFFLINE); }

  /** The running player, or a UserError when nothing plays. */
  active(guildId: string): { player: MusicPlayer; session: Session; current: Track } {
    this.assertOnline();
    const player = this.backend.get(guildId);
    const session = player && this.sessions.get(player);
    if (!player || !session || session.ended || !player.queue.current) throw new UserError('Nothing is playing.');
    return { player, session, current: player.queue.current };
  }
  sessionOf(player: MusicPlayer): Session | undefined { return this.sessions.get(player); }

  async search(query: Query, requesterId: string): Promise<SearchOutcome> {
    this.assertOnline();
    try { return await this.backend.search(query, requesterId); } catch (err) {
      this.app.log.warn({ err }, 'music search failed');
      throw new UserError('I could not load that. Try another link or a song name.');
    }
  }
  /** Sends a request to the music server and turns its failure into one plain sentence. */
  async send<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (err) {
      this.app.log.warn({ err }, 'music server request failed');
      throw new UserError('The music server did not respond. Try again in a moment.');
    }
  }

  /** Adds tracks for a member, joining their voice channel first when needed. */
  async enqueue(member: GuildMember, textChannelId: string, tracks: Track[]): Promise<Added> {
    this.assertOnline();
    if (!tracks.length) throw new UserError('I found nothing for that.');
    const player = await this.join(member, textChannelId);
    const session = this.sessions.get(player);
    if (!session || session.ended) throw new UserError(LEAVING);
    const { maxQueue, maxPerUser } = this.settings(member.guild.id);
    // From here to `add` nothing awaits, so two commands at once cannot both use the last slot.
    const queued = player.queue.tracks.length;
    const mine = player.queue.tracks.filter((t) => requesterOf(t) === member.id).length;
    const room = roomFor(tracks.length, { queued, mine, maxQueue, maxPerUser });
    if (!room) throw new UserError(queued >= maxQueue ? `The queue is full (${maxQueue} tracks).` : `You already have ${maxPerUser} tracks in the queue.`);
    const startedNow = !player.queue.current && !queued;
    session.idleSince = undefined;
    await player.queue.add(tracks.slice(0, room));
    await this.begin(player);
    if (!startedNow) session.panel.refresh();
    return { added: room, left: tracks.length - room, position: queued + 1, startedNow };
  }

  private async join(member: GuildMember, textChannelId: string): Promise<MusicPlayer> {
    const { guild } = member;
    const channel = member.voice.channel;
    if (!channel) throw new UserError('Join a voice channel first.');
    const existing = this.backend.get(guild.id);
    if (existing) {
      if (this.sessions.get(existing)?.ended) throw new UserError(LEAVING);
      if (existing.voiceChannelId === channel.id) return existing;
      if (listenersIn(guild, existing.voiceChannelId).length) throw new UserError(`I am already playing in <#${existing.voiceChannelId}>. Join me there.`);
      assertCanJoin(channel);
      await this.send(() => existing.changeVoiceState({ voiceChannelId: channel.id }));
      return existing;
    }
    assertCanJoin(channel);
    const player = this.open({ guildId: guild.id, voiceChannelId: channel.id, textChannelId, volume: this.settings(guild.id).defaultVolume });
    await this.send(() => player.connect());
    return player;
  }
  /** Synchronous on purpose: a second command must never see a player without its session. */
  private open(options: NewPlayer): MusicPlayer {
    let player: MusicPlayer;
    try { player = this.backend.create(options); } catch (err) {
      this.app.log.warn({ err }, 'could not create a player');
      throw new UserError(OFFLINE);
    }
    this.sessions.set(player, this.newSession(player, options.textChannelId));
    return player;
  }
  private newSession(player: MusicPlayer, textChannelId: string): Session {
    return {
      panel: new Panel(this.app, textChannelId, () => this.view(player)), createdAt: this.now(), votes: { skip: new Set(), stop: new Set() },
      skipping: null, last: null, failures: 0, broken: new WeakSet(), idleSince: undefined, emptySince: undefined, ended: undefined,
    };
  }

  /** Starts playback unless something is already loaded. */
  private async begin(player: MusicPlayer): Promise<void> {
    if (player.queue.current || !player.queue.tracks.length) return;
    try { await this.send(() => player.play()); } catch (err) {
      await this.end(player, 'The music server did not accept the track.');
      throw err;
    }
  }

  private view(player: MusicPlayer): PanelView | undefined {
    const session = this.sessions.get(player);
    if (!session) return undefined;
    if (session.ended) return { embeds: [closedEmbed(session.ended)], components: [] };
    const { current } = player.queue;
    if (!current) return { embeds: [closedEmbed('The queue ended. Add more with `/play`.')], components: [] };
    return { embeds: [trackEmbed(player, current, this.app.env.CLIENT_ID, this.settings(player.guildId).djMode)], components: [controlRow(player.paused)] };
  }

  /** Stops, leaves the channel and closes the panel. Safe to call twice. */
  async end(player: MusicPlayer, reason: string): Promise<void> {
    const session = this.sessions.get(player);
    if (!session || session.ended) return;
    session.ended = reason;
    session.panel.refresh();
    await player.destroy(reason).catch((err: unknown) => this.app.log.debug({ err }, 'player already gone'));
  }
  endGuild(guildId: string, reason: string): Promise<void> {
    const player = this.backend.get(guildId);
    return player ? this.end(player, reason) : Promise.resolve();
  }

  trackStart(player: MusicPlayer, track: Track | null): void {
    const session = this.sessions.get(player);
    if (!session || session.ended) return;
    session.votes = { skip: new Set(), stop: new Set() };
    session.skipping = null;
    session.idleSince = undefined;
    if (track) { session.last = track; this.remember(player.guildId, track); }
    // With the queue on loop, a track that failed would otherwise come round again and again.
    const bad = player.queue.tracks.findIndex((t) => session.broken.has(t));
    if (bad >= 0) this.app.safely('music:drop', () => player.queue.splice(bad, 1));
    session.panel.refresh();
  }
  trackFinished(player: MusicPlayer): void {
    const session = this.sessions.get(player);
    if (session) session.failures = 0;
  }
  trackFailed(player: MusicPlayer, track: Track | null): void {
    const session = this.sessions.get(player);
    if (!session || session.ended) return;
    session.failures++;
    if (track) session.broken.add(track);
    if (session.failures >= MAX_FAILURES) {
      this.app.safely('music:end', () => this.end(player, `I stopped because ${MAX_FAILURES} tracks in a row could not be played.`));
      return;
    }
    const name = track ? `**${safeText(track.info.title, 100)}**` : 'A track';
    this.app.safely('music:notice', () => session.panel.notice(warningEmbed(`${name} could not be played, so I skipped it.`)));
  }
  queueEnd(player: MusicPlayer): void {
    const session = this.sessions.get(player);
    if (!session || session.ended) return;
    session.skipping = null;
    session.idleSince = this.now();
    this.app.safely('music:autoplay', async () => { if (!(await this.autoplay(player))) session.panel.refresh(); });
  }
  moved(player: MusicPlayer): void {
    const session = this.sessions.get(player);
    if (session) session.votes = { skip: new Set(), stop: new Set() };
  }
  /** Right after "stop, play" the old leave still arrives; it must not end the new session. The sweep catches a real loss. */
  disconnected(player: MusicPlayer): void {
    const session = this.sessions.get(player);
    if (session && this.now() - session.createdAt >= LATE_LEAVE_MS) this.destroyed(player);
  }
  destroyed(player: MusicPlayer): void { this.app.safely('music:end', () => this.end(player, 'I was disconnected from the voice channel.')); }
  nodeLost(): void {
    for (const player of this.backend.players()) this.app.safely('music:end', () => this.end(player, 'I lost the connection to the music server.'));
  }

  private remember(guildId: string, track: Track): void {
    this.heard.set(guildId, [songKey(track), ...(this.heard.get(guildId) ?? [])].slice(0, HISTORY));
  }
  /** Runs the queries in order until enough songs turn up that this server has not heard lately. */
  async fresh(guildId: string, queries: readonly Query[], requesterId: string): Promise<Track[]> {
    let picked: Track[] = [];
    for (const query of queries) {
      const found = await this.backend.search(query, requesterId).catch((err: unknown) => { this.app.log.debug({ err }, 'suggestion search failed'); return null; });
      const { current = null, tracks = [] } = this.backend.get(guildId)?.queue ?? {};
      const known = [...(this.heard.get(guildId) ?? []), ...[...(current ? [current] : []), ...tracks, ...picked].map(songKey)];
      picked = [...picked, ...pickFresh(found?.tracks ?? [], known)].slice(0, 5);
      if (picked.length >= 5) break;
    }
    return picked;
  }
  similar(guildId: string, track: Track, requesterId: string): Promise<Track[]> { return this.fresh(guildId, relatedQueries(track), requesterId); }

  private async autoplay(player: MusicPlayer): Promise<boolean> {
    const { guildId } = player;
    const guild = this.app.client.guilds.cache.get(guildId);
    const { djMode, djProfile } = this.settings(guildId);
    if (!djMode || !guild || !listenersIn(guild, player.voiceChannelId).length) return false;
    const tracks = await this.fresh(guildId, autoplayQueries(djProfile, this.sessions.get(player)?.last ?? null), this.app.env.CLIENT_ID);
    // Someone may have stopped the music or queued a song while we searched.
    if (!tracks.length || this.sessions.get(player)?.ended || this.backend.get(guildId) !== player || player.queue.current) return !!player.queue.current;
    await player.queue.add(tracks);
    await this.begin(player);
    return true;
  }

  /** Every few seconds: leave empty, finished, broken or switched-off sessions. */
  async sweep(enabled: (guild: Guild) => boolean): Promise<void> {
    for (const player of this.backend.players()) {
      const session = this.sessions.get(player);
      const guild = this.app.client.guilds.cache.get(player.guildId);
      if (!session || session.ended) continue;
      if (!guild) { await this.end(player, 'I am no longer in this server.'); continue; }
      const { leaveEmptySeconds, leaveIdleSeconds } = this.settings(guild.id);
      const result = sweep({
        now: this.now(), enabled: enabled(guild), connected: !!guild.members.me?.voice.channelId, listeners: listenersIn(guild, player.voiceChannelId).length,
        createdAt: session.createdAt, idleSince: session.idleSince, emptySince: session.emptySince, leaveEmptyMs: leaveEmptySeconds * 1000, leaveIdleMs: leaveIdleSeconds * 1000,
      });
      session.emptySince = result.emptySince;
      if (result.leave) await this.end(player, result.leave);
    }
  }

  async shutdown(): Promise<void> {
    const work = async () => {
      await Promise.allSettled(this.backend.players().map(async (player) => {
        const panel = this.sessions.get(player)?.panel;
        await this.end(player, 'I am restarting. Start the music again in a minute.');
        await panel?.idle();
      }));
      await this.backend.stop();
    };
    await Promise.race([work(), new Promise((resolve) => { setTimeout(resolve, SHUTDOWN_MS).unref(); })]);
  }
}

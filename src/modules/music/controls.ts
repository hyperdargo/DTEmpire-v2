import type { GuildMember } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { decide, LOOP_NAMES, loopMode, nextLoop, shuffled, votesNeeded, type Action } from './rules.js';
import type { MusicService } from './service.js';
import { requesterOf } from './types.js';
import { djRole, isDj, listenersIn } from './voice.js';

/**
 * Every control used by commands, buttons and the music channel. Each call checks again that the
 * member may do it and returns one sentence for them.
 */
export class Controls {
  constructor(private readonly music: MusicService) {}

  async toggle(member: GuildMember): Promise<string> {
    return this.music.active(member.guild.id).player.paused ? this.resume(member) : this.pause(member);
  }
  async pause(member: GuildMember): Promise<string> {
    const { player, session } = this.allowed(member);
    if (player.paused) throw new UserError('The music is already paused.');
    await this.music.send(() => player.pause());
    session.panel.refresh();
    return 'Paused.';
  }
  async resume(member: GuildMember): Promise<string> {
    const { player, session } = this.allowed(member);
    if (!player.paused) throw new UserError('The music is not paused.');
    await this.music.send(() => player.resume());
    session.panel.refresh();
    return 'Resumed.';
  }

  async skip(member: GuildMember): Promise<string> {
    const { player, session, current } = this.music.active(member.guild.id);
    if (session.skipping === current) throw new UserError('That track is already being skipped.');
    const vote = this.authorize(member, 'skip');
    if (vote) return vote;
    session.skipping = current;
    // A track someone listened to proves playback works, so it breaks a run of failures.
    if (player.position > 5_000) session.failures = 0;
    try { await this.music.send(() => player.skip(0, false)); } catch (err) { session.skipping = null; throw err; }
    return 'Skipped.';
  }
  async stop(member: GuildMember): Promise<string> {
    const vote = this.authorize(member, 'stop');
    if (vote) return vote;
    await this.music.end(this.music.active(member.guild.id).player, `Stopped by <@${member.id}>.`);
    return 'Stopped the music and left the channel.';
  }

  async loop(member: GuildMember, name?: string): Promise<string> {
    const { player, session } = this.allowed(member);
    const mode = name === undefined ? nextLoop(player.repeatMode) : loopMode(name);
    if (!mode) throw new UserError('Pick `none`, `single` or `queue`.');
    await this.music.send(() => player.setRepeatMode(mode));
    session.panel.refresh();
    return mode === 'off' ? 'Loop is off.' : `Looping the ${LOOP_NAMES[mode] === 'single' ? 'current track' : 'queue'}.`;
  }
  async shuffle(member: GuildMember): Promise<string> {
    const { player, session } = this.allowed(member);
    const { tracks } = player.queue;
    if (tracks.length < 2) throw new UserError('I need at least two waiting tracks to shuffle.');
    await player.queue.splice(0, tracks.length, shuffled(tracks));
    session.panel.refresh();
    return 'Shuffled the queue.';
  }
  async volume(member: GuildMember, level: number): Promise<string> {
    if (!Number.isInteger(level) || level < 0 || level > 150) throw new UserError('Volume goes from 0 to 150.');
    const { player, session } = this.allowed(member);
    await this.music.send(() => player.setVolume(level));
    session.panel.refresh();
    return `Volume set to ${level}%.`;
  }

  private allowed(member: GuildMember) {
    this.authorize(member, 'control');
    return this.music.active(member.guild.id);
  }

  /** Returns undefined when the member may act now, or the vote status to show them. */
  private authorize(member: GuildMember, action: Action): string | undefined {
    const { player, session, current } = this.music.active(member.guild.id);
    const { guild } = member;
    const settings = this.music.settings(guild.id);
    const listeners = listenersIn(guild, player.voiceChannelId);
    const verdict = decide({
      action, inChannel: !!player.voiceChannelId && member.voice.channelId === player.voiceChannelId,
      othersListening: listeners.some((id) => id !== member.id), isDj: isDj(member, settings), djRoleSet: !!djRole(guild, settings), ownTrack: requesterOf(current) === member.id,
    });
    if (verdict === 'allow') return undefined;
    if (verdict === 'join') throw new UserError(`Join <#${player.voiceChannelId}> to control the music.`);
    if (verdict === 'deny') throw new UserError(`Only <@&${djRole(guild, settings)}> can do that while others are listening.`);
    const votes = session.votes[action as 'skip' | 'stop'];
    votes.add(member.id);
    const count = listeners.filter((id) => votes.has(id)).length;
    const needed = votesNeeded(listeners.length, settings.voteSkipPercent);
    return count >= needed ? undefined : `Vote to ${action}: ${count} of ${needed}. Others in the channel can vote the same way.`;
  }
}
